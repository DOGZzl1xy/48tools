import { pack } from '../sync/packRegistry';

/**
 * B 站公演自动录制：什么时候查、录哪些队（和网络无关的部分，方便测试；见 ./gongyanWatcher）。
 *   - 口袋48 的公演直播和 B 站 SNH48 直播间（短号 48）是同时开的，所以看口袋48 的公演列表从「未开始」变成「直播中」就开录；
 *     在别的剧场开的巡演录那个剧场的团的直播间（STAGE_VENUES）
 *   - 公演一般北京时间周末午场 13:30、工作日晚场 18:30、周末晚场 18:30 或 19:30 开始，只在这前后查
 *   - 默认只录 SNH48 的 SII、NII、HII、X 四个队
 */
export const BILI_GONGYAN_ROOM: number = 48;                 // B 站 SNH48 直播间（短号，实际房间号用接口换）
// 录哪些队、在哪些时间段里每分钟查一次有没有开播：在配置里（../sync/packTypes 的 gongyanTeams、gongyanWindows）
const BEIJING_OFFSET_MINUTES: number = 8 * 60;

export const SNH48_GROUP_ID: number = 10;                    // 口袋48 公演列表里 SNH48 的 groupId

/**
 * 在哪个剧场演、在 B 站哪个直播间播（2026-12-03 用真实接口核对过）：
 *   - 口袋48 的公演列表是按剧场分的：groupId 传哪个团，给的就是在这个团的剧场演的场次——
 *     GNZ48 TEAM NIII 来上海的巡演在 SNH48（10）的列表里，SNH48 Team X 去北京的巡演在 BEJ48（11）的列表里
 *   - 各团 B 站官方直播间播的是自己剧场的公演（那时 BEJ48 直播间的标题就是「…新人TOP16巡演·北京站」）
 *   - 杭州剧场没有直播（用户说的），口袋48 也没有它的列表
 * 排期要 SNH48 的全部场次，加上别的剧场的巡演（标题或副标题带「巡演」的）；别的团的普通剧场公演不要（用户 2026-12-03 定的）
 */
export interface StageVenue {
  groupId: number;
  name: string;       // 写在排期上：BEJ48
  room: number;       // B 站直播间（短号也行）
}

export const STAGE_VENUES: Array<StageVenue> = [
  { groupId: SNH48_GROUP_ID, name: 'SNH48', room: BILI_GONGYAN_ROOM },
  { groupId: 11, name: 'BEJ48', room: 383045 },
  { groupId: 12, name: 'GNZ48', room: 391199 },
  { groupId: 14, name: 'CKG48', room: 6015846 },
  { groupId: 21, name: 'CGT48', room: 27848865 }
];

export interface ShowTeam {
  teamName?: string;  // TEAM NII
  groupId?: number;   // 10 是 SNH48
}

export interface ShowInfo {
  liveId: string;
  title: string;      // 《Fire X》2.0公演
  subTitle: string;   // Team X 剧场公演
  status: number;     // 1 未开始，2 直播中
  stime?: string;
  teamList?: Array<ShowTeam>; // 口袋48 给的演出队伍（主题公演、新生公演是空的）
  venueGroup?: number;        // 从哪个团的列表里来的（= 在哪个剧场演，见 STAGE_VENUES）；没有的当 SNH48
}

/* 北京时间的「从 0 点起的分钟」和日期（YYYY-MM-DD） */
export function beijingClock(date: Date): { minutes: number; day: string } {
  const shifted: Date = new Date(date.getTime() + (BEIJING_OFFSET_MINUTES * 60_000));

  return {
    minutes: (shifted.getUTCHours() * 60) + shifted.getUTCMinutes(),
    day: shifted.toISOString().slice(0, 10)
  };
}

export function inWatchWindow(date: Date): boolean {
  const { minutes }: { minutes: number } = beijingClock(date);

  return pack().config.gongyanWindows.some(([from, to]: [number, number]): boolean => minutes >= from && minutes <= to);
}

/* 公演是哪个队的：「Team X 剧场公演」「TEAM NII」「SNH48 HII …」；认不出来返回 undefined（NIII 是 GNZ48 的，不算 NII） */
export function teamOfShow(show: Pick<ShowInfo, 'title' | 'subTitle'>): string | undefined {
  const text: string = `${ show.subTitle ?? '' } ${ show.title ?? '' }`;
  const match: RegExpExecArray | null = /(?:^|[^A-Za-z])(?:team\s*)?(SII|NII|HII|X)(?![A-Za-z])/i.exec(text.replace(/Fire\s*X/gi, ''));

  if (!match) return undefined;

  // 只有「Team X」「Team NII」这类写法或者副标题里单独出现的队名才算；标题里的 X 很可能是歌名、活动名
  const team: string = match[1].toUpperCase();

  return /team\s*(SII|NII|HII|X)(?![A-Za-z])/i.test(text) || new RegExp(`(?:^|\\s)${ team }(?:\\s|$)`).test(show.subTitle ?? '') ? team : undefined;
}

/**
 * 公演的名字（写在画面和发布标题里）：去掉前面的队名；「《Fire X》2.0公演」这种书名号（加版本号）后面直接跟「公演」的，
 * 去掉「公演」（画面上会再加上）；「《新芽之契》十三周年庆特别公演」这种后面还有别的字的，「公演」留着，不然读不通
 */
export function showNameOf(title: string): string {
  const name: string = title.replace(/^\s*(?:SNH48\s*)?(?:team\s*)?(?:SII|NII|HII|X)(?:队)?\s*(?=《)/i, '').trim();
  const plain: RegExpExecArray | null = /^(.*》[\d.\s]*?)\s*(?:剧场)?公演$/.exec(name);

  return (plain ? plain[1].trim() : name) || title.trim();
}

/**
 * 公演是哪个队的（比 teamOfShow 多看一样）：标题、副标题里认不出来时，看口袋48 给的演出队伍——
 * 只有一个队、而且是 SNH48 的才算（2026-10-25 NII《肆时墟》的副标题是「根据…顺位全新编排」，没写队名，演出队伍里有）。
 * 别的团来上海演的（TEAM G 上海巡演）、几个队一起演的、主题公演、新生公演：没有队，返回 undefined
 */
export function showTeam(show: Pick<ShowInfo, 'title' | 'subTitle' | 'teamList'>): string | undefined {
  const named: string | undefined = teamOfShow(show);

  if (named) return named;

  const teams: Array<ShowTeam> = show.teamList ?? [];

  if (teams.length !== 1 || Number(teams[0].groupId) !== SNH48_GROUP_ID) return undefined;

  const match: RegExpExecArray | null = /^\s*(?:team\s*)?(SII|NII|HII|X)\s*$/i.exec(teams[0].teamName ?? '');

  return match ? match[1].toUpperCase() : undefined;
}

/**
 * 是不是平常的场次：标题只是「《公演名》（版本号）公演」，副标题只是「Team X 剧场公演」或者「新生公演」。
 * 不是平常场次的都算特殊公演（首演、千秋乐、生日、毕业、季度 MVP、周年庆、主题公演、巡演、答谢公演……）：
 * 名字怎么起没有规律，所以不去认「特殊」的词，只认「平常」的样子，认不出来的一律当特殊的（宁可多录一场）
 */
export function isRegularShow(show: Pick<ShowInfo, 'title' | 'subTitle'>): boolean {
  const title: string = (show.title ?? '').replace(/^\s*(?:SNH48\s*)?(?:team\s*)?(?:SII|NII|HII|X)(?:队)?\s*(?=《)/i, '').trim();
  const subTitle: string = (show.subTitle ?? '').trim();

  return /^《[^《》]+》\s*[\d.]*\s*(?:剧场)?公演$/.test(title)
    && /^(?:(?:SNH48\s*)?team\s*(?:SII|NII|HII|X)\s*剧场公演|新生公演)$/i.test(subTitle);
}

export function isSpecialShow(show: Pick<ShowInfo, 'title' | 'subTitle'>): boolean {
  return !isRegularShow(show);
}

/* 巡演：标题或副标题带「巡演」二字（别的剧场的场次只要这种） */
export function isTourShow(show: Pick<ShowInfo, 'title' | 'subTitle'>): boolean {
  return /巡演/.test(`${ show.title ?? '' } ${ show.subTitle ?? '' }`);
}

/* 没有直播的场次：杭州剧场的（用户说的；标题或副标题里写着杭州） */
export function hasNoLive(show: Pick<ShowInfo, 'title' | 'subTitle'>): boolean {
  return /杭州/.test(`${ show.title ?? '' } ${ show.subTitle ?? '' }`);
}

export function venueOf(show: Pick<ShowInfo, 'venueGroup'>): StageVenue {
  return STAGE_VENUES.find((venue: StageVenue): boolean => venue.groupId === Number(show.venueGroup ?? SNH48_GROUP_ID)) ?? STAGE_VENUES[0];
}

/* 这一场在 B 站哪个直播间录；没有直播的返回 undefined */
export function stageRoomOf(show: Pick<ShowInfo, 'title' | 'subTitle' | 'venueGroup'>): number | undefined {
  return hasNoLive(show) ? undefined : venueOf(show).room;
}

/**
 * 把各剧场的列表合成排期：SNH48 的全要，别的剧场只要巡演；记下从哪个列表来的（venueGroup），
 * 同一场（liveId 一样）只留一次（先来的算），按开演时间排
 */
export function mergeStageLists(lists: Array<{ groupId: number; list: Array<ShowInfo> }>): Array<ShowInfo> {
  const seen: Set<string> = new Set();
  const merged: Array<ShowInfo> = [];

  for (const { groupId, list } of lists) {
    for (const show of list ?? []) {
      if (seen.has(show.liveId) || (groupId !== SNH48_GROUP_ID && !isTourShow(show))) continue;

      seen.add(show.liveId);
      merged.push({ ...show, venueGroup: groupId });
    }
  }

  return merged.sort((a: ShowInfo, b: ShowInfo): number => Number(a.stime ?? 0) - Number(b.stime ?? 0));
}

/**
 * 演完的场次：别的团的录播列表很旧（2026-12 看时 CKG48 的还停在 2 月，最早到 2025 年），
 * 只留和 SNH48 的录播列表差不多同一段时间的（不早于 SNH48 最早的那场）；SNH48 一场都没有时原样返回
 */
export function recentStageShows(shows: Array<ShowInfo>): Array<ShowInfo> {
  const own: Array<number> = shows
    .filter((show: ShowInfo): boolean => Number(show.venueGroup ?? SNH48_GROUP_ID) === SNH48_GROUP_ID)
    .map((show: ShowInfo): number => Number(show.stime ?? 0));

  if (own.length === 0) return shows;

  const from: number = Math.min(...own);

  return shows.filter((show: ShowInfo): boolean =>
    Number(show.venueGroup ?? SNH48_GROUP_ID) === SNH48_GROUP_ID || Number(show.stime ?? 0) >= from);
}

/* 现在正在直播的公演（要不要录、只抓弹幕，见 ./gongyanPlan） */
export function liveShows(list: Array<ShowInfo>): Array<ShowInfo> {
  return list.filter((show: ShowInfo): boolean => Number(show.status) === 2);
}
