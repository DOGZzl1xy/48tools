import * as fs from 'node:fs';
import { promises as fsP } from 'node:fs';
import * as path from 'node:path';
import type { RecapInfo, RecapCandidate, RecapBlock } from './recapTypes';

/**
 * 速报放在公演录像文件夹里的「速报」下面：速报.json（素材和挑选）、.work（中间文件，做完删掉），
 * 成品四样（用户 12-03 定的）：视频、封面 16x9、封面 4x3、说明.txt（只写标题和时间轴）。
 */
export const RECAP_FOLDER: string = '速报';
export const RECAP_FILE: string = '速报.json';
export const WORK_FOLDER: string = '.work';
const HOUR: number = 3_600_000;

export function recapDir(showDir: string): string {
  return path.join(showDir, RECAP_FOLDER);
}

export function recapFile(showDir: string): string {
  return path.join(recapDir(showDir), RECAP_FILE);
}

export function recapWorkDir(showDir: string): string {
  return path.join(recapDir(showDir), WORK_FOLDER);
}

export function readRecapSync(showDir: string): RecapInfo | undefined {
  try {
    const info: RecapInfo = JSON.parse(fs.readFileSync(recapFile(showDir), 'utf8'));

    return info?.version === 1 ? info : undefined;
  } catch {
    return undefined;
  }
}

export async function writeRecap(showDir: string, info: RecapInfo): Promise<void> {
  const file: string = recapFile(showDir);

  await fsP.mkdir(path.dirname(file), { recursive: true });
  await fsP.writeFile(`${ file }.part`, JSON.stringify({ ...info, updatedAt: Date.now() }, null, 1));
  await fsP.rename(`${ file }.part`, file);
}

/* 公演日（北京）的窗口：这天 8:00 → 次日 8:00 */
export function dayWindow(day: string): { from: number; to: number } {
  const from: number = Date.parse(`${ day }T08:00:00+08:00`);

  return { from, to: from + (24 * HOUR) };
}

/* 2026.12.02 → 2026-12-02 / 12.02 */
export function dayOf(date: string): string {
  return date.replace(/\./g, '-');
}

export function shortDate(date: string): string {
  return date.slice(5);
}

/* 成片、封面、说明的文件名 */
export function outputNames(info: Pick<RecapInfo, 'team' | 'date'>): { video: string; cover: string; cover43: string; text: string } {
  return {
    video: `${ info.team } 公演日速报 ${ shortDate(info.date) }.mp4`,
    cover: '封面 16x9.jpg',
    cover43: '封面 4x3.jpg',
    text: '说明.txt'
  };
}

/* 放进这一期的，按块和推荐顺序排好（收尾的那条放最后） */
export function pickedInOrder(info: Pick<RecapInfo, 'candidates'>): Array<RecapCandidate> {
  const blockOrder: Record<RecapBlock, number> = { stage: 0, live: 1, room: 2, news: 3 };

  return info.candidates
    .filter((item: RecapCandidate): boolean => item.picked)
    .sort((a: RecapCandidate, b: RecapCandidate): number => {
      const ea: number = a.ending ? 1 : 0;
      const eb: number = b.ending ? 1 : 0;

      return (ea - eb) || (blockOrder[a.block] - blockOrder[b.block]) || (a.order - b.order);
    });
}

/* 发布标题（用户 12-03 定的格式），块名按这一期实际有的 */
export function recapTitle(info: Pick<RecapInfo, 'team' | 'date' | 'candidates'>): string {
  const picked: Array<RecapCandidate> = info.candidates.filter((item: RecapCandidate): boolean => item.picked);
  const blocks: Array<string> = [
    picked.some((item: RecapCandidate): boolean => item.block === 'stage') ? '公演集锦' : '',
    picked.some((item: RecapCandidate): boolean => item.block === 'live') ? '直播切片' : '',
    picked.some((item: RecapCandidate): boolean => item.block === 'room' || item.block === 'news') ? '口袋故事' : ''
  ].filter(Boolean);

  return `【公演日速报】 Team ${ info.team } | ${ blocks.join(' ') } | ${ info.date }`;
}

function clock(seconds: number): string {
  const s: number = Math.floor(seconds);

  return `${ Math.floor(s / 60) }:${ String(s % 60).padStart(2, '0') }`;
}

const KIND_TEXT: Record<RecapBlock, string> = { stage: '公演', live: '直播', room: '房间', news: '风波' };

/* 说明.txt：标题 + 时间轴（每段从成片的第几秒开始） */
export function recapText(info: Pick<RecapInfo, 'team' | 'date' | 'candidates'>, timeline: Array<{ at: number; item?: RecapCandidate; label?: string }>): string {
  const lines: Array<string> = timeline.map((entry: { at: number; item?: RecapCandidate; label?: string }): string => {
    const item: RecapCandidate | undefined = entry.item;
    const what: string = item
      ? (item.block === 'stage' ? `公演 ${ item.title }` : `${ KIND_TEXT[item.block] } ${ item.member }：${ item.title }`)
      : entry.label ?? '';

    return `  ${ clock(entry.at) }  ${ what }`;
  });

  return ['标题：', recapTitle(info), '', '时间轴：', ...lines, ''].join('\n');
}

/* 队名统一成 HII、SII、NIII 这样（服务器给的是「TEAM HII」「预备生」这种） */
export function shortTeam(team: string | undefined): string {
  return String(team ?? '').replace(/^TEAM\s*/i, '').trim();
}

/* 标题开头的「名字：」去掉（标题卡和底图上已经写着是谁） */
export function withoutName(title: string, member: string): string {
  const names: Array<string> = member.split('、').filter(Boolean);
  let out: string = title;

  for (const name of names) {
    const rest: string = out.startsWith(name) ? out.slice(name.length) : '';

    if (/^\s*[:：]/.test(rest)) out = rest.replace(/^\s*[:：]\s*/, '');
  }

  return out.trim() || title;
}
