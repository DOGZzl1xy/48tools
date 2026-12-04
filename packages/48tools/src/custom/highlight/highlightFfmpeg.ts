import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import * as fs from 'node:fs';
import { promises as fsP } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as process from 'node:process';
import { trackChild } from '../common/childProcesses';
import { isMac } from '../common/platform';
import { HighlightStopped } from './highlightGemini';
import type { FontSet } from './highlightAss';
import type { Silence } from './highlightTypes';

/**
 * 录播自动切片里跑 ffmpeg 的几个小函数：运行（可以中途停止、报告进度）、读时长、找静音、找字体。
 */
export interface RunOptions {
  cwd?: string;
  signal?: AbortSignal;
  onTime?: (seconds: number) => void; // 已经处理到第几秒（要在参数里加 -progress pipe:1）
  allowFail?: boolean;                // 退出码不是 0 也当成功（只想看它打印的信息时）
}

const STDERR_LIMIT: number = 400_000;
const ERROR_LINES: number = 3;        // 出错时报告最后几行有用的
const ERROR_LINE_LENGTH: number = 200;
const ERROR_LENGTH: number = 360;
const LOG_LINES: number = 40;         // 出错时在控制台记下最后这么多行

/*
 * 不是原因的行：ffmpeg 失败时最后打印的套话（真正的原因在它们前面，ffmpeg 7 以后这种行很多），以及普通的信息、进度。
 * 照 ffmpeg 9.1 实际的输出定的（输出文件夹不存在、没有权限、字幕文件找不到、编码器打不开）
 */
const NOT_CAUSE: Array<RegExp> = [
  /^Conversion failed!?$/i,
  // 「Error opening output file x.mp4.」「Error opening output files: …」；前面带 [out#0/mp4 @ …] 的那一行才是真正的原因，留着
  /^Error opening (?:input|output) files?(?:[ :.]|$)/i,
  /Task finished with error/i,
  /Terminating thread with (?:error|return code)/i,
  /Could not open encoder before EOF/i,
  /Error sending frames to consumers/i,
  /Nothing was written into output file/i,
  /^Exiting normally, received signal/i,
  /^Press \[q\] to stop/i,
  /^(?:Input|Output) #\d|^Stream (?:#|mapping:)|^Duration: |^Metadata:$/, // 输入输出的信息
  /^(?:frame|size)=\s*\S+/i,                // 进度
  /video:\S+\s+audio:\S+\s+subtitle:/i      // 结束时的统计
];

/* 常见的系统原因 → 给人看的说明（按顺序找，用第一个） */
function causeHint(text: string, mac: boolean): string | undefined {
  if (/No space left on device/i.test(text)) return '磁盘满了';

  if (/Permission denied|Operation not permitted/i.test(text)) {
    return mac
      ? '没有权限写这个文件夹（到 系统设置 → 隐私与安全性 → 文件和文件夹 里允许 48tools）'
      : '没有权限写这个文件夹（或者文件正被别的程序打开着）';
  }

  if (/No such file or directory/i.test(text)) return '文件或文件夹不存在（移动硬盘没插？）';

  return undefined;
}

function stderrLines(stderr: string): Array<string> {
  return stderr.split(/\r?\n|\r/).map((line: string): string => line.trim()).filter((line: string): boolean => line !== '');
}

/**
 * ffmpeg 失败时报告什么：最后 2～3 行有用的（跳过「Conversion failed!」这种套话，
 * 「[out#0/mp4 @ 0x…]」里的内存地址去掉，重复的只留一行），前面加上常见原因的中文说明（磁盘满了、没有权限、文件不存在）。
 * 以前只报最后一行，ffmpeg 9 的最后一行常常就是套话，看不出为什么失败
 * @param { string } stderr - ffmpeg 打印在 stderr 上的内容
 * @param { number | null } code - 退出码
 * @param { boolean } [mac] - 是不是 macOS（说明里写去哪里给权限）
 */
export function ffmpegErrorDetail(stderr: string, code: number | null, mac: boolean = isMac): string {
  const lines: Array<string> = stderrLines(stderr).slice(-LOG_LINES)
    .map((line: string): string => line.replace(/\[([^\]@]+?) @ (?:0x)?[0-9a-f]+\]/gi, '[$1]'));
  const useful: Array<string> = lines.filter((line: string): boolean => !NOT_CAUSE.some((pattern: RegExp): boolean => pattern.test(line)));
  // 全是套话时退回到最后两行
  const source: Array<string> = useful.length > 0 ? useful : lines.slice(-2);
  const picked: Array<string> = [];

  for (let i: number = source.length - 1; i >= 0 && picked.length < ERROR_LINES; i--) {
    const line: string = source[i].slice(0, ERROR_LINE_LENGTH);

    if (!picked.includes(line)) picked.unshift(line);
  }

  const detail: string = picked.length > 0 ? picked.join('；').slice(0, ERROR_LENGTH) : `退出码 ${ code }`;
  const hint: string | undefined = causeHint(lines.join('\n'), mac);

  return hint ? `${ hint }。${ detail }` : detail;
}

/**
 * 运行 ffmpeg，返回它打印在 stderr 上的内容
 * @param { string } ffmpeg - 配置的 ffmpeg
 * @param { Array<string> } args
 * @param { RunOptions } [options]
 */
export function runFfmpeg(ffmpeg: string, args: Array<string>, options: RunOptions = {}): Promise<string> {
  return new Promise((resolve: (value: string) => void, reject: (reason: Error) => void): void => {
    if (options.signal?.aborted) {
      reject(new HighlightStopped());

      return;
    }

    const child: ChildProcessWithoutNullStreams = trackChild(spawn(ffmpeg, args, { cwd: options.cwd, windowsHide: true }), 'ffmpeg');
    let stderr: string = '';
    let failed: boolean = false; // 已经报过 error 了（比如找不到 ffmpeg：之后还会来一个退出码 -2 的 close）

    function handleAbort(): void {
      child.kill();
    }

    options.signal?.addEventListener('abort', handleAbort, { once: true });
    child.stdout.on('data', (data: Buffer): void => {
      const matches: Array<RegExpMatchArray> = Array.from(data.toString().matchAll(/out_time_(?:us|ms)=(\d+)/g));

      if (matches.length > 0) options.onTime?.(Number(matches[matches.length - 1][1]) / 1_000_000);
    });
    child.stderr.on('data', (data: Buffer): void => {
      stderr = (stderr + data.toString('utf8')).slice(-STDERR_LIMIT);
    });
    child.on('error', (err: NodeJS.ErrnoException): void => {
      failed = true;
      options.signal?.removeEventListener('abort', handleAbort);
      reject(err.code === 'ENOENT' ? new Error('找不到 FFmpeg，请先在「设置 → 工具路径」里配置') : err);
    });
    child.on('close', (code: number | null): void => {
      options.signal?.removeEventListener('abort', handleAbort);

      if (options.signal?.aborted) {
        reject(new HighlightStopped());
      } else if (code === 0 || options.allowFail) {
        resolve(stderr);
      } else {
        // 完整的最后几十行记在控制台里，以后查得到
        if (!failed) console.error(`ffmpeg 出错（退出码 ${ code }）`, args, `\n${ stderrLines(stderr).slice(-LOG_LINES).join('\n') }`);
        reject(new Error(`ffmpeg 出错：${ ffmpegErrorDetail(stderr, code) }`));
      }
    });
  });
}

/* 一个视频 / 音频文件的时长（秒）。从 ffmpeg -i 打印的信息里读，不需要 ffprobe */
export async function mediaDuration(ffmpeg: string, file: string, signal?: AbortSignal): Promise<number> {
  const log: string = await runFfmpeg(ffmpeg, ['-hide_banner', '-i', file], { signal, allowFail: true });
  const match: RegExpExecArray | null = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(log);

  if (!match) throw new Error('读不出录播的时长，文件可能没有下载完整');

  return (Number(match[1]) * 3_600) + (Number(match[2]) * 60) + Number(match[3]);
}

/* 文件里有没有画面（电台的录音没有） */
export async function hasVideoStream(ffmpeg: string, file: string, signal?: AbortSignal): Promise<boolean> {
  const log: string = await runFfmpeg(ffmpeg, ['-hide_banner', '-i', file], { signal, allowFail: true });

  return /Stream #\d+:\d+.*: Video:/.test(log);
}

/* ffmpeg 的 silencedetect 打印的内容 → 静音的时间段 */
export function parseSilences(log: string): Array<Silence> {
  const list: Array<Silence> = [];
  let start: number | null = null;

  for (const line of log.split('\n')) {
    const startMatch: RegExpExecArray | null = /silence_start: (-?[\d.]+)/.exec(line);
    const endMatch: RegExpExecArray | null = /silence_end: ([\d.]+)/.exec(line);

    if (startMatch) start = Math.max(0, Number(startMatch[1]));

    if (endMatch && start !== null) {
      list.push({ start, end: Number(endMatch[1]) });
      start = null;
    }
  }

  return list;
}

/* 一段音频里的静音（比 -32dB 小、持续 0.45 秒以上） */
export async function detectSilences(ffmpeg: string, file: string, signal?: AbortSignal): Promise<Array<Silence>> {
  const log: string = await runFfmpeg(ffmpeg, [
    '-hide_banner', '-nostats', '-i', file, '-af', 'silencedetect=noise=-32dB:d=0.45', '-f', 'null', '-'
  ], { signal });

  return parseSilences(log);
}

/* 画面上一个点的颜色（YUV）；x、y 要是偶数 */
export async function pixelAt(ffmpeg: string, file: string, time: number, x: number, y: number, signal?: AbortSignal): Promise<{ y: number; u: number; v: number }> {
  const raw: string = `${ file }.pixel`;

  try {
    await runFfmpeg(ffmpeg, [
      '-y', '-v', 'error', '-ss', time.toFixed(3), '-i', file, '-frames:v', '1', '-vf', `crop=2:2:${ x }:${ y }`, '-f', 'rawvideo', '-pix_fmt', 'yuv420p', raw
    ], { signal });

    const data: Buffer = await fsP.readFile(raw);

    if (data.length < 6) throw new Error('读不出成片的画面');

    return { y: data[0], u: data[4], v: data[5] };
  } finally {
    await fsP.rm(raw, { force: true });
  }
}

export const PCM_RATE: number = 8_000;

/**
 * 一段音频的采样（单声道、8kHz，只留人声的频段），找音节用（见 ./highlightAlign）
 * @param { string } ffmpeg
 * @param { string } file - 音频文件；采样先写到它旁边的 .pcm 文件里，读完就删
 * @param { AbortSignal } [signal]
 */
export async function readPcm(ffmpeg: string, file: string, signal?: AbortSignal): Promise<Int16Array> {
  const pcmFile: string = `${ file }.pcm`;

  try {
    await runFfmpeg(ffmpeg, [
      '-y', '-v', 'error', '-i', file, '-ac', '1', '-ar', String(PCM_RATE), '-af', 'highpass=f=200,lowpass=f=3400', '-f', 's16le', pcmFile
    ], { signal });

    const data: Buffer = await fsP.readFile(pcmFile);

    return new Int16Array(data.buffer, data.byteOffset, Math.floor(data.length / 2));
  } finally {
    await fsP.rm(pcmFile, { force: true });
  }
}

const sourceHanFiles: Array<string> = [
  'SourceHanSansSC-Medium.otf', 'SourceHanSansSC-Heavy.otf', 'SourceHanSansSC-Regular.otf', 'SourceHanSansSC-Bold.otf'
];

/**
 * 成片用的字体：电脑上装了思源黑体（四个粗细的 otf）就用它，复制到工作文件夹的 fonts/ 里让 ffmpeg 读；
 * 没装就用系统自带的：Windows 是微软雅黑，macOS 是苹方（em 是字体的上下高度和字号的比例：雅黑 2703/2048，苹方 1400/1000）
 * @param { string } workDir - 成片的工作文件夹
 */
export async function pickFonts(workDir: string): Promise<FontSet> {
  const dirs: Array<string> = isMac ? [
    path.join(os.homedir(), 'Library/Fonts'),
    '/Library/Fonts'
  ] : [
    path.join(process.env.LOCALAPPDATA ?? '', 'Microsoft/Windows/Fonts'),
    path.join(process.env.WINDIR ?? 'C:/Windows', 'Fonts')
  ];
  const found: string | undefined = dirs.find(
    (dir: string): boolean => sourceHanFiles.every((name: string): boolean => fs.existsSync(path.join(dir, name))));

  if (!found && isMac) {
    return { text: 'PingFang SC', heavy: 'PingFang SC', heavyBold: true, regular: 'PingFang SC', em: 1.4 };
  }

  if (!found) {
    return { text: 'Microsoft YaHei', heavy: 'Microsoft YaHei', heavyBold: true, regular: 'Microsoft YaHei', em: 1.32 };
  }

  const target: string = path.join(workDir, 'fonts');

  await fsP.mkdir(target, { recursive: true });

  for (const name of sourceHanFiles) {
    await fsP.copyFile(path.join(found, name), path.join(target, name));
  }

  return {
    text: 'Source Han Sans SC Medium',
    heavy: 'Source Han Sans SC Heavy',
    heavyBold: false,
    regular: 'Source Han Sans SC',
    em: 1.448,
    dir: 'fonts'
  };
}
