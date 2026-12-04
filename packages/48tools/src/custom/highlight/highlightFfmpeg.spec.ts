/**
 * ffmpeg 失败时报告什么（ffmpegErrorDetail）：跳过最后那几行套话，报真正的原因，常见的系统原因加上中文说明。
 * 例子是 ffmpeg 9.1 实际打印的。最后一组真的跑一次 ffmpeg（本机没有时跳过）。
 */
import { spawnSync } from 'node:child_process';
import * as os from 'node:os';
import * as path from 'node:path';
import { ffmpegErrorDetail, runFfmpeg } from './highlightFfmpeg';

const FFMPEG: string = 'ffmpeg';
const hasFfmpeg: boolean = spawnSync(FFMPEG, ['-version'], { windowsHide: true }).status === 0;

const OUTPUT_MISSING: string = [
  '[out#0/mp4 @ 0x790ec04900] Error opening output /Volumes/T7/切片/x.mp4: No such file or directory',
  'Error opening output file /Volumes/T7/切片/x.mp4.',
  'Error opening output files: No such file or directory',
  ''
].join('\n');

const NO_PERMISSION: string = [
  'Input #0, lavfi, from \'color=c=black:s=64x64:r=5\':',
  '  Duration: N/A, start: 0.000000, bitrate: N/A',
  '  Stream #0:0: Video: wrapped_avframe, yuv420p, 64x64 [SAR 1:1 DAR 1:1], 5 fps, 5 tbr, 5 tbn',
  '[out#0/mp4 @ 0x779b02c3c0] Error opening output ro/x.mp4: Permission denied',
  'Error opening output file ro/x.mp4.',
  'Error opening output files: Permission denied'
].join('\n');

const ENCODER_FAILED: string = [
  'Stream mapping:',
  '  Stream #0:0 -> #0:0 (wrapped_avframe (native) -> h264 (libx264))',
  'Press [q] to stop, [?] for help',
  '[libx264 @ 0x7b36c58a80] width not divisible by 2 (63x63)',
  '[vost#0:0/libx264 @ 0x7b36c5c000] [enc:libx264 @ 0x7b370600a0] Error while opening encoder - maybe incorrect parameters such as bit_rate, rate, width or height.',
  '[vf#0:0 @ 0x7b37064a00] Error sending frames to consumers: Generic error in an external library',
  '[vf#0:0 @ 0x7b37064a00] Task finished with error: Generic error in an external library',
  '[vf#0:0 @ 0x7b37064a00] Terminating thread with error: Generic error in an external library',
  '[vost#0:0/libx264 @ 0x7b36c5c000] [enc:libx264 @ 0x7b370600a0] Could not open encoder before EOF',
  '[vost#0:0/libx264 @ 0x7b36c5c000] Task finished with error: Invalid argument',
  '[vost#0:0/libx264 @ 0x7b36c5c000] Terminating thread with error: Invalid argument',
  '[out#0/mp4 @ 0x7b370503c0] Nothing was written into output file, because at least one of its streams received no packets.',
  'frame=    0 fps=0.0 q=0.0 Lsize=       0KiB time=N/A bitrate=N/A speed=N/A elapsed=0:00:00.00    ',
  'Conversion failed!'
].join('\n');

describe('ffmpeg 出错时报告什么', (): void => {
  test('输出文件夹不存在：报 [out#0/mp4] 那一行（去掉内存地址），说明文件夹不存在', (): void => {
    expect(ffmpegErrorDetail(OUTPUT_MISSING, 254)).toBe(
      '文件或文件夹不存在（移动硬盘没插？）。[out#0/mp4] Error opening output /Volumes/T7/切片/x.mp4: No such file or directory');
  });

  test('没有权限：Mac 上说去哪里给权限，Windows 上提一句文件可能被打开着；输入的信息不算原因', (): void => {
    expect(ffmpegErrorDetail(NO_PERMISSION, 254, true)).toBe(
      '没有权限写这个文件夹（到 系统设置 → 隐私与安全性 → 文件和文件夹 里允许 48tools）。[out#0/mp4] Error opening output ro/x.mp4: Permission denied');
    expect(ffmpegErrorDetail(NO_PERMISSION, 254, false)).toMatch(/^没有权限写这个文件夹（或者文件正被别的程序打开着）。\[out#0\/mp4\] Error opening/);
    expect(ffmpegErrorDetail('av_interleaved_write_frame(): Operation not permitted\nConversion failed!', 1, false)).toMatch(/^没有权限写这个文件夹/);
  });

  test('编码器打不开：跳过后面一串套话，报真正的原因（最后 3 行有用的）', (): void => {
    const detail: string = ffmpegErrorDetail(ENCODER_FAILED, 234);

    expect(detail).toBe([
      '[libx264] width not divisible by 2 (63x63)',
      '[vost#0:0/libx264] [enc:libx264] Error while opening encoder - maybe incorrect parameters such as bit_rate, rate, width or height.'
    ].join('；'));
    expect(detail).not.toMatch(/Conversion failed|Task finished|0x7b/);
  });

  test('磁盘满了', (): void => {
    const log: string = [
      '[mp4 @ 0x1] Error writing trailer: No space left on device',
      '[out#0/mp4 @ 0x2] Error muxing a packet',
      '[out#0/mp4 @ 0x2] Task finished with error: No space left on device',
      '[out#0/mp4 @ 0x2] Terminating thread with error: No space left on device',
      'Conversion failed!'
    ].join('\r\n');

    expect(ffmpegErrorDetail(log, 1)).toBe('磁盘满了。[mp4] Error writing trailer: No space left on device；[out#0/mp4] Error muxing a packet');
  });

  test('重复的行只留一行；最多 3 行；每行、总长都有上限；Windows 上的地址没有 0x 也去掉', (): void => {
    const repeated: string = Array.from({ length: 30 }, (): string => '[h264 @ 000001b3c0a1e2c0] Invalid NAL unit size').join('\n');

    expect(ffmpegErrorDetail(`${ repeated }\nConversion failed!`, 1)).toBe('[h264] Invalid NAL unit size');

    const long: string = ['a', 'b', 'c', 'd'].map((letter: string): string => letter.repeat(500)).join('\n');
    const detail: string = ffmpegErrorDetail(long, 1);

    expect(detail.startsWith('b'.repeat(200))).toBe(true);
    expect(detail.length).toBeLessThanOrEqual(360);
  });

  test('全是套话时退回最后两行；什么都没打印时报退出码', (): void => {
    expect(ffmpegErrorDetail('Error opening output file -.\nConversion failed!\n', 1)).toBe('Error opening output file -.；Conversion failed!');
    expect(ffmpegErrorDetail('', 69)).toBe('退出码 69');
    expect(ffmpegErrorDetail('  \n\n', null)).toBe('退出码 null');
  });
});

(hasFfmpeg ? describe : describe.skip)('真的跑一次 ffmpeg', (): void => {
  test('输出到不存在的文件夹：报「ffmpeg 出错：文件或文件夹不存在…」，控制台记下最后几十行', async (): Promise<void> => {
    const logged: jest.SpyInstance = jest.spyOn(console, 'error').mockImplementation((): void => undefined);
    const target: string = path.join(os.tmpdir(), `48tools-no-such-dir-${ Date.now() }`, 'x.mp4');

    try {
      await expect(runFfmpeg(FFMPEG, [
        '-hide_banner', '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=64x64:r=5', '-frames:v', '2', target
      ])).rejects.toThrow(/^ffmpeg 出错：文件或文件夹不存在（移动硬盘没插？）。.*No such file or directory/);
      expect(logged).toHaveBeenCalledTimes(1);
      expect(String(logged.mock.calls[0][2])).toMatch(/No such file or directory/);
    } finally {
      logged.mockRestore();
    }
  });
});
