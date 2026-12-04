/**
 * 录像转 mp4 时压缩用的编码器（encoderCandidates）：libx264 都用不了时，Windows 用 h264_mf，Mac 用 h264_videotoolbox，最后退回无损封装。
 */
import { encoderCandidates } from './convertRecording';

const INFO: { width: number; height: number; fps: number } = { width: 540, height: 960, fps: 20 };

function names(list: Array<{ name: string }>): Array<string> {
  return list.map((encoder: { name: string }): string => encoder.name);
}

describe('压缩用的编码器', (): void => {
  test('不压缩：只有无损封装', (): void => {
    expect(names(encoderCandidates('ffmpeg', false, INFO, true))).toEqual(['无损封装']);
    expect(names(encoderCandidates('ffmpeg', false, INFO, false))).toEqual(['无损封装']);
  });

  test('Windows：libx264 → 系统 ffmpeg 的 libx264 → h264_mf → 无损封装', (): void => {
    const list: ReturnType<typeof encoderCandidates> = encoderCandidates('C:/tools/ffmpeg.exe', true, INFO, false);

    expect(names(list)).toEqual(['libx264', 'libx264（系统 ffmpeg）', 'h264_mf', '无损封装']);
    expect(list[2].args).toEqual(['-c:v', 'h264_mf', '-b:v', '881280', '-c:a', 'copy']);
  });

  test('Mac：h264_mf 换成 h264_videotoolbox，按同样的码率压', (): void => {
    const list: ReturnType<typeof encoderCandidates> = encoderCandidates('/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg', true, INFO, true);

    expect(names(list)).toEqual(['libx264', 'libx264（系统 ffmpeg）', 'h264_videotoolbox', '无损封装']);
    expect(list[2].ffmpeg).toBe('/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg');
    expect(list[2].args).toEqual([
      '-c:v', 'h264_videotoolbox', '-b:v', '881280', '-g', '250', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-c:a', 'copy'
    ]);
  });

  test('配置的就是 PATH 上的 ffmpeg 时不重复试', (): void => {
    expect(names(encoderCandidates('ffmpeg', true, INFO, true))).toEqual(['libx264', 'h264_videotoolbox', '无损封装']);
  });
});
