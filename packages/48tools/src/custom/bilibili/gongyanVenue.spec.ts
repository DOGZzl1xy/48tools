/**
 * 公演排期跨剧场：SNH48 的全要、别的剧场只要巡演，合并、去重、排序；在哪个直播间录；杭州剧场没有直播；巡演切不切。
 * 数据照 2026-12-03 口袋48 公演列表的样子编的（人名都是编的）。
 */
import {
  STAGE_VENUES, hasNoLive, isTourShow, mergeStageLists, recentStageShows, stageRoomOf, venueOf, type ShowInfo
} from './gongyanSchedule';
import { wantOf, type StageRule } from './gongyanPlan';

const rule: StageRule = { teams: ['SII', 'NII', 'X'], special: true };

function show(liveId: string, stime: number, title: string, subTitle: string, teamList: ShowInfo['teamList'] = []): ShowInfo {
  return { liveId, title, subTitle, status: 1, stime: String(stime), teamList };
}

const snh: Array<ShowInfo> = [
  show('s2', 300, '《48Hz》公演', 'Team SII 剧场公演', [{ teamName: 'TEAM SII', groupId: 10 }]),
  show('s1', 100, '《专属派对》公演', '新生公演'),
  show('s3', 500, '《拾忆：TEAM NIII》上海巡演', 'TEAM NIII 上海巡演', [{ teamName: 'TEAM NIII', groupId: 12 }])
];
const bej: Array<ShowInfo> = [
  show('b1', 200, 'SNH48GROUP《Starmaker:偶像之路》新人TOP16巡演·北京站', 'SNH48GROUP新人TOP16联合巡演'),
  show('b2', 250, '《不眠之夜》B队剧场公演', 'BEJ48 Team B剧场公演', [{ teamName: 'TEAM B', groupId: 11 }]),
  show('b3', 600, 'TEAM X焕新公演《Fire X》2.0巡演·北京站', 'SNH48 Team X北京巡演', [{ teamName: 'TEAM X', groupId: 10 }]),
  show('b4', 50, '某某生日会', '参加成员：某某')
];
const gnz: Array<ShowInfo> = [
  show('g1', 150, 'GNZ48剧场公演', 'TEAM Z《某某》第三十一场', [{ teamName: 'TEAM Z', groupId: 12 }]),
  show('g2', 400, 'GNZ48剧场公演', 'SNH48 TEAM HII《赫兹共振》巡演·广州站')
];
const ckg: Array<ShowInfo> = [show('k1', 350, 'CKG48剧场公演', 'CKG48 TEAM K《我的太阳》·千秋乐', [{ teamName: 'TEAM K', groupId: 14 }])];

function merged(): Array<ShowInfo> {
  return mergeStageLists([
    { groupId: 10, list: snh }, { groupId: 11, list: bej }, { groupId: 12, list: gnz }, { groupId: 14, list: ckg }, { groupId: 21, list: [] }
  ]);
}

describe('巡演', (): void => {
  test('标题或副标题带「巡演」的才算', (): void => {
    expect(isTourShow(bej[0])).toBe(true);                // 标题里
    expect(isTourShow(gnz[1])).toBe(true);                // 标题只写「GNZ48剧场公演」，副标题里
    expect(isTourShow(show('x', 0, 'CKG48剧场公演', 'CGT48 TEAM CII《某某》·重庆巡演'))).toBe(true);
    expect(isTourShow(bej[1])).toBe(false);
    expect(isTourShow(ckg[0])).toBe(false);               // 千秋乐也不算
    expect(isTourShow(bej[3])).toBe(false);
  });
});

describe('合并各剧场的列表', (): void => {
  test('SNH48 的全要（包括别的团来上海的巡演），别的剧场只要巡演，按开演时间排', (): void => {
    expect(merged().map((item: ShowInfo): string => item.liveId)).toEqual(['s1', 'b1', 's2', 'g2', 's3', 'b3']);
  });

  test('记下从哪个剧场的列表来的', (): void => {
    const venues: Record<string, number | undefined> = Object.fromEntries(merged().map((item: ShowInfo): [string, number | undefined] => [item.liveId, item.venueGroup]));

    expect(venues).toEqual({ s1: 10, b1: 11, s2: 10, g2: 12, s3: 10, b3: 11 });
  });

  test('同一场在两个列表里都有：只留一次，先来的算', (): void => {
    const list: Array<ShowInfo> = mergeStageLists([
      { groupId: 10, list: [show('t', 100, '《某某》上海巡演', '上海巡演')] },
      { groupId: 11, list: [show('t', 100, '《某某》上海巡演', '上海巡演'), bej[0]] }
    ]);

    expect(list.map((item: ShowInfo): string => `${ item.liveId }@${ item.venueGroup }`)).toEqual(['t@10', 'b1@11']);
  });

  test('不改原来的数据；某个团的列表缺了也能合', (): void => {
    mergeStageLists([{ groupId: 11, list: bej }, { groupId: 12, list: undefined as unknown as Array<ShowInfo> }]);

    expect(bej[0].venueGroup).toBeUndefined();
  });

  test('演完的：别的团太旧的巡演不要（早于 SNH48 最早那场的）', (): void => {
    const past: Array<ShowInfo> = mergeStageLists([
      { groupId: 10, list: [show('s', 1000, '《48Hz》公演', 'Team SII 剧场公演'), show('s0', 800, '《48Hz》公演', 'Team SII 剧场公演')] },
      { groupId: 21, list: [show('old', 10, 'CGT48剧场公演', 'SNH48 TEAM X《某某》·成都巡演'), show('new', 900, 'CGT48剧场公演', 'SNH48 TEAM SII《某某》巡演·成都站')] }
    ]);

    expect(recentStageShows(past).map((item: ShowInfo): string => item.liveId)).toEqual(['s0', 'new', 's']);
    expect(recentStageShows([past[0]]).map((item: ShowInfo): string => item.liveId)).toEqual(['old']); // 没有 SNH48 的：原样
  });
});

describe('在哪个直播间录', (): void => {
  test('SNH48 的录短号 48，别的剧场录那个团的直播间', (): void => {
    const rooms: Record<string, number | undefined> = Object.fromEntries(merged().map((item: ShowInfo): [string, number | undefined] => [item.liveId, stageRoomOf(item)]));

    expect(rooms.s1).toBe(48);
    expect(rooms.s3).toBe(48);   // GNZ48 的队来上海演：在 SNH48 剧场，SNH48 直播间
    expect(rooms.b1).toBe(venueOf({ venueGroup: 11 }).room);
    expect(rooms.g2).toBe(venueOf({ venueGroup: 12 }).room);
    expect(new Set(STAGE_VENUES.map((venue: { room: number }): number => venue.room)).size).toBe(STAGE_VENUES.length);
  });

  test('没写从哪来的当 SNH48；不认识的团也当 SNH48', (): void => {
    expect(venueOf({}).name).toBe('SNH48');
    expect(venueOf({ venueGroup: 99 }).name).toBe('SNH48');
  });

  test('杭州剧场没有直播', (): void => {
    const hz: ShowInfo = { ...show('h', 0, '《某某》巡演·杭州站', 'SNH48 Team X杭州巡演'), venueGroup: 10 };

    expect(hasNoLive(hz)).toBe(true);
    expect(stageRoomOf(hz)).toBeUndefined();
    expect(hasNoLive(bej[0])).toBe(false);
  });
});

describe('巡演切不切（照原来的规矩）', (): void => {
  const want: (item: ShowInfo, picks?: Record<string, boolean>, r?: StageRule) => string
    = (item: ShowInfo, picks: Record<string, boolean> = {}, r: StageRule = rule): string => {
      const result: ReturnType<typeof wantOf> = wantOf(item, r, picks);

      return `${ result.cut ? '切' : '不切' }:${ result.reason }:${ result.team ?? '' }:${ result.special }`;
    };

  test('没有队的巡演是特殊公演，默认切；用户能单独取消', (): void => {
    expect(want(bej[0])).toBe('切:special::true');
    expect(want(bej[0], { b1: false })).toBe('不切:unpicked::true');
    expect(want(bej[0], {}, { ...rule, special: false })).toBe('不切:none::true');
  });

  test('SNH48 的队去别的剧场巡演：照它的队算', (): void => {
    expect(want(bej[2])).toBe('切:team:X:false');
    expect(want(gnz[1])).toBe('不切:none:HII:false');                 // HII 没勾
    expect(want(gnz[1], { g2: true })).toBe('切:picked:HII:false');
  });

  test('别的团来上海的巡演（TEAM NIII 不是 NII）：特殊公演', (): void => {
    expect(want(snh[2])).toBe('切:special::true');
  });
});
