/**
 * 录播自动切片的「剪」：整理模型给的句子、离得近的连在一起、留下的句子拼成几段、时间换算。
 */
import { tidyLines, placeSung, joinNearby, buildSegments, cutToFit, toOut, JOIN_GAP, MID_GAP, OLD_GAP } from './highlightCut';
import type { CaptionLine, Segment } from './highlightTypes';

function line(start: number, end: number, keep: boolean = true, text: string = '一句话'): CaptionLine {
  return { start, end, text, keep, emphasis: [] };
}

/* 一段唱歌 */
function sung(start: number, end: number, keep: boolean = true): CaptionLine {
  return { start, end, text: '唱《北京欢迎你》', keep, emphasis: [], sung: true };
}

describe('唱歌的那几行', (): void => {
  const span: (item: CaptionLine) => Array<number> = (item: CaptionLine): Array<number> => [item.start, item.end];

  test('整理句子时记着哪几行是唱歌', (): void => {
    const lines: Array<CaptionLine> = tidyLines([sung(5, 25), line(0, 3), { ...line(26, 28), sung: 'yes' as unknown as boolean }], 100);

    expect(lines.map((item: CaptionLine): boolean | undefined => item.sung)).toEqual([undefined, true, undefined]);
  });

  test('留下的两句话隔了二十秒，中间是一段要留的唱歌：连成一截，不再当成空白剪掉', (): void => {
    // 2026-12-02 一位成员：「它应该，嗯我想一想」说完用腾格尔的唱法唱了 20 秒，才说「谢谢，有没有人欢迎我的」
    const spoken: Array<CaptionLine> = [line(44.3, 46.1), line(66.4, 68.7)];

    expect(buildSegments(joinNearby(spoken), 120).segments).toHaveLength(2); // 以前：中间的唱歌被剪掉

    const lines: Array<CaptionLine> = placeSung([spoken[0], sung(48, 63.5), spoken[1]], spoken, 120);
    const { segments, total }: { segments: Array<Segment>; total: number } = buildSegments(joinNearby(lines), 120);

    expect(segments).toHaveLength(1);
    expect(total).toBeCloseTo(68.7 + 2.5 - 44);
  });

  test('模型给唱歌标的时间伸到了前后那句话里：截掉伸出去的部分', (): void => {
    // 说的话对过时间以后是 10~12、30~33；模型说唱歌是 11~31
    const lines: Array<CaptionLine> = placeSung([line(9, 11), sung(11, 31), line(31, 34)], [line(10, 12), line(30, 33)], 60);

    expect(lines.map(span)).toEqual([[10, 12], [12, 30], [30, 33]]);
    expect(lines[1].sung).toBe(true);
  });

  test('模型标的时间整体偏了，唱歌整段落在后面那句话之后：当它占满前后两句之间', (): void => {
    // 说的话对过以后比模型标的早了十几秒（35~37、66~68）；模型说唱歌在 70~80
    const lines: Array<CaptionLine> = placeSung([line(50, 52), sung(70, 80), line(81, 83)], [line(35, 37), line(66, 68)], 120);

    expect(lines.map(span)).toEqual([[35, 37], [37, 66], [66, 68]]);
  });

  test('开头、结尾的唱歌只有一边有话可靠：不越过那句话，另一边照模型标的；前后两句话挨着时不要这一行', (): void => {
    expect(placeSung([sung(0.5, 14), line(13, 15)], [line(13.6, 14.5)], 60).map(span)).toEqual([[0.5, 13.6], [13.6, 14.5]]);
    expect(placeSung([line(13, 15), sung(14, 40)], [line(13.6, 14.5)], 60).map(span)).toEqual([[13.6, 14.5], [14.5, 40]]);
    expect(placeSung([line(1, 3), sung(3, 3.4), line(3.5, 5)], [line(1, 3.2), line(3.5, 5)], 60).map(span)).toEqual([[1, 3.2], [3.5, 5]]);
  });

  test('没有唱歌的：原样', (): void => {
    const spoken: Array<CaptionLine> = [line(1, 2), line(3, 4)];

    expect(placeSung([line(1.1, 2.1), line(3.1, 4.1)], spoken, 60)).toEqual(spoken);
  });

  test('不要的唱歌和不要的话一样：隔得远就剪掉', (): void => {
    const lines: Array<CaptionLine> = [line(0, 5), sung(6, 40, false), line(41, 45)];

    expect(buildSegments(joinNearby(lines), 60).segments).toHaveLength(2);
  });
});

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

describe('连起来太长时换小一点的间隔（15 → 5 → 2 秒）', (): void => {
  // 一句 10 秒的话，隔 4 秒一句不要的（3 秒），再隔 4 秒又一句要的……；再远一点（隔 12 秒）还有一句
  //   留 0~10 ｜ 剪 14~17 ｜ 留 21~31 ｜ 留 43~53（和上一句隔 12 秒）
  const lines: Array<CaptionLine> = [line(0, 10), line(14, 17, false), line(21, 31), line(43, 53)];
  const longerThan: (limit: number) => (total: number) => boolean = (limit: number): ((total: number) => boolean) => (total: number): boolean => total > limit;
  const spans: (segments: Array<Segment>) => Array<Array<number>> = (segments: Array<Segment>): Array<Array<number>> => (
    segments.map((item: Segment): Array<number> => [item.from, item.to]));
  const keeps: (items: Array<CaptionLine>) => string = (items: Array<CaptionLine>): string => items.map((item: CaptionLine): string => (item.keep ? '留' : '剪')).join('');

  test('不太长：按 15 秒连，是一整段', (): void => {
    const fit: ReturnType<typeof cutToFit> = cutToFit(lines, 60, longerThan(300));

    expect(fit.gap).toBe(JOIN_GAP);
    expect(spans(fit.segments)).toEqual([[0, 3]]);
    expect(keeps(fit.lines)).toBe('留留留留'); // 中间不要的那句也留下了
    expect(fit.total).toBeGreaterThan(50);
  });

  test('15 秒连起来太长、5 秒不超：用 5 秒（隔 12 秒的地方剪开，不要的那句不留）', (): void => {
    const fit: ReturnType<typeof cutToFit> = cutToFit(lines, 60, longerThan(45));

    expect(MID_GAP).toBe(5);
    expect(fit.gap).toBe(MID_GAP);
    // 5 秒那一档：两句要的之间隔 11 秒（10 → 21），超过 5 秒，不连；不要的那句照旧不留
    expect(keeps(fit.lines)).toBe('留剪留留');
    expect(spans(fit.segments)).toEqual([[0, 0], [2, 2], [3, 3]]);
    expect(fit.total).toBeLessThanOrEqual(45);
  });

  test('5 秒那一档会把隔得近的连上，2 秒那一档不连', (): void => {
    // 留 0~10 ｜ 剪 11~13 ｜ 留 14~24（和上一句隔 4 秒）｜ 剪 30~34 ｜ 留 36~176（和上一句隔 12 秒）
    const near: Array<CaptionLine> = [line(0, 10), line(11, 13, false), line(14, 24), line(30, 34, false), line(36, 176)];
    const whole: ReturnType<typeof cutToFit> = cutToFit(near, 200, longerThan(300));

    expect(whole.gap).toBe(JOIN_GAP);
    expect(spans(whole.segments)).toEqual([[0, 4]]); // 15 秒：全连上，176 秒多

    // 15 秒的太长了：退到 5 秒。隔 4 秒的连上（中间不要的那句也留下），隔 12 秒的地方剪开
    const byFive: ReturnType<typeof cutToFit> = cutToFit(near, 200, longerThan(170));

    expect(byFive.gap).toBe(MID_GAP);
    expect(keeps(byFive.lines)).toBe('留留留剪留');
    expect(spans(byFive.segments)).toEqual([[0, 2], [4, 4]]);
    expect(byFive.total).toBeLessThan(whole.total);

    // 5 秒的也太长：退到 2 秒，不要的句子一律剪掉
    const byTwo: ReturnType<typeof cutToFit> = cutToFit(near, 200, longerThan(byFive.total - 0.5));

    expect(byTwo.gap).toBe(OLD_GAP);
    expect(keeps(byTwo.lines)).toBe('留剪留剪留');
    expect(spans(byTwo.segments)).toEqual([[0, 0], [2, 2], [4, 4]]);
    expect(byTwo.total).toBeLessThan(byFive.total - 0.5);
  });

  test('三档都太长：还是用 15 秒的那个（太长的事交给后面处理）', (): void => {
    const fit: ReturnType<typeof cutToFit> = cutToFit(lines, 60, longerThan(5));

    expect(fit.gap).toBe(JOIN_GAP);
    expect(spans(fit.segments)).toEqual([[0, 3]]);
  });
});
