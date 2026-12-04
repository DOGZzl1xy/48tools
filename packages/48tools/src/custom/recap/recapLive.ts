import { promises as fsP } from 'node:fs';
import * as path from 'node:path';
import { getFFmpeg } from '../../utils/utils';
import { downloadStream, highlightDeps } from '../highlight/highlightTask';
import { readPlaylist, downloadSegments, type ReplayPlaylist, type PlaylistSegment } from '../highlight/highlightDownload';
import { runFfmpeg } from '../highlight/highlightFfmpeg';
import { parseLrc } from '../highlight/highlightTime';
import type { DanmuLine } from '../highlight/highlightTypes';
import type { RecapLiveInfo } from './recapTypes';

/**
 * 直播回放：找看点时整场只要声音（ts 里音画在一起，只能整场下，下完只留声音，见 ../highlight/highlightDownload 的 cover）；
 * 剪进速报的那几段，再按 m3u8 的分片位置只下盖住那一段的几个分片（12-02 手工做时 6 段只下了 0.48 GB）。
 */
export async function downloadLiveAudio(
  live: RecapLiveInfo, dir: string, report: (percent: number, detail: string) => void, signal: AbortSignal
): Promise<string> {
  const out: string = path.join(dir, `${ live.liveId }.m4a`);

  try {
    await fsP.access(out);

    return out;
  } catch { /* 还没下 */ }

  const part: string = path.join(dir, `${ live.liveId }.part.m4a`);

  await downloadStream(live.playStreamPath, part, report, signal, path.join(dir, `${ live.liveId }.parts`), path.join(dir, `${ live.liveId }.jpg`));
  await fsP.rename(part, out);

  return out;
}

export async function liveDanmu(live: RecapLiveInfo, dir: string): Promise<Array<DanmuLine>> {
  const file: string = path.join(dir, `${ live.liveId }.lrc`);
  let text: string = '';

  try {
    text = await fsP.readFile(file, 'utf8');
  } catch {
    if (!live.msgFilePath) return [];

    try {
      text = await highlightDeps.fetchText(live.msgFilePath);
      await fsP.writeFile(file, text);
    } catch (err) {
      console.warn('速报：弹幕下载失败', live.liveId, err);

      return [];
    }
  }

  return parseLrc(text);
}

/**
 * 只下一场直播里 [from, to] 这一段（前后各多留一点），合成一个 mp4；返回文件和它在直播里从第几秒开始
 */
export async function downloadLiveWindow(
  live: RecapLiveInfo, from: number, to: number, dir: string, signal: AbortSignal, report?: (detail: string) => void
): Promise<{ file: string; offset: number }> {
  const name: string = `${ live.liveId }-${ Math.round(from) }-${ Math.round(to) }`;
  const out: string = path.join(dir, `${ name }.mp4`);
  const meta: string = path.join(dir, `${ name }.json`);

  try {
    return { file: out, offset: JSON.parse(await fsP.readFile(meta, 'utf8')).offset };
  } catch { /* 还没下 */ }

  const text: string = await highlightDeps.fetchText(live.playStreamPath);
  const playlist: ReplayPlaylist | undefined = readPlaylist(text, live.playStreamPath);

  if (!playlist) throw new Error('这场直播的回放地址读不出分片，没法只下一段');

  let at: number = 0;
  const picked: Array<PlaylistSegment> = [];
  let offset: number = 0;

  for (const segment of playlist.segments) {
    if (at + segment.duration >= from && at <= to) {
      if (picked.length === 0) offset = at;

      picked.push(segment);
    }

    at += segment.duration;
  }

  if (picked.length === 0) throw new Error(`回放里没有 ${ Math.round(from) }–${ Math.round(to) } 秒这一段`);

  const segDir: string = path.join(dir, `${ name }.parts`);

  await fsP.mkdir(segDir, { recursive: true });
  await downloadSegments({
    signal,
    onProgress: (progress: { part: number; detail: string }): void => report?.(progress.detail)
  }, { segments: picked, local: '' }, highlightDeps.fetchSegment!, segDir);

  const local: string = [
    '#EXTM3U', '#EXT-X-VERSION:3', `#EXT-X-TARGETDURATION:${ Math.ceil(Math.max(...picked.map((s: PlaylistSegment): number => s.duration))) }`,
    ...picked.flatMap((s: PlaylistSegment): Array<string> => [`#EXTINF:${ s.duration.toFixed(3) },`, s.file]), '#EXT-X-ENDLIST', ''
  ].join('\n');

  await fsP.writeFile(path.join(segDir, 'local.m3u8'), local);
  // 每个分片的时间戳不一定接得上：重新生成时间戳，声音按时间戳补齐
  await runFfmpeg(getFFmpeg(), [
    '-y', '-v', 'error', '-i', 'local.m3u8', '-map', '0:v:0', '-map', '0:a:0', '-c:v', 'copy',
    '-af', 'aresample=async=1:min_hard_comp=0.04:first_pts=0', '-c:a', 'aac', '-b:a', '192k', path.resolve(out)
  ], { cwd: segDir, signal });
  await fsP.writeFile(meta, JSON.stringify({ offset }));
  await fsP.rm(segDir, { recursive: true, force: true });

  return { file: out, offset };
}
