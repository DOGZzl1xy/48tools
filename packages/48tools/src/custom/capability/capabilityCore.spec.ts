/**
 * 本机能力（capabilityCore）：
 *   - 读 ffmpeg -encoders / -filters / -version 的输出
 *   - 按探测到的事实算出功能开关：ffmpeg 缺字幕滤镜时不能切片，Mac 上提示装 ffmpeg-full；显卡编码用不了只是慢一些
 *   - 切片拦不拦：没探测完不拦；选了 agy 但找不到 agy 时拦
 *   - 状态面板的几行：现在的设置用不到的功能是灰的
 */
import {
  parseFfmpegList, parseFfmpegVersion, computeFeatures, clipBlocked, capabilityRows, type MachineFacts, type Features
} from './capabilityCore';
import { MAC_FULL_FFMPEG } from '../common/platform';
import type { StatusRow } from '../status/statusSummary';

const ENCODERS: string = [
  'Encoders:',
  ' V..... = Video',
  ' A..... = Audio',
  ' .....D = Supports direct rendering method 1',
  ' ------',
  ' V....D libx264              libx264 H.264 / AVC / MPEG-4 AVC / MPEG-4 part 10 (codec h264)',
  ' V....D h264_videotoolbox    VideoToolbox H.264 Encoder (codec h264)',
  ' A....D aac                  AAC (Advanced Audio Coding)',
  ''
].join('\r\n');

const FILTERS: string = [
  'Filters:',
  '  T.. = Timeline support',
  '  | = Source or sink filter',
  '  ------',
  ' TS aap               AA->A      Apply Affine Projection algorithm to first audio stream.',
  ' .. loudnorm          A->A       EBU R128 loudness normalization',
  ' .. silencedetect     A->A       Detect silence.',
  ' .. subtitles         V->V       Render text subtitles onto input video using the libass library.',
  ' .. color             |->V       Provide an uniformly colored input.'
].join('\n');

function facts(patch: Partial<MachineFacts> = {}): MachineFacts {
  return {
    platform: 'darwin',
    arch: 'arm64',
    ffmpeg: {
      path: MAC_FULL_FFMPEG,
      ok: true,
      version: '9.1',
      encoders: ['libx264', 'h264_videotoolbox', 'aac'],
      filters: ['subtitles', 'loudnorm', 'silencedetect']
    },
    gpu: 'h264_videotoolbox',
    aligner: { supported: true, installed: true },
    agy: { ok: true, command: 'agy', version: '1.5.15' },
    ...patch
  };
}

describe('读 ffmpeg 的输出', (): void => {
  test('编码器、滤镜：跳过说明，只要 ------ 以后每行的名字', (): void => {
    expect(parseFfmpegList(ENCODERS)).toEqual(['libx264', 'h264_videotoolbox', 'aac']);
    expect(parseFfmpegList(FILTERS)).toEqual(['aap', 'loudnorm', 'silencedetect', 'subtitles', 'color']);
  });

  test('没有 ------ 时整段都当列表读，读不出就是空的', (): void => {
    expect(parseFfmpegList('')).toEqual([]);
    expect(parseFfmpegList(' V....D libx264  libx264 H.264')).toEqual(['libx264']);
  });

  test('版本号', (): void => {
    expect(parseFfmpegVersion('ffmpeg version 9.1 Copyright (c) 2000-2026 the FFmpeg developers\nbuilt with')).toBe('9.1');
    expect(parseFfmpegVersion('ffmpeg version 2026-11-20-git-abc-full_build-www.gyan.dev Copyright')).toBe('2026-11-20-git-abc-full_build-www.gyan.dev');
    expect(parseFfmpegVersion('什么都不是')).toBeUndefined();
  });
});

describe('功能开关', (): void => {
  test('东西都在：全开，切片写明用的是显卡编码', (): void => {
    const features: Features = computeFeatures(facts());

    expect(Object.values(features).every((feature: { on: boolean }): boolean => feature.on)).toBe(true);
    expect(features.clip.text).toContain('VideoToolbox');
    expect(clipBlocked(features, 'agy')).toBeUndefined();
  });

  test('Homebrew 普通的 ffmpeg（没有 libass）：不能切片，Mac 上提示装 ffmpeg-full', (): void => {
    const features: Features = computeFeatures(facts({
      ffmpeg: { path: 'ffmpeg', ok: true, version: '8.1', encoders: ['libx264', 'h264_videotoolbox'], filters: ['loudnorm', 'silencedetect'] }
    }));

    expect(features.ffmpeg.on).toBe(true);
    expect(features.clip.on).toBe(false);
    expect(features.clip.text).toContain('subtitles');
    expect(features.clip.hint).toContain('brew install ffmpeg-full');
    expect(features.clip.hint).toContain(MAC_FULL_FFMPEG);
    expect(clipBlocked(features, 'api')).toContain('subtitles');
  });

  test('Windows 上缺东西：提示去设置里选完整版的 ffmpeg，不提 Homebrew', (): void => {
    const features: Features = computeFeatures(facts({
      platform: 'win32',
      ffmpeg: { path: 'ffmpeg', ok: true, encoders: ['aac'], filters: ['subtitles', 'loudnorm', 'silencedetect'] },
      gpu: undefined
    }));

    expect(features.clip.on).toBe(false);
    expect(features.clip.text).toContain('libx264');
    expect(features.clip.hint).not.toContain('brew');
    expect(features.gpu.hint).toContain('NVIDIA');
  });

  test('Anaconda 那种没有 libx264 的 ffmpeg，但显卡编码能用：还是能切', (): void => {
    const features: Features = computeFeatures(facts({
      ffmpeg: { path: 'ffmpeg', ok: true, encoders: ['h264_videotoolbox'], filters: ['subtitles', 'loudnorm', 'silencedetect'] }
    }));

    expect(features.clip.on).toBe(true);
  });

  test('ffmpeg 运行不了：ffmpeg、切片都关，写着原因', (): void => {
    const features: Features = computeFeatures(facts({
      ffmpeg: { path: '/没有/ffmpeg', ok: false, encoders: [], filters: [], error: '找不到这个程序' }, gpu: undefined
    }));

    expect(features.ffmpeg.on).toBe(false);
    expect(features.ffmpeg.hint).toContain('找不到这个程序');
    expect(features.clip.on).toBe(false);
    expect(features.gpu.text).toBe('没有能用的 ffmpeg');
  });

  test('显卡编码用不了：只是慢一些，切片照样能做', (): void => {
    const features: Features = computeFeatures(facts({ gpu: undefined }));

    expect(features.gpu.on).toBe(false);
    expect(features.clip.on).toBe(true);
    expect(features.clip.text).toContain('CPU');
  });

  test('找不到 agy：走接口时不拦，选了 agy 才拦', (): void => {
    const features: Features = computeFeatures(facts({ agy: { ok: false, command: 'agy', error: '找不到这个程序' } }));

    expect(clipBlocked(features, 'api')).toBeUndefined();
    expect(clipBlocked(features, 'agy')).toContain('agy');
  });

  test('打轴模型：这种电脑没有、没装、装了', (): void => {
    expect(computeFeatures(facts({ aligner: { supported: false, installed: false } })).aligner.text).toContain('没有可用');
    expect(computeFeatures(facts({ aligner: { supported: true, installed: false } })).aligner.on).toBe(false);
    expect(computeFeatures(facts()).aligner.on).toBe(true);
  });

  test('还没探测完：不拦', (): void => {
    expect(clipBlocked(undefined, 'agy')).toBeUndefined();
  });
});

describe('状态面板的几行', (): void => {
  test('现在的设置用不到的（走接口时的 agy、打轴模型，显卡编码）是灰的；要用而缺了是黄的；ffmpeg 不能用是红的', (): void => {
    const features: Features = computeFeatures(facts({
      ffmpeg: { path: 'ffmpeg', ok: false, encoders: [], filters: [] },
      gpu: undefined,
      aligner: { supported: true, installed: false },
      agy: { ok: false, command: 'agy' }
    }));
    const level: (rows: Array<StatusRow>, key: string) => string | undefined = (rows: Array<StatusRow>, key: string): string | undefined => (
      rows.find((row: StatusRow): boolean => row.key === `capability-${ key }`)?.level);
    const viaApi: Array<StatusRow> = capabilityRows(features, 'api');
    const viaAgy: Array<StatusRow> = capabilityRows(features, 'agy');

    expect(viaApi.map((row: StatusRow): string => row.key)).toEqual(
      ['capability-ffmpeg', 'capability-clip', 'capability-gpu', 'capability-aligner', 'capability-agy']);
    expect([level(viaApi, 'ffmpeg'), level(viaApi, 'clip'), level(viaApi, 'gpu'), level(viaApi, 'aligner'), level(viaApi, 'agy')])
      .toEqual(['error', 'warn', 'off', 'off', 'off']);
    expect([level(viaAgy, 'aligner'), level(viaAgy, 'agy')]).toEqual(['warn', 'warn']);
    expect(capabilityRows(computeFeatures(facts()), 'agy').every((row: StatusRow): boolean => row.level === 'ok' && !row.hint)).toBe(true);
  });
});
