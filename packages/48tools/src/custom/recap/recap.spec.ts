import { alignLines, cleanSegments, parseClock, liveScriptText } from './recapAlign';
import { recapTitle, recapText, pickedInOrder, dayWindow, outputNames, shortTeam, withoutName } from './recapFiles';
import type { RecapCandidate } from './recapTypes';

function cand(id: string, block: RecapCandidate['block'], extra: Partial<RecapCandidate> = {}): RecapCandidate {
  return { id, block, member: '小明', team: 'HII', title: id, summary: '', score: 7, why: '', picked: true, order: 1, ...extra };
}

describe('速报：对时间', (): void => {
  test('听写稿按识别稿的字级时间对齐，中文数字和阿拉伯数字算一样', (): void => {
    const tokens: Array<{ text: string; time: number }> = Array.from('大家好今天我们按1的在前面').map((text: string, k: number): { text: string; time: number } => ({ text, time: 30 + (k * 0.2) }));
    const out: ReturnType<typeof alignLines> = alignLines([
      { start: 0, end: 1, text: '大家好！' },
      { start: 5, end: 7, text: '今天我们按一的在前面。' }
    ], tokens);

    expect(out[0].ok).toBe(true);
    expect(out[0].start).toBeCloseTo(29.9, 1);
    expect(out[1].ok).toBe(true);
    expect(out[1].start).toBeCloseTo(30.5, 1);
    expect(out[1].end).toBeGreaterThan(out[1].start);
  });

  test('对不上的句子用最近一句的偏移', (): void => {
    const tokens: Array<{ text: string; time: number }> = Array.from('今天天气真好').map((text: string, k: number): { text: string; time: number } => ({ text, time: 100 + (k * 0.2) }));
    const out: ReturnType<typeof alignLines> = alignLines([
      { start: 10, end: 12, text: '今天天气真好' },
      { start: 13, end: 14, text: '嗯嗯嗯' }
    ], tokens);

    expect(out[1].ok).toBe(false);
    expect(out[1].start).toBeCloseTo(13 + (out[0].start - 10), 1);
  });

  test('剪的几段：去掉太短的，合并重叠的，夹在范围里', (): void => {
    expect(cleanSegments([[5, 9], [8, 12], [20, 20.5], [-3, 2]], 0, 100)).toEqual([[0, 2], [5, 12]]);
    expect(cleanSegments([[90, 120]], 0, 100)).toEqual([[90, 100]]);
  });

  test('分:秒', (): void => {
    expect(parseClock('12:20')).toBe(740);
    expect(parseClock('1:02:03')).toBe(3723);
    expect(parseClock('x')).toBeNaN();
  });

  test('直播文字稿：20 秒一行，弹幕反应，去掉礼物', (): void => {
    const text: string = liveScriptText([{ text: '你好', time: 1 }, { text: '再见', time: 25 }], [
      { time: 3, nickname: 'a', message: '哈哈哈哈' },
      { time: 4, nickname: 'b', message: '送给 小明 10个荧光棒' }
    ], 40);

    expect(text.split('\n')).toEqual(['[00:00] 你好 〔弹幕1条，反应1：哈哈哈哈〕', '[00:20] 再见']);
  });
});

describe('速报：文件和说明', (): void => {
  test('标题按这一期实际有的块', (): void => {
    expect(recapTitle({ team: 'HII', date: '2026.12.02', candidates: [cand('S1', 'stage'), cand('L1', 'live'), cand('R1', 'room')] }))
      .toBe('【公演日速报】 Team HII | 公演集锦 直播切片 口袋故事 | 2026.12.02');
    expect(recapTitle({ team: 'SII', date: '2026.12.03', candidates: [cand('S1', 'stage'), cand('N1', 'news'), cand('L1', 'live', { picked: false })] }))
      .toBe('【公演日速报】 Team SII | 公演集锦 口袋故事 | 2026.12.03');
  });

  test('顺序：公演、直播、房间、风波，收尾的放最后', (): void => {
    const list: Array<RecapCandidate> = pickedInOrder({
      candidates: [
        cand('R1', 'room', { order: 5 }), cand('L2', 'live', { order: 9, ending: true }), cand('S1', 'stage', { order: 2 }),
        cand('L1', 'live', { order: 3 }), cand('N1', 'news', { order: 1 }), cand('X', 'room', { picked: false })
      ]
    });

    expect(list.map((c: RecapCandidate): string => c.id)).toEqual(['S1', 'L1', 'R1', 'N1', 'L2']);
  });

  test('说明：标题 + 时间轴', (): void => {
    const s: RecapCandidate = cand('S1', 'stage', { title: '你是怎么从佳恩换成温姐的' });
    const l: RecapCandidate = cand('L1', 'live', { member: '陈嘉仪', title: '罚队友下楼搭讪' });
    const text: string = recapText({ team: 'HII', date: '2026.12.02', candidates: [s, l] }, [
      { at: 0, label: '片头（封面）' }, { at: 3.1, item: s }, { at: 106, item: l }, { at: 427, label: '片尾' }
    ]);

    expect(text).toBe([
      '标题：', '【公演日速报】 Team HII | 公演集锦 直播切片 | 2026.12.02', '', '时间轴：',
      '  0:00  片头（封面）', '  0:03  公演 你是怎么从佳恩换成温姐的', '  1:46  直播 陈嘉仪：罚队友下楼搭讪', '  7:07  片尾', ''
    ].join('\n'));
  });

  test('窗口是公演日 8:00 到次日 8:00（北京）', (): void => {
    const { from, to }: { from: number; to: number } = dayWindow('2026-12-02');

    expect(new Date(from).toISOString()).toBe('2026-12-02T00:00:00.000Z');
    expect(to - from).toBe(86_400_000);
  });

  test('文件名和队名', (): void => {
    expect(outputNames({ team: 'HII', date: '2026.12.02' }).video).toBe('HII 公演日速报 12.02.mp4');
    expect(shortTeam('TEAM NIII')).toBe('NIII');
  });
});

describe('速报：标题', (): void => {
  test('去掉开头的名字', (): void => {
    expect(withoutName('郑柯炜：杨幂在QQ上找我', '郑柯炜')).toBe('杨幂在QQ上找我');
    expect(withoutName('曾雪婷: 剧场满座了', '马欣宇、曾雪婷')).toBe('剧场满座了');
    expect(withoutName('郑柯炜的一天', '郑柯炜')).toBe('郑柯炜的一天');
  });
});
