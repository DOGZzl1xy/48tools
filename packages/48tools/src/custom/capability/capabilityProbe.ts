import { execFile } from 'node:child_process';
import * as process from 'node:process';
import { pickEncoder, GPU_ENCODER, type EncoderKind } from '../highlight/highlightEncoder';
import { ALIGNER_SUPPORTED } from '../highlight/alignerPlugin';
import { isAlignerInstalled } from '../highlight/alignerRun';
import { agyDefaults } from '../highlight/highlightAgy';
import { parseFfmpegList, parseFfmpegVersion, type FfmpegFacts, type MachineFacts } from './capabilityCore';

/**
 * 真的去看这台电脑上有什么：运行 ffmpeg 列出编码器和滤镜、用显卡编几帧（../highlight/highlightEncoder 的 pickEncoder，
 * 结果和切片合成用的是同一份）、看打轴模型装没装、运行 agy --version。
 * 每个命令最多等 15 秒（显卡试编那一步由 pickEncoder 自己管）。算成功能开关在 ./capabilityCore。
 */
const TIMEOUT: number = 15_000;

interface Output {
  ok: boolean;
  stdout: string;
  error?: string;
}

function run(command: string, args: Array<string>): Promise<Output> {
  return new Promise((resolve: (value: Output) => void): void => {
    execFile(command, args, { timeout: TIMEOUT, maxBuffer: 8 * 1_048_576, windowsHide: true },
      (err: (Error & { code?: unknown }) | null, stdout: string): void => {
        if (!err) {
          resolve({ ok: true, stdout });

          return;
        }

        const error: string = err.code === 'ENOENT' ? '找不到这个程序' : (err.message.split(/\r?\n/)[0] ?? '').slice(0, 200);

        resolve({ ok: false, stdout, error });
      });
  });
}

async function probeFfmpeg(ffmpeg: string): Promise<FfmpegFacts> {
  const version: Output = await run(ffmpeg, ['-hide_banner', '-version']);

  if (!version.ok) return { path: ffmpeg, ok: false, encoders: [], filters: [], error: version.error };

  const [encoders, filters]: [Output, Output] = await Promise.all([
    run(ffmpeg, ['-hide_banner', '-encoders']),
    run(ffmpeg, ['-hide_banner', '-filters'])
  ]);

  return {
    path: ffmpeg,
    ok: true,
    version: parseFfmpegVersion(version.stdout),
    encoders: parseFfmpegList(encoders.stdout),
    filters: parseFfmpegList(filters.stdout)
  };
}

export async function probeMachine(ffmpeg: string): Promise<MachineFacts> {
  const agyCommand: string = agyDefaults.command;
  const [ffmpegFacts, agy]: [FfmpegFacts, Output] = await Promise.all([probeFfmpeg(ffmpeg), run(agyCommand, ['--version'])]);
  let gpu: string | undefined;

  if (ffmpegFacts.ok && ffmpegFacts.encoders.includes(GPU_ENCODER)) {
    const kind: EncoderKind = await pickEncoder(ffmpeg);

    if (kind === 'gpu') gpu = GPU_ENCODER;
  }

  return {
    platform: process.platform,
    arch: process.arch,
    ffmpeg: ffmpegFacts,
    gpu,
    aligner: { supported: ALIGNER_SUPPORTED, installed: ALIGNER_SUPPORTED && isAlignerInstalled() },
    agy: {
      ok: agy.ok,
      command: agyCommand,
      version: agy.ok ? agy.stdout.trim().split(/\r?\n/)[0] || undefined : undefined,
      error: agy.error
    }
  };
}
