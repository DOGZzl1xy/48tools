/**
 * 公演录像和弹幕的对时记录（./highlightStageSync）：录的时候记「这一刻写到了第几秒」，对弹幕时按它算。
 * 数字照着实际的来：ffmpeg 的输出是 2026-11-30 录一个 B 站直播间时抄的（连上 2.7 秒后第一次报，已经写到 4.3 秒，是 B 站先发来的缓存）；
 * 画面来晚的例子是 2026-11-29 SII 那场（开始录以后约 20 秒画面才来）。
 */
import { progressSeconds, addSync, syncPosition, usableSync, SYNC_EVERY_MS, type SyncSample } from './highlightStageSync';
import { mapDanmuToParts } from './highlightStage';
import type { DanmuLine } from './highlightTypes';

describe('读 ffmpeg 报的进度', (): void => {
  test('一块输出里取最新的 out_time；没有就是 undefined', (): void => {
    const block: string = 'bitrate=3050.1kbits/s\ntotal_size=1643820\nout_time_us=4311000\nout_time_ms=4311000\nout_time=00:00:04.311000\n'
      + 'dup_frames=0\nspeed=1.57x\nprogress=continue\n';

    expect(progressSeconds(block)).toBeCloseTo(4.311, 3);
    expect(progressSeconds(`${ block }out_time_us=4590000\nprogress=continue\n`)).toBeCloseTo(4.59, 3);
    expect(progressSeconds('out_time_us=N/A\nprogress=continue\n')).toBeUndefined();
    expect(progressSeconds('')).toBeUndefined();
  });
});

describe('记哪些点', (): void => {
  test('第一个一定记；一秒走一秒时一分钟记一个；卡住了、突然来了一截马上记；往回走的不记', (): void => {
    const samples: Array<SyncSample> = [];
    const start: number = 1_795_929_319_125;

    expect(addSync(samples, start + 2_740, 4.311)).toBe(true);   // 刚连上：先来了 4.3 秒缓存
    expect(addSync(samples, start + 3_260, 4.59)).toBe(false);   // 半秒后：和时钟差不到 1 秒，不记
    expect(addSync(samples, start + 13_070, 14.59)).toBe(false);
    expect(addSync(samples, start + 2_740 + SYNC_EVERY_MS, 64.4)).toBe(true); // 过了一分钟
    expect(addSync(samples, start + 70_000, 71.66)).toBe(false);
    expect(addSync(samples, start + 82_000, 71.9)).toBe(true);   // 卡了 12 秒没有数据：马上记
    expect(addSync(samples, start + 82_500, 80.5)).toBe(true);   // 一下子补来 8 秒：也记
    expect(addSync(samples, start + 82_400, 81)).toBe(false);    // 时间往回走
    expect(addSync(samples, start + 90_000, 70)).toBe(false);    // 进度往回走
    expect(addSync(samples, NaN, 1)).toBe(false);
    expect(samples).toEqual([
      [start + 2_740, 4.31], [start + 62_740, 64.4], [start + 82_000, 71.9], [start + 82_500, 80.5]
    ]);
  });
});

describe('某一刻写到了第几秒', (): void => {
  const samples: Array<SyncSample> = [[10_000, 4], [70_000, 64], [82_000, 66], [142_000, 126]];

  test('两个点之间按比例；两头按一秒走一秒往外推', (): void => {
    expect(syncPosition(samples, 10_000)).toBe(4);
    expect(syncPosition(samples, 40_000)).toBe(34);
    expect(syncPosition(samples, 76_000)).toBe(65);     // 卡住的那一段：12 秒只走了 2 秒
    expect(syncPosition(samples, 112_000)).toBe(96);
    expect(syncPosition(samples, 150_000)).toBe(134);   // 最后一个点之后
    expect(syncPosition(samples, 8_000)).toBe(2);       // 第一个点之前（缓存里的）
    expect(syncPosition(samples, 1_000)).toBe(-5);      // 还没开始录
    expect(syncPosition([[10_000, 4]], 16_000)).toBe(10); // 只有一个点
  });

  test('读出来的记录能不能用', (): void => {
    expect(usableSync(samples)).toBe(true);
    expect(usableSync([])).toBe(false);
    expect(usableSync(undefined)).toBe(false);
    expect(usableSync([[1, 'x']])).toBe(false);
    expect(usableSync([[1, 2, 3]])).toBe(false);
  });
});

describe('弹幕按对时记录对到录像上', (): void => {
  const startedAt: number = 1_000_000;
  const danmu: Array<DanmuLine> = [
    { time: 15, nickname: '', message: '画面还没来' },
    { time: 60, nickname: '', message: '第一段' },
    { time: 200, nickname: '', message: '空档里' },
    { time: 250, nickname: '', message: '第二段' }
  ];

  test('画面比开始录晚 20 秒才来（2026-11-29 SII 那场）：按记录算，弹幕不再整场晚 20 秒', (): void => {
    // 第一段：开始录以后 20 秒画面才来，录了 150 秒；第二段没有记录，按开始录的时间算
    const parts: Array<{ start: number; duration: number; sync?: Array<SyncSample> }> = [
      { start: startedAt, duration: 150, sync: [[startedAt + 20_000, 0], [startedAt + 80_000, 60]] },
      { start: startedAt + 240_000, duration: 50 }
    ];

    expect(mapDanmuToParts(danmu, startedAt, parts)).toEqual([
      { time: 40, nickname: '', message: '第一段' },   // 没有记录的话是 60
      { time: 160, nickname: '', message: '第二段' }   // 150 + 10
    ]);
  });

  test('记录坏了（不是数字）：当作没有，按开始录的时间算', (): void => {
    const parts: Array<{ start: number; duration: number; sync?: Array<SyncSample> }> = [
      { start: startedAt, duration: 150, sync: [['x', 0]] as unknown as Array<SyncSample> }
    ];

    expect(mapDanmuToParts(danmu, startedAt, parts).map((item: DanmuLine): number => item.time)).toEqual([15, 60]);
  });
});
