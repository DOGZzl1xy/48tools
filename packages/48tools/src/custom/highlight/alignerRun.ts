import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import * as fs from 'node:fs';
import { promises as fsP } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as process from 'node:process';
import { trackChild } from '../common/childProcesses';
import { localAppDataDir } from '../common/platform';
import { runFfmpeg, detectSilences } from './highlightFfmpeg';
import { HighlightStopped } from './highlightGemini';
import { parseRecognizerOutput, parseRecognizerFiles, type TimedToken } from './highlightTokens';

/**
 * 「本地打轴」插件里和使用有关的部分：插件装在哪、装没装、怎么调用它识别一段音频。
 * 安装和卸载在 ./alignerPlugin（那边要联网下载，这边不联网，测试里可以直接用）。
 *
 * 插件装在 %LOCALAPPDATA%\48tools-plugins\aligner 里（macOS 在 ~/Library/Application Support/48tools-plugins/aligner；不在程序文件夹里，重新打包、升级都不用重装）：
 *   runtime\<运行程序的名字>\bin\sherpa-onnx-offline.exe 和它要的 dll（macOS：bin/sherpa-onnx-offline 和 lib/libonnxruntime.dylib）
 *   model\<模型的名字>\model.int8.onnx、tokens.txt
 *   installed.json   装完才写，用来判断装没装好
 * 用的时候像 ffmpeg 一样当成外部程序调用：给它一个 16kHz 的 wav，它在标准输出里打印一行 JSON（每个字和它开始的时间）。
 */
/* 运行程序按系统分：Windows 64 位、macOS Apple 芯片（同一个版本的 sherpa-onnx，命令行参数和输出一样） */
const IS_MAC_ARM: boolean = process.platform === 'darwin' && process.arch === 'arm64';

export const ALIGNER_RUNTIME: string = IS_MAC_ARM
  ? 'sherpa-onnx-v2.0.2-osx-arm64-shared-no-tts'
  : 'sherpa-onnx-v2.0.2-win-x64-shared-MT-Release-no-tts';
export const ALIGNER_MODEL: string = 'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2025-09-09';
export const ALIGNER_MARKER: string = 'installed.json';

/* 下面这些都是相对于插件文件夹的路径。调用识别程序时当前文件夹设成插件文件夹、参数全用相对路径，用户名里有中文也不会出问题 */
export const ALIGNER_EXE: string = path.join('runtime', ALIGNER_RUNTIME, 'bin', IS_MAC_ARM ? 'sherpa-onnx-offline' : 'sherpa-onnx-offline.exe');
export const ALIGNER_MODEL_FILE: string = path.join('model', ALIGNER_MODEL, 'model.int8.onnx');
export const ALIGNER_TOKENS_FILE: string = path.join('model', ALIGNER_MODEL, 'tokens.txt');
const WORK_FOLDER: string = 'work';

export function alignerDir(): string {
  // 没有 LOCALAPPDATA 时用它在 Windows 上的默认位置（原来退回到用户文件夹本身，那里找不到已经装好的插件）；macOS 在 ~/Library/Application Support
  return path.join(localAppDataDir(), '48tools-plugins', 'aligner');
}

/* 插件文件夹里缺了哪些文件（都在就是装好了） */
export function missingAlignerFiles(): Array<string> {
  const dir: string = alignerDir();

  return [ALIGNER_MARKER, ALIGNER_EXE, ALIGNER_MODEL_FILE, ALIGNER_TOKENS_FILE].filter((file: string): boolean => !fs.existsSync(path.join(dir, file)));
}

export function isAlignerInstalled(): boolean {
  return missingAlignerFiles().length === 0;
}

/**
 * 运行一个外部程序，返回它的标准输出
 * @param { string } command
 * @param { Array<string> } args
 * @param { string } cwd
 * @param { AbortSignal } [signal] - 中止时结束这个程序，报 HighlightStopped
 */
export function runTool(command: string, args: Array<string>, cwd: string, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve: (stdout: string) => void, reject: (reason: Error) => void): void => {
    if (signal?.aborted) {
      reject(new HighlightStopped());

      return;
    }

    const child: ChildProcessWithoutNullStreams = trackChild(spawn(command, args, { cwd, windowsHide: true }), path.basename(command));
    const out: Array<Buffer> = [];
    let err: string = '';

    function handleAbort(): void {
      child.kill();
    }

    signal?.addEventListener('abort', handleAbort, { once: true });
    child.stdout.on('data', (data: Buffer): number => out.push(data));
    child.stderr.on('data', (data: Buffer): void => {
      err = (err + data.toString('utf8')).slice(-4_000);
    });
    child.on('error', (error: Error): void => {
      signal?.removeEventListener('abort', handleAbort);
      reject(error);
    });
    child.on('close', (code: number | null): void => {
      signal?.removeEventListener('abort', handleAbort);

      if (signal?.aborted) {
        reject(new HighlightStopped());
      } else if (code === 0) {
        resolve(Buffer.concat(out).toString('utf8'));
      } else {
        reject(new Error(`${ path.basename(command) } 出错（退出码 ${ code }）：${ err.trim().split(/\r?\n/).pop()?.slice(0, 200) ?? '' }`));
      }
    });
  });
}

let counter: number = 0;
const CHUNK_SECONDS: number = 30;  // 长音频切成这么长的小段分别识别（模型是按 30 秒以内的话训练的，太长会漏）
const LONG_SECONDS: number = 300;  // 超过这么长的按固定的 30 秒切；几分钟的片段在停顿的地方切（见 pieceCuts）
const WAV_HEADER: number = 44;
const WAV_BYTES_PER_SECOND: number = 16_000 * 2;
const FILES_PER_RUN: number = 80;
const PIECE_SECONDS: number = 20;  // 几分钟的片段切成的小段最长这么长
const PIECE_MIN_SECONDS: number = 8; // 最短这么长（最后一段可以更短）

/**
 * 几分钟的片段在哪几个地方切开再识别：每一小段不超过 max 秒，尽量切在停顿的正中间（不会把一个字切成两半），
 * 这一段里一直没有停顿（唱歌、背景音乐）就到 max 秒硬切。不用切时返回空的。
 * 以前几分钟的片段是整段识别的。说话为主的片段没有问题，但中间有唱歌时模型会把后面的话漏掉一大半：
 * 2026-12-02 一位成员边唱《北京欢迎你》边说话的两分钟，整段识别时「这个歌不能这么唱，这个歌应该唱得那个，
 * 唱得正能量一点，不能用这种太慵懒的调唱」只听出「歌不这歌唱」「一点」「的」七个字，切开以后每一句都听出来了
 * @param { Array<{ start: number; end: number }> } silences - 这段音频里的停顿
 * @param { number } length - 这段音频的长度（秒）
 */
export function pieceCuts(
  silences: Array<{ start: number; end: number }>, length: number, max: number = PIECE_SECONDS, min: number = PIECE_MIN_SECONDS
): Array<number> {
  const middles: Array<number> = silences.map((silence: { start: number; end: number }): number => (silence.start + silence.end) / 2);
  const cuts: Array<number> = [];
  let at: number = 0;

  while (length - at > max) {
    const from: number = at;
    // 这一小段里最靠后的那个停顿
    const pause: number | undefined = middles.findLast((time: number): boolean => time >= from + min && time <= from + max);

    at = pause ?? from + max;
    cuts.push(at);
  }

  return cuts;
}

/* wav 文件里的采样从第几个字节开始（ffmpeg 写的 wav 在采样前面可能还有一块说明，不一定正好是 44 个字节） */
function wavDataOffset(wav: Buffer): number {
  const at: number = wav.indexOf('data', 12, 'latin1');

  return at === -1 ? WAV_HEADER : at + 8;
}

/* 16kHz 单声道 16 位采样前面的 wav 文件头 */
function wavHeader(bytes: number): Buffer {
  const header: Buffer = Buffer.alloc(WAV_HEADER);

  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(36 + bytes, 4);
  header.write('WAVEfmt ', 8, 'latin1');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);  // PCM
  header.writeUInt16LE(1, 22);  // 单声道
  header.writeUInt32LE(16_000, 24);
  header.writeUInt32LE(WAV_BYTES_PER_SECOND, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'latin1');
  header.writeUInt32LE(bytes, 40);

  return header;
}

function recognizerArgs(files: Array<string>): Array<string> {
  return [
    `--tokens=${ ALIGNER_TOKENS_FILE }`,
    `--sense-voice-model=${ ALIGNER_MODEL_FILE }`,
    '--sense-voice-language=zh',
    '--sense-voice-use-itn=false',
    `--num-threads=${ Math.max(1, Math.min(4, os.cpus().length - 1)) }`,
    ...files
  ];
}

/**
 * 用本地模型识别一段音频（几分钟的片段，或者半小时的一整段），返回每个字和它开始的时间；没装插件时返回 null
 * @param { string } ffmpeg
 * @param { string } audioFile - 任意格式的音频文件
 * @param { AbortSignal } [signal]
 */
export async function recognizeAudio(ffmpeg: string, audioFile: string, signal?: AbortSignal): Promise<Array<TimedToken> | null> {
  if (!isAlignerInstalled()) return null;

  const dir: string = alignerDir();
  const wav: string = path.join(WORK_FOLDER, `${ process.pid }-${ Date.now() }-${ counter++ }.wav`);

  await fsP.mkdir(path.join(dir, WORK_FOLDER), { recursive: true });

  try {
    await runFfmpeg(ffmpeg, ['-y', '-v', 'error', '-i', audioFile, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', path.join(dir, wav)], { signal });

    // 几分钟以内的片段：在停顿的地方切成小段分别识别（见 pieceCuts），再把每段的时间加上它在整段里的位置；短到不用切的整段识别
    if ((await fsP.stat(path.join(dir, wav))).size <= WAV_HEADER + (LONG_SECONDS * WAV_BYTES_PER_SECOND)) {
      const data: Buffer = await fsP.readFile(path.join(dir, wav));
      const samples: Buffer = data.subarray(wavDataOffset(data));
      const cuts: Array<number> = pieceCuts(await detectSilences(ffmpeg, path.join(dir, wav), signal), samples.length / WAV_BYTES_PER_SECOND);

      if (cuts.length === 0) return parseRecognizerOutput(await runTool(path.join(dir, ALIGNER_EXE), recognizerArgs([wav]), dir, signal));

      const pieceDir: string = wav.replace(/\.wav$/, '');
      // 每一小段从第几个字节开始（落在采样的边界上）
      const starts: Array<number> = [0, ...cuts.map((time: number): number => Math.round(time * 16_000) * 2)];

      await fsP.mkdir(path.join(dir, pieceDir), { recursive: true });

      try {
        const names: Array<string> = starts.map((start: number, order: number): string => path.join(pieceDir, `${ String(order).padStart(5, '0') }.wav`));

        await Promise.all(starts.map((start: number, order: number): Promise<void> => {
          const piece: Buffer = samples.subarray(start, starts[order + 1] ?? samples.length);

          return fsP.writeFile(path.join(dir, names[order]), Buffer.concat([wavHeader(piece.length), piece]));
        }));

        const results: Array<Array<TimedToken>> = parseRecognizerFiles(await runTool(path.join(dir, ALIGNER_EXE), recognizerArgs(names), dir, signal));

        if (results.length !== names.length) throw new Error(`本地识别的结果数量不对（给了 ${ names.length } 段，回来 ${ results.length } 段）`);

        return results.flatMap((tokens: Array<TimedToken>, order: number): Array<TimedToken> => (
          tokens.map((token: TimedToken): TimedToken => ({ text: token.text, time: (starts[order] / WAV_BYTES_PER_SECOND) + token.time }))));
      } finally {
        await fsP.rm(path.join(dir, pieceDir), { recursive: true, force: true });
      }
    }

    // 长音频（找爆点时的半小时一段）：切成 30 秒的小段，一次交给识别程序几十个文件，再把每段的时间加上它在整段里的位置
    const chunkDir: string = wav.replace(/\.wav$/, '');

    await fsP.mkdir(path.join(dir, chunkDir), { recursive: true });

    try {
      await runFfmpeg(ffmpeg, [
        '-y', '-v', 'error', '-i', path.join(dir, wav), '-f', 'segment', '-segment_time', String(CHUNK_SECONDS), '-c:a', 'pcm_s16le',
        path.join(dir, chunkDir, '%05d.wav')
      ], { signal });

      const names: Array<string> = (await fsP.readdir(path.join(dir, chunkDir))).filter((name: string): boolean => name.endsWith('.wav')).sort();
      const tokens: Array<TimedToken> = [];
      let offset: number = 0;

      for (let from: number = 0; from < names.length; from += FILES_PER_RUN) {
        const batch: Array<string> = names.slice(from, from + FILES_PER_RUN);
        const results: Array<Array<TimedToken>> = parseRecognizerFiles(await runTool(
          path.join(dir, ALIGNER_EXE), recognizerArgs(batch.map((name: string): string => path.join(chunkDir, name))), dir, signal));

        if (results.length !== batch.length) throw new Error(`本地识别的结果数量不对（给了 ${ batch.length } 段，回来 ${ results.length } 段）`);

        for (const [order, name] of batch.entries()) {
          for (const token of results[order]) tokens.push({ text: token.text, time: offset + token.time });

          // 这一小段实际有多长，从文件大小算（切的地方不一定正好是 30 秒）
          offset += ((await fsP.stat(path.join(dir, chunkDir, name))).size - WAV_HEADER) / WAV_BYTES_PER_SECOND;
        }
      }

      return tokens;
    } finally {
      await fsP.rm(path.join(dir, chunkDir), { recursive: true, force: true });
    }
  } finally {
    await fsP.rm(path.join(dir, wav), { force: true });
  }
}
