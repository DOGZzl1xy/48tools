/**
 * 本机能力：哪些功能要靠这台电脑上装的东西（ffmpeg 和它带的编码器、滤镜，显卡编码，本地打轴模型，agy 命令行），
 * 探测出来以后按「功能」给出开 / 关和原因（Feature Flag）。
 * 这个文件只算，不探测、不碰界面：探测在 ./capabilityProbe，结果放在 ./capabilityStore。
 *
 * 为什么要有：同一套代码跑在 Windows 和 Mac 上，两边装的东西不一样（Mac 上 Homebrew 普通的 ffmpeg 没有字幕滤镜、
 * 显卡编码是 VideoToolbox 不是 NVIDIA、打包后的程序从「访达」打开时找不到 ~/.local/bin 里的 agy）。
 * 以前缺了什么要等切片跑到一半 ffmpeg 报错才知道；现在开始之前就知道，缺的功能不开始，并且说清楚缺什么、怎么补。
 */
import type { StatusLevel, StatusRow } from '../status/statusSummary';
import { MAC_FULL_FFMPEG } from '../common/platform';

export type FeatureKey = 'ffmpeg' | 'clip' | 'gpu' | 'aligner' | 'agy';

export interface FfmpegFacts {
  path: string;              // 探测的是哪个 ffmpeg（设置里填的，或者 PATH 上的 ffmpeg）
  ok: boolean;               // 能不能运行
  version?: string;
  encoders: Array<string>;
  filters: Array<string>;
  error?: string;
}

export interface MachineFacts {
  platform: string;          // process.platform
  arch: string;
  ffmpeg: FfmpegFacts;
  gpu?: string;              // 真的编得出画面的显卡编码器（h264_nvenc / h264_videotoolbox）；没有就是 undefined
  aligner: { supported: boolean; installed: boolean };
  agy: { ok: boolean; command: string; version?: string; error?: string };
}

export interface Feature {
  on: boolean;
  title: string;
  text: string;              // 一句话：现在怎样
  hint?: string;             // 关着时：缺什么、怎么补
}

export type Features = Record<FeatureKey, Feature>;

/* 切片合成要用的 ffmpeg 滤镜：subtitles 来自 libass（压字幕），另外两个是响度和找停顿 */
export const CLIP_FILTERS: Array<string> = ['subtitles', 'loudnorm', 'silencedetect'];


const GPU_NAMES: Record<string, string> = { h264_nvenc: 'NVIDIA（NVENC）', h264_videotoolbox: 'Apple（VideoToolbox）' };

/**
 * 读 `ffmpeg -encoders` / `ffmpeg -filters` 的输出，返回名字的列表。
 * 两者格式一样：说明文字、一行 ------，之后每行「标记 名字 说明」。
 */
export function parseFfmpegList(output: string): Array<string> {
  const lines: Array<string> = output.split(/\r?\n/);
  const start: number = lines.findIndex((line: string): boolean => /^\s*-{4,}\s*$/.test(line));
  const names: Array<string> = [];

  for (const line of lines.slice(start + 1)) {
    const parts: Array<string> = line.trim().split(/\s+/);

    if (parts.length >= 2 && /^[A-Z.|]+$/.test(parts[0])) names.push(parts[1]);
  }

  return names;
}

/* `ffmpeg -version` 第一行里的版本号 */
export function parseFfmpegVersion(output: string): string | undefined {
  return /ffmpeg version (\S+)/.exec(output)?.[1];
}

function ffmpegHint(platform: string): string {
  return platform === 'darwin'
    ? `Mac 上装 Homebrew 的 ffmpeg-full（brew install ffmpeg-full）：装好后设置里不选 ffmpeg 就会用它，选了的话改成 ${ MAC_FULL_FFMPEG }`
    : '在「设置 → 工具路径」里选一个完整版的 ffmpeg（例如 gyan.dev 的 full 版）';
}

/* 按探测到的事实算出每个功能开不开 */
export function computeFeatures(facts: MachineFacts): Features {
  const { ffmpeg, platform }: MachineFacts = facts;
  const missingFilters: Array<string> = CLIP_FILTERS.filter((name: string): boolean => !ffmpeg.filters.includes(name));
  const hasX264: boolean = ffmpeg.encoders.includes('libx264');
  const encoderOk: boolean = hasX264 || facts.gpu !== undefined;

  const ffmpegFeature: Feature = ffmpeg.ok
    ? { on: true, title: 'ffmpeg', text: `${ ffmpeg.version ?? '版本未知' }（${ ffmpeg.path }）` }
    : { on: false, title: 'ffmpeg', text: `运行不了：${ ffmpeg.path }`, hint: `${ ffmpeg.error ? `${ ffmpeg.error }。` : '' }${ ffmpegHint(platform) }` };

  let clip: Feature;

  if (!ffmpeg.ok) {
    clip = { on: false, title: '切片合成', text: '没有能用的 ffmpeg', hint: ffmpegHint(platform) };
  } else if (missingFilters.length > 0 || !encoderOk) {
    const missing: Array<string> = [
      ...missingFilters.map((name: string): string => (name === 'subtitles' ? 'subtitles 滤镜（libass，压字幕用）' : `${ name } 滤镜`)),
      ...(encoderOk ? [] : ['libx264 编码器'])
    ];

    clip = { on: false, title: '切片合成', text: `这个 ffmpeg 缺 ${ missing.join('、') }`, hint: ffmpegHint(platform) };
  } else {
    clip = { on: true, title: '切片合成', text: facts.gpu ? `可以（画面用显卡编码：${ GPU_NAMES[facts.gpu] ?? facts.gpu }）` : '可以（画面用 CPU 编码）' };
  }

  const gpu: Feature = facts.gpu
    ? { on: true, title: '显卡编码', text: GPU_NAMES[facts.gpu] ?? facts.gpu }
    : {
      on: false,
      title: '显卡编码',
      text: ffmpeg.ok ? '用不了，切片合成用 CPU（慢一些，结果一样）' : '没有能用的 ffmpeg',
      hint: platform === 'darwin' ? 'Apple 芯片的 Mac 用 VideoToolbox；ffmpeg 里要有 h264_videotoolbox' : '要 NVIDIA 显卡和较新的驱动，ffmpeg 里要有 h264_nvenc'
    };

  let aligner: Feature;

  if (!facts.aligner.supported) {
    aligner = { on: false, title: '本地打轴模型', text: '这种电脑没有可用的运行程序', hint: '只有 Windows 和 Apple 芯片的 Mac 版；切片时由 Gemini 给字幕时间' };
  } else if (!facts.aligner.installed) {
    aligner = { on: false, title: '本地打轴模型', text: '没装', hint: '设置 → 录播切片 → 本地打轴模型（用本机的 agy 做切片时必须装）' };
  } else {
    aligner = { on: true, title: '本地打轴模型', text: '已安装' };
  }

  const agy: Feature = facts.agy.ok
    ? { on: true, title: 'agy 命令行', text: `${ facts.agy.version ?? '可以运行' }（${ facts.agy.command }）` }
    : {
      on: false,
      title: 'agy 命令行',
      text: '没找到',
      hint: `运行不了「${ facts.agy.command }」${ facts.agy.error ? `（${ facts.agy.error }）` : '' }。只有切片选了「本机的 agy」时才用得到`
    };

  return { ffmpeg: ffmpegFeature, clip, gpu, aligner, agy };
}

/**
 * 现在能不能做切片（只看本机能力这一部分；保存位置、API key 在 highlightTask 的 highlightUnavailable 里看）
 * @param { Features | undefined } features - 还没探测完时是 undefined：不拦（拦了反而什么都做不了，真缺东西时 ffmpeg 会报错）
 * @param { 'api' | 'agy' } via - 切片问 Gemini 走哪条路
 * @return { string | undefined } 不能做时的原因
 */
export function clipBlocked(features: Features | undefined, via: 'api' | 'agy'): string | undefined {
  if (!features) return undefined;

  if (!features.clip.on) return `${ features.clip.text }。${ features.clip.hint ?? '' }`;

  if (via === 'agy' && !features.agy.on) return `切片选了「本机的 agy」，但${ features.agy.hint ?? '找不到 agy' }`;

  return undefined;
}

/**
 * 状态面板「本机能力」那几行。没开的功能分两种：要用而缺了（黄 / 红），或者现在的设置用不到（灰，不算问题）
 * @param { Features } features
 * @param { 'api' | 'agy' } via - 切片问 Gemini 走哪条路：走接口时 agy、本地打轴模型都用不到
 */
export function capabilityRows(features: Features, via: 'api' | 'agy'): Array<StatusRow> {
  const offLevel: Record<FeatureKey, StatusLevel> = {
    ffmpeg: 'error',
    clip: 'warn',
    gpu: 'off',
    aligner: via === 'agy' ? 'warn' : 'off',
    agy: via === 'agy' ? 'warn' : 'off'
  };
  const keys: Array<FeatureKey> = ['ffmpeg', 'clip', 'gpu', 'aligner', 'agy'];

  return keys.map((key: FeatureKey): StatusRow => {
    const feature: Feature = features[key];

    return {
      key: `capability-${ key }`,
      title: feature.title,
      level: feature.on ? 'ok' : offLevel[key],
      text: feature.text,
      hint: feature.on ? undefined : feature.hint
    };
  });
}
