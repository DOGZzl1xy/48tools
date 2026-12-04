/**
 * 本地打轴插件装没装：插件文件夹在哪、缺了哪些文件。
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  alignerDir, missingAlignerFiles, isAlignerInstalled, pieceCuts, ALIGNER_MARKER, ALIGNER_EXE, ALIGNER_MODEL_FILE, ALIGNER_TOKENS_FILE
} from './alignerRun';

describe('几分钟的片段切成小段再识别', (): void => {
  test('20 秒以内的不切', (): void => {
    expect(pieceCuts([{ start: 5, end: 6 }], 20)).toEqual([]);
    expect(pieceCuts([], 12.5)).toEqual([]);
  });

  test('切在停顿的正中间：每段不超过 20 秒，取这 20 秒里最靠后的停顿', (): void => {
    // 停顿：4.0~4.6、17.0~18.0、19.9~20.3（中点 20.1，超过 20 秒了不用）、31~33、52~52.5
    const silences: Array<{ start: number; end: number }> = [
      { start: 4, end: 4.6 }, { start: 17, end: 18 }, { start: 19.9, end: 20.3 }, { start: 31, end: 33 }, { start: 52, end: 52.5 }
    ];

    // 0 → 17.5 → 32（17.5 往后 20 秒以内最靠后的停顿）→ 32 往后 20 秒以内没有停顿（52.25 超了一点），到 52 硬切 → 剩下 18 秒不用再切
    expect(pieceCuts(silences, 70)).toEqual([17.5, 32, 52]);
    expect(pieceCuts(silences, 51)).toEqual([17.5, 32]);
  });

  test('一直没有停顿（唱歌、背景音乐）：到 20 秒硬切；太靠前的停顿不用（一段至少 8 秒）', (): void => {
    expect(pieceCuts([], 65)).toEqual([20, 40, 60]);
    expect(pieceCuts([{ start: 3, end: 4 }, { start: 22, end: 23 }], 45)).toEqual([20, 40]); // 3.5 太靠前；22.5 离 20 只有 2.5 秒
    expect(pieceCuts([{ start: 3, end: 4 }, { start: 29, end: 30 }], 45)).toEqual([20, 29.5]);
  });
});

describe('alignerRun', (): void => {
  const saved: string | undefined = process.env.LOCALAPPDATA;
  let local: string;

  beforeEach((): void => {
    local = fs.mkdtempSync(path.join(os.tmpdir(), 'aligner-'));
    process.env.LOCALAPPDATA = local;
  });

  afterEach((): void => {
    if (saved === undefined) {
      delete process.env.LOCALAPPDATA;
    } else {
      process.env.LOCALAPPDATA = saved;
    }

    fs.rmSync(local, { recursive: true, force: true });
  });

  test('插件在 LOCALAPPDATA 下面；没有这个环境变量时用它的默认位置，不是用户文件夹本身', (): void => {
    expect(alignerDir()).toBe(path.join(local, '48tools-plugins', 'aligner'));
    delete process.env.LOCALAPPDATA;
    // Windows 上是 LOCALAPPDATA 的默认位置；macOS 上是 ~/Library/Application Support
    const fallback: Array<string> = process.platform === 'darwin' ? ['Library', 'Application Support'] : ['AppData', 'Local'];

    expect(alignerDir()).toBe(path.join(os.homedir(), ...fallback, '48tools-plugins', 'aligner'));
  });

  test('四个文件都在才算装好，缺了哪个能说出来', (): void => {
    const files: Array<string> = [ALIGNER_MARKER, ALIGNER_EXE, ALIGNER_MODEL_FILE, ALIGNER_TOKENS_FILE];

    expect(missingAlignerFiles()).toEqual(files);

    for (const file of files.slice(1)) {
      fs.mkdirSync(path.dirname(path.join(alignerDir(), file)), { recursive: true });
      fs.writeFileSync(path.join(alignerDir(), file), '');
    }

    expect(missingAlignerFiles()).toEqual([ALIGNER_MARKER]); // 没装完（没有 installed.json）
    expect(isAlignerInstalled()).toBe(false);

    fs.writeFileSync(path.join(alignerDir(), ALIGNER_MARKER), '{}');
    expect(missingAlignerFiles()).toEqual([]);
    expect(isAlignerInstalled()).toBe(true);
  });
});
