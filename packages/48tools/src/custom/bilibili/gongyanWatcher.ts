import * as fs from 'node:fs';
import * as path from 'node:path';
import * as process from 'node:process';
import { readJson, writeJson } from '../common/util';
import { getSetting } from '../settings/settingsStore';
import { resolveLocalDir } from '../download/defaultSaveDir';
import { roomInfo } from './biliApi';
import { beijingClock, inWatchWindow, liveShows, stageRoomOf, type ShowInfo } from './gongyanSchedule';
import { requestStageShows } from './gongyanList';
import { taskOk, taskFailed, taskOff } from '../status/taskRegistry';
import {
  startGongyanRecording, startGongyanDanmuCapture, stopGongyanRecording, isGongyanRecording, type GongyanManifest, type GongyanShow
} from './gongyanRecorder';
import { MANIFEST, findRecordingDir, unfinishedRecordings } from './gongyanFiles';
import { stageWant, type StageWant } from './gongyanPlan';
import { startGongyanHighlight } from './gongyanHighlight';
import { prepareGongyanSource } from './gongyanSource';

/**
 * B 站公演自动录制并切片：程序开着时，在北京时间 13:30、18:30（19:30）前后每分钟看一次口袋48 的公演列表
 * （SNH48 的场次和别的剧场的巡演，见 ./gongyanList），有公演开播了、它所在剧场的 B 站直播间也在直播
 * （SNH48 是短号 48，别的剧场见 ./gongyanSchedule 的 STAGE_VENUES；杭州剧场没有直播，不录）：
 *   - 要切的场次（./gongyanPlan：必须切的队、特殊公演、单独勾上的）：录 B 站的视频和弹幕（./gongyanRecorder），录完自动切片（./gongyanHighlight）
 *   - 别的场次：只抓弹幕（很小），以后想切用口袋48 的公演录播补（./gongyanReplay）
 * 不同剧场的场次可能同时演（SNH48 的午场和北京的巡演），各录各的。
 * 录过、抓过的场次记在本机，程序重启不会重来。设置里可以关（gongyanAuto）。
 * 接入点：custom/shell/AppShell.tsx（程序启动后 startGongyanWatcher）。
 */
const CHECK_MS: number = 60_000;
const STORAGE_KEY: string = 'GONGYAN_RECORDED';
const FOLDER: string = 'B站公演';

let timer: ReturnType<typeof setInterval> | undefined;
let checking: boolean = false;

/* 公演录像放在哪：直播录制文件夹，没有就默认保存文件夹，下面的「B站公演」 */
export function gongyanBaseDir(): string | undefined {
  const dir: string | undefined = resolveLocalDir(getSetting('liveRecordDir')) ?? resolveLocalDir(getSetting('downloadDir'));

  return dir ? path.join(dir, FOLDER) : undefined;
}

function notify(title: string, body: string): void {
  try {
    typeof Notification !== 'undefined' && new Notification(title, { body });
  } catch { /* 系统不让弹通知就算了 */ }
}

function recorded(): Array<string> {
  const list: unknown = readJson<unknown>(STORAGE_KEY, []);

  return Array.isArray(list) ? list.filter((item: unknown): item is string => typeof item === 'string') : [];
}

function markRecorded(liveId: string): void {
  writeJson(STORAGE_KEY, [liveId, ...recorded().filter((item: string): boolean => item !== liveId)].slice(0, 100));
}

type Resume = { dir: string; manifest: GongyanManifest };

/* 只抓弹幕、抓到一半程序关了、现在已经演完的：写上结束时间（不然每分钟都会当成「还没抓完」去查一次） */
function closeEndedDanmuCaptures(unfinished: Array<Resume>, live: Array<ShowInfo>): void {
  for (const { dir, manifest } of unfinished) {
    if (!manifest.danmuOnly || live.some((show: ShowInfo): boolean => show.liveId === manifest.show.liveId)) continue;

    let endedAt: number = manifest.startedAt;

    try {
      endedAt = fs.statSync(path.join(dir, manifest.danmu)).mtimeMs;
    } catch { /* 一条弹幕都没抓到 */ }

    try {
      fs.writeFileSync(path.join(dir, MANIFEST), JSON.stringify({ ...manifest, endedAt: Math.round(endedAt) }, null, 2), { encoding: 'utf8' });
    } catch (err) {
      console.warn('B 站公演：写不了结束时间', dir, err);
    }
  }
}

/* 开始录一场（或者接着录、只抓弹幕） */
function startShow(show: ShowInfo, room: number, baseDir: string, resume: Resume | undefined): void {
  const want: StageWant = stageWant(show);
  const info: GongyanShow = resume?.manifest.show ?? {
    liveId: show.liveId,
    title: show.title,
    subTitle: show.subTitle,
    team: want.team ?? '',
    day: beijingClock(new Date()).day
  };

  markRecorded(show.liveId);

  // 接着上次的：上次怎么做的就怎么接着做（录到一半的不丢，只抓弹幕的不中途改录视频）；新开始的看这一场要不要切
  if (resume ? !resume.manifest.danmuOnly : want.cut) {
    startGongyanRecording(info, baseDir, room, (manifestFile: string): void => {
      void startGongyanHighlight(manifestFile).then((reason: string | undefined): void => {
        if (reason) notify(`公演录好了，但没有自动切片：${ show.title }`, reason);
      });
    }, resume);
  } else {
    startGongyanDanmuCapture(info, baseDir, room, resume);
  }
}

async function check(): Promise<void> {
  if (checking) return;

  if (getSetting('gongyanAuto') === false) return taskOff('gongyan', '设置里关了');

  const baseDir: string | undefined = gongyanBaseDir();

  if (!baseDir) return taskOff('gongyan', '还没有指定保存的文件夹');

  // 录到一半程序重启了的场次（有文件夹、没写结束时间、现在没在录）：不管在不在监测时段都要接着录
  const inWindow: boolean = inWatchWindow(new Date());
  const unfinished: Array<Resume> = unfinishedRecordings(baseDir)
    .filter((item: Resume): boolean => !isGongyanRecording(item.manifest.show.liveId));

  if (!inWindow && unfinished.length === 0) return taskOk('gongyan', '现在不在公演时段，到点自动开始看');

  checking = true;

  try {
    const live: Array<ShowInfo> = liveShows(await requestStageShows(false));

    closeEndedDanmuCaptures(unfinished, live);

    const candidates: Array<{ show: ShowInfo; resume?: Resume }> = live
      .filter((show: ShowInfo): boolean => !isGongyanRecording(show.liveId) && stageRoomOf(show) !== undefined)
      .map((item: ShowInfo): { show: ShowInfo; resume?: Resume } => ({ show: item, resume: findRecordingDir(baseDir, item.liveId) }))
      .filter((item: { show: ShowInfo; resume?: Resume }): boolean =>
        (item.resume ? !item.resume.manifest.endedAt : inWindow && !recorded().includes(item.show.liveId)));

    for (const { show, resume } of candidates) {
      const room: number = stageRoomOf(show)!;

      try {
        if (!(await roomInfo(room)).live) continue; // 口袋48 开播了但 B 站还没开：下一分钟再看

        startShow(show, room, baseDir, resume);
      } catch (err) {
        console.warn('B 站公演：检查开播失败', show.title, err);
      }
    }

    taskOk('gongyan', live.length > 0 ? `${ live.length } 场正在演` : '没有正在演的');
  } catch (err) {
    console.warn('B 站公演：检查开播失败', err);
    taskFailed('gongyan', err);
  } finally {
    checking = false;
  }
}

export function startGongyanWatcher(): void {
  // 检查脚本用（只有 TEST=true 启动时才有）：不等口袋48开播，直接录一个 B 站直播间；切片要另外调用
  if (process.env.TEST === 'true') {
    Object.assign(globalThis, {
      __gongyanTest: { startGongyanRecording, stopGongyanRecording, isGongyanRecording, startGongyanHighlight, prepareGongyanSource, roomInfo }
    });
  }

  if (timer) return;

  timer = setInterval((): void => {
    void check();
  }, CHECK_MS);
  void check();
}
