/**
 * 录播自动切片的「剪」：整理模型给的句子、离得近的连在一起、留下的句子拼成几段、时间换算。
 */
import { tidyLines, joinNearby, buildSegments, toOut, JOIN_GAP, OLD_GAP } from './highlightCut';
import type { CaptionLine, Segment } from './highlightTypes';

function line(start: number, end: number, keep: boolean = true, text: string = '一句话'): CaptionLine {
  return { start, end, text, keep, emphasis: [] };
}

describe('tidyLines', (): void => {
  test('按时间排好，空的、时间不对的去掉，相邻的不重叠', (): void => {
    const lines: Array<CaptionLine> = tidyLines([
      line(5, 9),
      line(1, 6),
      line(2, 3, true, '   '),
      line(NaN, 3),
      line(200, 210),
      { start: 10, end: 12, text: ' 有空格 ', keep: 'yes' as unknown as boolean, emphasis: ['重点', '', 3 as unknown as string] }
    ], 100);

    expect(lines.map((item: CaptionLine): Array<number> => [item.start, item.end])).toEqual([[1, 5], [5, 9], [10, 12]]);
    expect(lines[2]).toEqual({ start: 10, end: 12, text: '有空格', keep: false, emphasis: ['重点'] });
  });

  test('结束时间不超过片段长度', (): void => {
    expect(tidyLines([line(95, 120)], 100)[0].end).toBe(100);
  });
});

describe('joinNearby', (): void => {
  const keeps: (lines: Array<CaptionLine>) => string = (lines: Array<CaptionLine>): string => lines.map((item: CaptionLine): string => (item.keep ? '留' : '剪')).join('');

  test('留下的两句只隔十几秒：中间不要的话也留下，不在中间剪一刀', (): void => {
    const joined: Array<CaptionLine> = joinNearby([
      line(0, 4, false),       // 开头无关的话：不动
      line(4.1, 8),
      line(8.2, 12, false),    // 感谢礼物，4 秒
      line(12.2, 20, false),   // 又念了一条弹幕，8 秒
      line(20.5, 24),
      line(24.2, 27, false)    // 结尾无关的话：不动
    ]);

    expect(keeps(joined)).toBe('剪留留留留剪');
    expect(joined[2].text).toBe('一句话'); // 字幕照样显示，只是 keep 变了
    expect(buildSegments(joined, 40).segments.map((item: Segment): Array<number> => [item.from, item.to])).toEqual([[1, 4]]);
  });

  test('隔得远（超过 JOIN_GAP）：中间还是剪掉', (): void => {
    const lines: Array<CaptionLine> = [line(0, 5), line(5.2, 22, false), line(22.5, 26)]; // 隔了 17.5 秒

    expect(JOIN_GAP).toBe(15);
    expect(joinNearby(lines)).toBe(lines); // 没有要改的，原样返回
    expect(buildSegments(joinNearby(lines), 40).segments).toHaveLength(2);
    // 刚好在界线上的连起来
    expect(keeps(joinNearby([line(0, 5), line(5.2, 19, false), line(20, 23)]))).toBe('留留留');
  });

  test('一连几处都离得近：全部连成一段', (): void => {
    const joined: Array<CaptionLine> = joinNearby([line(0, 5), line(6, 9, false), line(10, 14), line(15, 21, false), line(22, 26), line(40, 44, false)]);

    expect(keeps(joined)).toBe('留留留留留剪');
  });
});

describe('buildSegments', (): void => {
  test('连着的句子是一段，开头结尾多留一点', (): void => {
    const { segments, total }: { segments: Array<Segment>; total: number } = buildSegments([line(10, 12), line(12.5, 15)], 100);

    expect(segments).toHaveLength(1);
    expect(segments[0].start).toBeCloseTo(9.7);
    expect(segments[0].end).toBeCloseTo(17.5); // 最后一句后面多留 2.5 秒
    expect(total).toBeCloseTo(7.8);
  });

  test('两句之间没有话、只是空了十几秒：不剪，是一段；空得比 JOIN_GAP 久才剪', (): void => {
    expect(buildSegments([line(0, 5), line(18, 22)], 60).segments).toHaveLength(1);
    expect(buildSegments([line(0, 5), line(22, 26)], 60).segments).toHaveLength(2);
  });

  test('以前的草稿（按 2 秒算）：中间空得久就剪掉；不要的句子不会被带进来', (): void => {
    const lines: Array<CaptionLine> = [
      line(0, 4, false),       // 开头无关的话
      line(4.1, 8),
      line(8.2, 10),
      line(10.1, 14, false),   // 感谢礼物
      line(14.2, 18),
      line(25, 28),            // 前面沉默了 7 秒
      line(28.2, 30, false)
    ];
    const { segments, total }: { segments: Array<Segment>; total: number } = buildSegments(lines, 40, OLD_GAP);

    expect(segments.map((item: Segment): Array<number> => [item.from, item.to])).toEqual([[1, 2], [4, 4], [5, 5]]);
    expect(segments[0].start).toBeCloseTo(4);      // 不早于前一句不要的话结束的地方
    expect(segments[0].end).toBeCloseTo(10.1);     // 不晚于后一句不要的话开始的地方
    expect(segments[2].end).toBeCloseTo(28.2);
    expect(segments[1].out).toBeCloseTo(segments[0].end - segments[0].start);
    expect(total).toBeCloseTo(segments.reduce((sum: number, item: Segment): number => sum + (item.end - item.start), 0));
  });

  test('一句都没留', (): void => {
    expect(buildSegments([line(0, 4, false)], 10)).toEqual({ segments: [], total: 0 });
  });
});

describe('toOut', (): void => {
  const segments: Array<Segment> = [
    { from: 0, to: 0, start: 10, end: 20, out: 0 },
    { from: 1, to: 1, start: 30, end: 35, out: 10 }
  ];

  test('片段里的时间换成成片里的时间', (): void => {
    expect(toOut(segments, 12)).toBe(2);
    expect(toOut(segments, 31)).toBe(11);
  });

  test('被剪掉的地方是 null', (): void => {
    expect(toOut(segments, 25)).toBeNull();
    expect(toOut(segments, 5)).toBeNull();
  });
});
