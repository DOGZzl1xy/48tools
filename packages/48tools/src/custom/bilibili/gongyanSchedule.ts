import { pack } from '../sync/packRegistry';

/**
 * B 站公演自动录制：什么时候查、录哪些队（和网络无关的部分，方便测试；见 ./gongyanWatcher）。
 *   - 口袋48 的公演直播和 B 站 SNH48 直播间（短号 48）是同时开的，所以看口袋48 的公演列表从「未开始」变成「直播中」就开录
 *   - 公演一般北京时间周末午场 13:30、工作日晚场 18:30、周末晚场 18:30 或 19:30 开始，只在这前后查
 *   - 默认只录 SNH48 的 SII、NII、HII、X 四个队
 */
export const BILI_GONGYAN_ROOM: number = 48;                 // B 站 SNH48 直播间（短号，实际房间号用接口换）
// 录哪些队、在哪些时间段里每分钟查一次有没有开播：在配置里（../sync/packTypes 的 gongyanTeams、gongyanWindows）
const BEIJING_OFFSET_MINUTES: number = 8 * 60;

export const SNH48_GROUP_ID: number = 10;                    // 口袋48 公演列表里 SNH48 的 groupId（列表只要这个团的）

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

/* 现在正在直播的公演（要不要录、只抓弹幕，见 ./gongyanPlan） */
export function liveShows(list: Array<ShowInfo>): Array<ShowInfo> {
  return list.filter((show: ShowInfo): boolean => Number(show.status) === 2);
}
