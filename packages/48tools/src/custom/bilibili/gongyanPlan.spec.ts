/**
 * 哪些公演要切（必须切的队、特殊公演、单独改过的），以及用口袋48 的录播补切时怎么把 B 站抓的弹幕对上。
 */
import { isRegularShow, isSpecialShow, showTeam } from './gongyanSchedule';
import { wantOf, type StageRule, type StageWant } from './gongyanPlan';
import { skewFrom, median, measureWith } from './clockSkew';
import { BILI_DELAY_MS, replayParts, partsOnLocalClock, replayManifestParts } from './replayTimeline';
import { mapDanmuToParts } from '../highlight/highlightStage';

const rule: StageRule = { teams: ['SII', 'NII', 'X'], special: true };

function show(liveId: string, title: string, subTitle: string, teamList: Array<{ teamName: string; groupId: number }> = []): {
  liveId: string; title: string; subTitle: string; teamList: Array<{ teamName: string; groupId: number }>;
} {
  return { liveId, title, subTitle, teamList };
}

describe('公演是不是平常的场次', (): void => {
  test('平常的：《公演名》（版本号）公演，副标题是「Team X 剧场公演」或者「新生公演」', (): void => {
    expect(isRegularShow({ title: '《Fire X》2.0公演', subTitle: 'Team X 剧场公演' })).toBe(true);
    expect(isRegularShow({ title: '《48Hz》公演', subTitle: 'TEAM SII 剧场公演' })).toBe(true);
    expect(isRegularShow({ title: '《Another Season》公演', subTitle: 'Team HII 剧场公演' })).toBe(true);
    expect(isRegularShow({ title: '《专属派对》公演', subTitle: '新生公演' })).toBe(true);
  });

  test('特殊的：首演、季度 MVP、生日、毕业、周年庆、主题公演、巡演、答谢公演，还有副标题不是平常样子的', (): void => {
    const special: Array<[string, string]> = [
      ['《Another Season》首演', 'TEAM HII 剧场公演'],
      ['《Fire X》2.0 某某季度MVP公演', 'Team X 剧场公演'],
      ['《肆时墟》 某某 生日公演', 'TEAM NII 剧场公演'],
      ['某某 《反方向的钟》毕业公演', 'TEAM SII 剧场公演'],
      ['TEAM NII《新芽之契》十三周年庆特别公演', 'TEAM NII 剧场公演'],
      ['《月夜南瓜争夺战》 万圣节主题公演', '万圣节主题公演'],
      ['《拾忆：TEAM G》上海巡演', 'TEAM G 上海巡演公演'],
      ['2026年度潜力新人TOP16答谢公演 《Starmaker:偶像之路》上海站', '2026年度潜力新人TOP16答谢公演'],
      ['24&25期《专属派对》首秀场', '新生公演'],
      ['《心的旅程》新生公演千秋乐', '新生公演'],
      ['《肆时墟》公演', '根据“2026 SNH48 GROUP年度青春盛典”顺位全新编排']
    ];

    for (const [title, subTitle] of special) expect(`${ title }: ${ isSpecialShow({ title, subTitle }) }`).toBe(`${ title }: true`);
  });

  test('认队伍：名字里认不出来时看口袋48 给的演出队伍，只有一个而且是 SNH48 的才算', (): void => {
    expect(showTeam(show('1', '《肆时墟》公演', '根据…顺位全新编排', [{ teamName: 'TEAM NII', groupId: 10 }]))).toBe('NII');
    expect(showTeam(show('2', '《拾忆：TEAM G》上海巡演', 'TEAM G 上海巡演公演', [{ teamName: 'TEAM G', groupId: 12 }]))).toBeUndefined();
    expect(showTeam(show('3', '联合公演', '联合公演', [{ teamName: 'TEAM X', groupId: 10 }, { teamName: 'TEAM SII', groupId: 10 }]))).toBeUndefined();
    expect(showTeam(show('4', '《专属派对》公演', '新生公演'))).toBeUndefined();
    expect(showTeam(show('5', '《Fire X》2.0公演', 'Team X 剧场公演'))).toBe('X');
  });
});

describe('这一场切不切', (): void => {
  const want: (item: ReturnType<typeof show>, picks?: Record<string, boolean>, r?: StageRule) => string
    = (item: ReturnType<typeof show>, picks: Record<string, boolean> = {}, r: StageRule = rule): string => {
      const result: StageWant = wantOf(item, r, picks);

      return `${ result.cut ? '切' : '不切' }:${ result.reason }`;
    };

  test('必须切的队每一场都切；别的队的场次（包括它的首演、生日）不切；不属于哪个队的特殊公演切', (): void => {
    expect(want(show('1', '《Fire X》2.0公演', 'Team X 剧场公演'))).toBe('切:team');
    expect(want(show('2', '《Fire X》2.0 某某季度MVP公演', 'Team X 剧场公演'))).toBe('切:team');
    expect(want(show('3', '《Another Season》公演', 'Team HII 剧场公演'))).toBe('不切:none');
    expect(want(show('4', '《Another Season》首演', 'TEAM HII 剧场公演'))).toBe('不切:none'); // 带队名的照队伍算，不算特殊公演
    expect(want(show('8', '《拾忆：TEAM G》上海巡演', 'TEAM G 上海巡演公演', [{ teamName: 'TEAM G', groupId: 12 }]))).toBe('切:special');
    expect(want(show('9', '24&25期《专属派对》首秀场', '新生公演'))).toBe('切:special');
    expect(want(show('5', '《专属派对》公演', '新生公演'))).toBe('不切:none');
    expect(want(show('6', '《月夜南瓜争夺战》 万圣节主题公演', '万圣节主题公演'))).toBe('切:special');
    // 副标题没写队名、口袋48 给的演出队伍里有：照队伍算
    expect(want(show('7', '《肆时墟》公演', '根据…顺位全新编排', [{ teamName: 'TEAM NII', groupId: 10 }]))).toBe('切:team');
  });

  test('关掉「特殊公演也切」以后，不属于哪个队的特殊公演也不切', (): void => {
    expect(want(show('6', '《月夜南瓜争夺战》 万圣节主题公演', '万圣节主题公演'), {}, { teams: ['X'], special: false })).toBe('不切:none');
  });

  test('单独改过的比规矩优先；改得和规矩一样的不算单独改', (): void => {
    expect(want(show('3', '《Another Season》公演', 'Team HII 剧场公演'), { 3: true })).toBe('切:picked');
    expect(want(show('1', '《Fire X》2.0公演', 'Team X 剧场公演'), { 1: false })).toBe('不切:unpicked');
    expect(want(show('1', '《Fire X》2.0公演', 'Team X 剧场公演'), { 1: true })).toBe('切:team');
  });
});

describe('这台电脑的时钟差多少', (): void => {
  test('回应里的 Date 只精确到秒，按那一秒的中间算；本机时间取发出和收到的中间', (): void => {
    const server: number = Date.parse('Sat, 28 Nov 2026 23:52:26 GMT');

    // 本机慢了 60 秒：发出、收到时本机的钟是服务器时间减 60 秒
    expect(skewFrom('Sat, 28 Nov 2026 23:52:26 GMT', server - 60_100, server - 59_900)).toBe(60_500);
    expect(skewFrom(undefined, 0, 0)).toBeUndefined();
    expect(skewFrom('不是时间', 0, 0)).toBeUndefined();
  });

  test('量几次取中间的那个；问不到的那次不算，一次都问不到就是量不出来', async (): Promise<void> => {
    expect(median([60_500, 59_800, 61_900])).toBe(60_500);
    expect(median([])).toBeUndefined();

    let calls: number = 0;
    const skew: number | undefined = await measureWith((): Promise<{ date: string | undefined; sentAt: number; receivedAt: number }> => {
      calls += 1;

      if (calls === 2) return Promise.reject(new Error('断网了'));

      return Promise.resolve({
        date: 'Sat, 28 Nov 2026 23:52:26 GMT', sentAt: Date.parse('Sat, 28 Nov 2026 23:51:26 GMT'), receivedAt: Date.parse('Sat, 28 Nov 2026 23:51:26 GMT')
      });
    });

    expect(skew).toBe(60_500);
    expect(await measureWith((): Promise<never> => Promise.reject(new Error('断网了')))).toBeUndefined();
  });
});

describe('口袋48 公演录播的时间轴', (): void => {
  const playlist: string = [
    '#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:10', '#EXT-X-MEDIA-SEQUENCE:149',
    '#EXTINF:6.006,', '/fragments/z1.asia-snh48-2.9999/1795861798416-1795861804422.ts',
    '#EXTINF:6.006,', '/fragments/z1.asia-snh48-2.9999/1795861804413-1795861810419.ts',
    // 断了 40 秒
    '#EXTINF:4.000,', '/fragments/z1.asia-snh48-2.9999/1795861850419-1795861854419.ts?sign=1',
    '#EXT-X-ENDLIST'
  ].join('\n');

  test('分片的文件名就是时间：连着的并成一段，断过的另起一段', (): void => {
    expect(replayParts(playlist)).toEqual([
      { start: 1795861798416, duration: 12.012 },
      { start: 1795861850419, duration: 4 }
    ]);
  });

  test('文件名不是这个样子：返回 undefined（不猜）', (): void => {
    expect(replayParts('#EXTM3U\n#EXTINF:6.0,\nhttps://cdn.example.com/a/000123.ts\n')).toBeUndefined();
    expect(replayParts('#EXTM3U\n')).toBeUndefined();
  });

  test('换成这台电脑的时钟：减掉电脑慢的那一截，加上 B 站观众晚看到的那一截', (): void => {
    expect(partsOnLocalClock([{ start: 1_000_000, duration: 10 }], 60_000)).toEqual([{ start: 1_000_000 - 60_000 + BILI_DELAY_MS, duration: 10 }]);
  });

  test('弹幕对到录播上：电脑慢 60 秒时，按电脑的钟记的弹幕落在对的地方', (): void => {
    const skew: number = 60_000;
    const startedAt: number = 1795861798416 - skew - 900_000; // 弹幕从录播开始前 15 分钟抓起（电脑的钟）
    const parts: Array<{ file: string; start: number; end?: number; duration?: number }>
      = replayManifestParts('a.mp4', 16.012, 0, replayParts(playlist), skew, true);
    // 录播第 3 秒的内容：真实时间是分片时间 + 3 秒，B 站观众再晚一截（BILI_DELAY_MS）看到，电脑的钟上再早 60 秒
    const seenAt: number = 1795861798416 + 3_000 + BILI_DELAY_MS - skew;
    const mapped: Array<{ time: number; text: string }> = mapDanmuToParts(
      [{ time: (seenAt - startedAt) / 1_000, text: '好看' }, { time: 10, text: '还没开始' }] as never, startedAt,
      parts.map((part: { start: number; duration?: number }): { start: number; duration: number } => ({ start: part.start, duration: part.duration! }))
    ) as never;

    expect(parts.map((part: { file: string }): string => part.file)).toEqual(['a.mp4', 'a.mp4']);
    expect(mapped).toHaveLength(1);
    expect(mapped[0].text).toBe('好看');
    expect(mapped[0].time).toBeCloseTo(3, 3);
  });

  test('没有弹幕：一整段，从公演的开始时间算；有弹幕但对不上：从 0 算（弹幕都落在外面，不显示）', (): void => {
    expect(replayManifestParts('a.mp4', 100, 5_000, undefined, undefined)).toEqual([{ file: 'a.mp4', start: 5_000, end: 105_000, duration: 100 }]);
    expect(replayManifestParts('a.mp4', 100, 5_000, replayParts(playlist), undefined, true)).toEqual([{ file: 'a.mp4', start: 0, end: 100_000, duration: 100 }]);
  });
});
