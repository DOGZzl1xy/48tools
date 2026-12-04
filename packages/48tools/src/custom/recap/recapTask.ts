import * as fs from 'node:fs';
import * as path from 'node:path';
import { useSyncExternalStore } from 'react';
import {
  enqueueHighlight, isHighlightQueued, highlightUnavailable, highlightTaskId, type QueuedHighlight
} from '../highlight/highlightTask';
import type { HighlightJob, HighlightProgress, PreparedSource } from '../highlight/highlightPipeline';
import { madeCount, type ShowInfo } from '../highlight/highlightShow';
import { gongyanBaseDir } from '../bilibili/gongyanWatcher';
import { allRecordings } from '../bilibili/gongyanFiles';
import { prepareRecapSource, processRecap, stageShowOf, type RecapPrepared } from './recapPrepare';
import { fetchPicks } from './recapApi';
import { renderRecap } from './recapRender';
import { dayOf, dayWindow, readRecapSync, recapDir } from './recapFiles';
import type { RecapInfo } from './recapTypes';
import { installPack } from '../sync/packRegistry';
import { taskOk, taskFailed, taskOff } from '../status/taskRegistry';

/**
 * 速报接到程序里：和切片共用一条队（同一时间只做一件吃 CPU 的事），进度在下载队列里。
 *   - 公演切片做完（切片/爆点.json 是 done、做出了切片）、过了次日北京 8:00、服务器的房间看点做好了 → 自动开始备料（用户 12-03 定的：等切片做完再开始；没切片、没录像的队不做）
 *   - 备好了停下来等人在「公演排期」里挑（./RecapPanel），挑好点「渲染」→ 只渲染一次
 * 接入点：../shell/AppShell（startRecapWatcher）、../bilibili/GongyanPage（每一场的「速报」按钮）。
 */
const CHECK_MS: number = 10 * 60_000;
const RECENT_DAYS: number = 3; // 服务器只做最近 3 天的房间看点

let version: number = 0;
const listeners: Set<() => void> = new Set();
const notes: Map<string, string> = new Map(); // 还不能开始的原因（showDir → 说明）

function changed(): void {
  version += 1;
  listeners.forEach((listener: () => void): void => listener());
}

export function useRecapVersion(): number {
  return useSyncExternalStore((listener: () => void): (() => void) => {
    listeners.add(listener);

    return (): void => void listeners.delete(listener);
  }, (): number => version);
}

export function recapNote(showDir: string): string | undefined {
  return notes.get(showDir);
}

export function prepareKey(liveId: string): string {
  return `recap-${ liveId }`;
}

export function renderKey(liveId: string): string {
  return `recap-render-${ liveId }`;
}

export function recapTaskIds(liveId: string): Array<string> {
  return [prepareKey(liveId), renderKey(liveId)].map(highlightTaskId);
}

export function isRecapBusy(liveId: string): boolean {
  return isHighlightQueued(prepareKey(liveId)) || isHighlightQueued(renderKey(liveId));
}

/* 这一场能不能做速报：公演切片做完了、至少做出一个 */
export function clipsDone(showDir: string): ShowInfo | undefined {
  const show: ShowInfo | undefined = stageShowOf(showDir);

  return show?.stage && show.status === 'done' && madeCount(show) > 0 ? show : undefined;
}

function openSchedule(): void {
  window.location.hash = '#/48/Gongyan';
  window.focus();
}

function jobOf(showDir: string, show: ShowInfo, what: string): HighlightJob {
  // 下载队列和通知只用到这几项
  return { liveId: show.liveId, member: `${ show.stage?.team ?? '' } 公演日速报`, title: what, outDir: recapDir(showDir) } as unknown as HighlightJob;
}

/* 备料（下载 + 识别 + 打分）；返回不能开始的原因 */
export function startRecapPrepare(showDir: string): string | undefined {
  const unavailable: string | undefined = highlightUnavailable();

  if (unavailable) return unavailable;

  const show: ShowInfo | undefined = clipsDone(showDir);

  if (!show) return '这一场的公演切片还没做完（要先在「切片」页渲染出至少一个）';

  if (isRecapBusy(show.liveId)) return '这一场的速报已经在做了';

  let prepared: RecapPrepared | undefined;
  const item: QueuedHighlight = {
    key: prepareKey(show.liveId),
    title: `${ show.stage!.team } 公演日速报 ${ show.stage!.date }：备料`,
    kind: '速报备料',
    notice: '速报素材备好了',
    waiting: '排队中，等前面的切片做完…',
    job: jobOf(showDir, show, '备料'),
    open: openSchedule,
    retry: (): void => void startRecapPrepare(showDir),
    async prepare(signal: AbortSignal, report: (progress: HighlightProgress) => void): Promise<PreparedSource> {
      prepared = await prepareRecapSource(showDir, (percent: number, detail: string): void => report({ percent, detail }), signal);

      return { source: showDir, danmu: [] };
    },
    async process(_p: PreparedSource, report: (progress: HighlightProgress) => void, signal: AbortSignal): Promise<string> {
      const info: RecapInfo = await processRecap(prepared!, (percent: number, detail: string): void => report({ percent, detail }), signal);

      notes.delete(showDir);
      changed();

      return `找到 ${ info.candidates.length } 条素材，推荐放 ${ info.candidates.filter((c: RecapInfo['candidates'][number]): boolean => c.picked).length } 条，到「公演排期」里挑`;
    },
    whenEnded(): void {
      changed();
    }
  };

  enqueueHighlight(item);
  notes.delete(showDir);
  changed();

  return undefined;
}

/* 渲染（挑好以后） */
export function startRecapRender(showDir: string): string | undefined {
  const info: RecapInfo | undefined = readRecapSync(showDir);
  const show: ShowInfo | undefined = stageShowOf(showDir);

  if (!info || !show || info.status === 'preparing') return '素材还没备好';

  if (isRecapBusy(info.liveId)) return '这一场的速报正在做';

  enqueueHighlight({
    key: renderKey(info.liveId),
    title: `${ info.team } 公演日速报 ${ info.date }：渲染`,
    kind: '速报渲染',
    notice: '速报做好了',
    job: jobOf(showDir, show, '渲染'),
    open: openSchedule,
    retry: (): void => void startRecapRender(showDir),
    prepare: (): Promise<PreparedSource> => Promise.resolve({ source: showDir, danmu: [] }),
    async process(_p: PreparedSource, report: (progress: HighlightProgress) => void, signal: AbortSignal): Promise<string> {
      const done: RecapInfo = await renderRecap(showDir, (percent: number, detail: string): void => report({ percent, detail }), signal);

      changed();

      return `${ Math.floor((done.output?.seconds ?? 0) / 60) } 分 ${ Math.round((done.output?.seconds ?? 0) % 60) } 秒，在「${ path.basename(showDir) }/速报」里`;
    },
    whenEnded(): void {
      changed();
    }
  });
  changed();

  return undefined;
}

/* 自动开始：最近几天做完切片、还没有速报的场次，过了次日 8:00、服务器的房间看点也做好了，就开始备料 */
async function check(): Promise<void> {
  const base: string | undefined = gongyanBaseDir();
  const unavailable: string | undefined = base ? highlightUnavailable() : '还没有设置保存位置';

  if (!base || unavailable) return taskOff('recap', `切片功能还没有准备好：${ unavailable }`);

  const now: number = Date.now();
  let waiting: number = 0;
  let failure: string | undefined;

  for (const { dir } of allRecordings(base)) {
    const show: ShowInfo | undefined = clipsDone(dir);
    const status: RecapInfo['status'] | undefined = readRecapSync(dir)?.status;

    if (!show?.stage || isRecapBusy(show.liveId) || status === 'waiting' || status === 'done') continue;

    const day: string = dayOf(show.stage.date);
    const { to }: { to: number } = dayWindow(day);

    if (now < to || now > to + (RECENT_DAYS * 86_400_000)) continue;

    try {
      const picks: { ready: boolean; status: string } = await fetchPicks(day);

      if (!picks.ready) {
        notes.set(dir, '等服务器做好这一天的房间看点（北京 8:20 以后），好了自动开始');
        changed();
        waiting += 1;
        continue;
      }
    } catch (err) {
      notes.set(dir, `连不上服务器，过 10 分钟再试：${ err instanceof Error ? err.message : String(err) }`);
      changed();
      failure = err instanceof Error ? err.message : String(err);
      continue;
    }

    startRecapPrepare(dir);
  }

  failure ? taskFailed('recap', failure) : taskOk('recap', waiting > 0 ? `${ waiting } 场在等服务器的房间看点` : undefined);
}

let started: boolean = false;

export function startRecapWatcher(): () => void {
  // 检查脚本用（只有 TEST=true 启动时才有）：直接备料、渲染，换上本机打的内容包看画面
  if (process.env.TEST === 'true') {
    Object.assign(globalThis, { __recapTest: { startRecapPrepare, startRecapRender, readRecapSync, installPack, check } });
  }

  if (started) return (): void => undefined;

  started = true;

  const first: number = window.setTimeout((): void => void check(), 2 * 60_000);
  const timer: number = window.setInterval((): void => void check(), CHECK_MS);

  return (): void => {
    window.clearTimeout(first);
    window.clearInterval(timer);
    started = false;
  };
}

/* 速报文件夹在不在（界面上「打开文件夹」） */
export function hasRecapOutput(showDir: string): boolean {
  const info: RecapInfo | undefined = readRecapSync(showDir);

  return Boolean(info?.output && fs.existsSync(path.join(recapDir(showDir), info.output.video)));
}
