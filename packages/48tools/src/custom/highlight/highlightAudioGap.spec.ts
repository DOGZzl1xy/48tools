/**
 * 录播的声音有断档时，按时间戳补成静音（./highlightAssCore 的 AUDIO_GAP_FILTER）。
 * 起因：2026-11-30 沈馨一场 20 分钟的直播，声音有 39 处断档、一共缺 8.75 秒，整场合成出来越往后声音越提前。
 *
 * 用本机的 ffmpeg 做一段 12 秒的测试录播：声音在 3 ~ 5 秒缺了 2 秒（时间戳是跳过去的），第 8 秒有一声「嘀」，别处没有声音。
 * 画面上的第 8 秒，声音里也应该是第 8 秒；不补的话声音被挤到第 6 秒。本机没有 ffmpeg 时跳过。
 */
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { segmentFilters, renderFilter, AUDIO_GAP_FILTER, LOUDNESS_FILTER } from './highlightAss';
import { stageRenderFilter } from './highlightStageAss';
import { detectSilences, mediaDuration } from './highlightFfmpeg';
import type { FontSet } from './highlightAss';
import type { Segment, Silence } from './highlightTypes';

const FFMPEG: string = 'ffmpeg';
const hasFfmpeg: boolean = spawnSync(FFMPEG, ['-version'], { windowsHide: true }).status === 0;
const fonts: FontSet = { text: 'Microsoft YaHei', heavy: 'Microsoft YaHei', heavyBold: true, regular: 'Microsoft YaHei', em: 1.32 };

function run(args: Array<string>, cwd?: string): SpawnSyncReturns<Buffer> {
  return spawnSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { windowsHide: true, cwd, maxBuffer: 100_000_000 });
}

function piece(start: number, end: number, out: number): Segment {
  return { from: 0, to: 0, start, end, out };
}

describe('滤镜怎么写', (): void => {
  test('不开的时候和以前一样（以前写的草稿照以前那样合成）', (): void => {
    expect(segmentFilters([piece(1, 4, 0), piece(7, 10, 3)]).join(';')).not.toContain('aresample');
    expect(renderFilter([piece(1, 4, 0)], fonts)).toContain('[0:a]atrim=start=1.000:end=4.000');
  });

  test('开了：声音先按时间戳补好，再分给每一截', (): void => {
    expect(segmentFilters([piece(1, 4, 0)], false, true)).toContain(`[0:a]${ AUDIO_GAP_FILTER }[g0]`);
    expect(segmentFilters([piece(1, 4, 0)], false, true).join(';')).toContain('[g0]atrim=start=1.000:end=4.000');

    const two: string = segmentFilters([piece(1, 4, 0), piece(7, 10, 3)], true, true).join(';');

    expect(two).toContain(`[0:a]${ AUDIO_GAP_FILTER },asplit=2[g0][g1]`);
    expect(two).toContain('[g1]atrim=start=7.000:end=10.000');
    expect(two).not.toContain('[0:a]atrim');
    expect(renderFilter([piece(1, 4, 0)], fonts, 'overlay.ass', false, undefined, true)).toContain(AUDIO_GAP_FILTER);
    expect(stageRenderFilter([piece(1, 4, 0)], fonts, 'overlay.ass', undefined, true)).toContain(AUDIO_GAP_FILTER);
    expect(stageRenderFilter([piece(1, 4, 0)], fonts)).not.toContain(AUDIO_GAP_FILTER);
  });
});

(hasFfmpeg ? describe : describe.skip)('声音缺了 2 秒的录播', (): void => {
  let dir: string;
  let source: string;

  /* 那一声「嘀」在第几秒（它前面全是静音） */
  async function beepAt(file: string): Promise<number> {
    const silences: Array<Silence> = await detectSilences(FFMPEG, file);

    expect(silences.length).toBeGreaterThan(0);

    return silences[0].end;
  }

  /* 照合成时的写法剪、拼，只看声音 */
  function cut(segments: Array<Segment>, fillGaps: boolean, name: string): string {
    const out: string = path.join(dir, name);

    expect(run([
      '-i', source, '-filter_complex', [...segmentFilters(segments, false, fillGaps), LOUDNESS_FILTER].join(';'),
      '-map', '[vc]', '-map', '[aout]', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', out
    ]).stderr.toString()).toBe('');

    return out;
  }

  beforeAll((): void => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audio-gap-'));
    source = path.join(dir, 'source.mp4');
    expect(run([
      '-f', 'lavfi', '-i', 'testsrc2=size=360x640:rate=15:duration=12', '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=44100:duration=12',
      // 只留第 8 秒的一声；3 ~ 5 秒的声音整段丢掉，后面的时间戳不变
      '-af', "volume='if(between(t,8,8.3),1,0)':eval=frame,aselect='not(between(t,3,5))'",
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', source
    ]).status).toBe(0);
  });

  afterAll((): void => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('整段合成：不补的话那一声提前了 2 秒，补了就在原来的地方', async (): Promise<void> => {
    expect(await beepAt(cut([piece(0, 12, 0)], false, 'plain.mp4'))).toBeCloseTo(6, 0);

    const filled: string = cut([piece(0, 12, 0)], true, 'filled.mp4');

    expect(Math.abs(await beepAt(filled) - 8)).toBeLessThan(0.15);
    expect(Math.abs(await mediaDuration(FFMPEG, filled) - 12)).toBeLessThan(0.2);
  }, 120_000);

  test('剪成两截（1 ~ 4 秒、7 ~ 10 秒）：那一声在成片的第 4 秒', async (): Promise<void> => {
    expect(Math.abs(await beepAt(cut([piece(1, 4, 0), piece(7, 10, 3)], true, 'two.mp4')) - 4)).toBeLessThan(0.15);
  }, 120_000);

  test('写字幕、找爆点时截的音频：音频里的第几秒就是这一段里的第几秒，从断档中间开始截也一样', async (): Promise<void> => {
    function audio(from: number, length: number, fill: boolean, name: string): Promise<number> {
      const out: string = path.join(dir, name);

      expect(run([
        '-ss', from.toFixed(3), '-t', length.toFixed(3), '-i', source, '-vn', ...(fill ? ['-af', AUDIO_GAP_FILTER] : []),
        '-ac', '1', '-ar', '16000', '-b:a', '48k', out
      ]).status).toBe(0);

      return beepAt(out);
    }

    expect(Math.abs(await audio(2, 8, true, 'a.mp3') - 6)).toBeLessThan(0.15);   // 第 8 秒 - 从第 2 秒开始
    expect(await audio(2, 8, false, 'b.mp3')).toBeLessThan(4.5);                 // 以前：早了 2 秒
    expect(Math.abs(await audio(4, 6, true, 'c.mp3') - 4)).toBeLessThan(0.15);   // 从断档中间开始：前面那 1 秒也补上
  }, 120_000);
});
