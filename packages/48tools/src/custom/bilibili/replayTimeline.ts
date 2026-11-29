import type { RecordedPart } from '../highlight/highlightStage';
import type { GongyanPart } from './gongyanRecorder';

/**
 * 口袋48 公演录播的时间轴：录播里的每一秒是真实时间的什么时候（不联网，方便测试）。
 * 录播是一个 m3u8，分片的文件名就是这一片开始、结束的时间（毫秒，服务器的时钟）：
 *   /fragments/z1.asia-snh48-2.9999/1795861798416-1795861804422.ts
 * 按它算出录播从什么时候开始、中间有没有断过（断过的话前后两片的时间接不上），就能把 B 站抓的弹幕对到录播上。
 * 2026-11-28 用 TEAM X《Fire X》2.0 那场核对过（同一场既有 B 站的录像又有口袋48 的录播，按声音对）：
 *   - 录播的时间轴很准：2314 个分片，每一片的时间和它在录播里的位置最多差 0.8 秒
 *   - 同样的内容，B 站的观众比分片上写的时间晚一截才看到：前 75 分钟是 12.4 秒，B 站的流断了重连以后是 19.2 秒（各量了 4 处以上，同一段里的数一样）。
 *     这一截没法事先知道，取中间的 15 秒（BILI_DELAY_MS），所以对出来的弹幕会有几秒的误差（弹幕本来就是看到以后过几秒才发的，这点误差看不出来）
 *   - 这台电脑的时钟还慢了 60 秒（./clockSkew），这个要算进去
 * 接入点：./gongyanReplay。
 */
export const BILI_DELAY_MS: number = 15_000;
const GAP_MS: number = 3_000; // 前一片结束到后一片开始差得比这多，算断过

/* m3u8 的内容 → 一段一段连着的录播（start 是服务器时钟的毫秒，duration 是秒）；文件名不是这个样子时返回 undefined */
export function replayParts(playlist: string): Array<RecordedPart> | undefined {
  const parts: Array<RecordedPart> = [];
  let duration: number | undefined;
  let lastEnd: number | undefined;

  for (const raw of playlist.split(/\r?\n/)) {
    const line: string = raw.trim();
    const inf: RegExpExecArray | null = /^#EXTINF:([\d.]+)/.exec(line);

    if (inf) {
      duration = Number(inf[1]);
      continue;
    }

    if (!line || line.startsWith('#')) continue;

    const name: RegExpExecArray | null = /(?:^|\/)(\d{13})-(\d{13})\.ts(?:\?|$)/.exec(line);

    if (!name || duration === undefined) return undefined;

    const start: number = Number(name[1]);
    const end: number = Number(name[2]);
    const last: RecordedPart | undefined = parts.at(-1);

    if (last && lastEnd !== undefined && Math.abs(start - lastEnd) <= GAP_MS) {
      last.duration += duration;
    } else {
      parts.push({ start, duration });
    }

    lastEnd = end;
    duration = undefined;
  }

  return parts.length > 0 ? parts : undefined;
}

/**
 * 换成这台电脑的时钟、B 站观众看到的时间（弹幕就是按这个记的），之后就能和 B 站录的一样对弹幕（highlight/highlightStage 的 mapDanmuToParts）
 * @param { Array<RecordedPart> } parts - replayParts 的结果
 * @param { number } clockSkew - 抓弹幕时这台电脑的时钟慢了多少毫秒
 */
export function partsOnLocalClock(parts: Array<RecordedPart>, clockSkew: number, delay: number = BILI_DELAY_MS): Array<RecordedPart> {
  return parts.map((part: RecordedPart): RecordedPart => ({ start: part.start - clockSkew + delay, duration: part.duration }));
}

/**
 * 下好的录播在 manifest.json 里记成什么样（parts）：
 *   - 有 B 站抓的弹幕、录播分片的时间也读得出来：按分片的时间换成这台电脑的时钟（弹幕是按它记的），之后对弹幕和 B 站录的一样
 *   - 没有弹幕：一整段，从公演的开始时间算（时间对不对无所谓）
 *   - 有弹幕但对不上（分片的时间读不出来、时钟差多少量不出来）：一整段，从 0 算——弹幕的时间都落在它外面，成片里就不显示弹幕
 *     （对错了的弹幕比没有弹幕更糟）
 */
export function replayManifestParts(
  joined: string, duration: number, stime: number, timeline: Array<RecordedPart> | undefined, clockSkew: number | undefined, hasDanmu: boolean = false
): Array<GongyanPart> {
  if (!timeline || clockSkew === undefined) {
    const start: number = hasDanmu ? 0 : stime;

    return [{ file: joined, start, end: start + Math.round(duration * 1000), duration: Number(duration.toFixed(3)) }];
  }

  return partsOnLocalClock(timeline, clockSkew).map((part: RecordedPart): GongyanPart => ({
    file: joined,
    start: Math.round(part.start),
    end: Math.round(part.start + (part.duration * 1000)),
    duration: Number(part.duration.toFixed(3))
  }));
}
