import got from '../pocket48Proxy/pocket48Got';
import { createHeaders } from '../../utils/snh48';
import { requestLiveList, requestLiveRoomInfo, type LiveData, type LiveInfo, type LiveRoomInfo } from '@48tools-api/48';
import { requestPresenceJson } from '../room/presenceApi';
import type { OpinionDetail, OpinionIncident, OpinionListResponse, OpinionMessage } from '../opinion/opinionCore';
import type { RecapMessage, RecapLiveInfo } from './recapTypes';

/**
 * 速报要的几样数据：
 *   - 上场名单：口袋48 getOpenLiveMemberRank（公演的 liveId，不用登录；同分按 userId 升序）
 *   - 上场成员演完后的直播：她的直播列表（requestLiveList 按 userId）
 *   - 房间看点：自己服务器的 /opinion/picks?day=（每天 8:00 以后 DeepSeek 做好的，见 local/opinion/picks.mjs）
 *   - 风波：/opinion/incidents 和详情
 * 服务器的地址、key、证书指纹都从 local/pocket48.json 读（和舆情监测一样），不写进代码。
 */
export interface StageMember {
  userId: string;
  name: string;
  team: string;
}

interface RankResponse {
  success: boolean;
  message?: string;
  content?: Array<{ user: { userId: string; userName: string }; userTeam?: { teamName?: string } }>;
}

export async function requestStageMembers(liveId: string): Promise<Array<StageMember>> {
  const res: { body: RankResponse } = await got.post('https://pocketapi.48.cn/live/api/v1/live/getOpenLiveMemberRank', {
    headers: await createHeaders(),
    responseType: 'json',
    json: { liveId }
  });

  if (!res.body?.success) throw new Error(`取不到上场名单：${ res.body?.message ?? '口袋48 没有回' }`);

  return (res.body.content ?? []).map((item: NonNullable<RankResponse['content']>[number]): StageMember => ({
    userId: String(item.user.userId),
    name: item.user.userName,
    team: String(item.userTeam?.teamName ?? '').replace(/^TEAM\s*/i, '')
  }));
}

/* 她在 [from, to) 之间开的视频直播（翻到比 from 早就停） */
export async function memberLivesBetween(userId: string, from: number, to: number): Promise<Array<LiveInfo>> {
  const out: Array<LiveInfo> = [];
  let next: string = '0';

  for (let page: number = 0; page < 5; page++) {
    const res: LiveData = await requestLiveList(next, false, undefined, Number(userId));
    const list: Array<LiveInfo> = res.content?.liveList ?? [];

    for (const live of list) {
      const t: number = Number(live.ctime);

      if (t >= from && t < to && Number(live.liveType) === 1) out.push(live);
    }

    next = res.content?.next ?? '';

    if (!next || next === '0' || list.length === 0 || list.every((live: LiveInfo): boolean => Number(live.ctime) < from)) break;
  }

  return out.sort((a: LiveInfo, b: LiveInfo): number => Number(a.ctime) - Number(b.ctime));
}

export async function liveDetail(live: LiveInfo, name: string): Promise<RecapLiveInfo | undefined> {
  const res: LiveRoomInfo = await requestLiveRoomInfo(live.liveId);
  const content: LiveRoomInfo['content'] | undefined = res.content;

  if (!res.success || !content?.playStreamPath) return undefined;

  return {
    liveId: live.liveId,
    userId: String(content.user?.userId ?? ''),
    name,
    start: Number(live.ctime),
    title: live.title,
    seconds: 0,
    playStreamPath: content.playStreamPath,
    msgFilePath: content.msgFilePath ?? ''
  };
}

/* 粉丝昵称不进视频：回复「昵称: 原话」→ 回复「粉丝: 原话」 */
export function stripFans(text: string): string {
  return String(text ?? '').replace(/(回复「)[^「」:：\n]{1,40}[:：]\s?/g, '$1粉丝: ');
}

/* ---------- 自己的服务器 ---------- */

export interface PicksResponse {
  day: string;
  ready: boolean;
  status: string;
  items: Array<{
    id: number;
    member: string;
    serverId: number | null;
    team: string;
    time: string;
    score: number;
    kind: string;
    summary: string;
    quote: string;
    why: string;
    messages: Array<RecapMessage>;
  }>;
}

export function fetchPicks(day: string): Promise<PicksResponse> {
  return requestPresenceJson<PicksResponse>('GET', `/opinion/picks?day=${ encodeURIComponent(day) }`, { auth: true, timeoutMs: 30_000 });
}

/* 窗口 [from, to) 里出来的风波（严重度 ≥ 3），带上原话 */
export async function fetchNews(from: number, to: number): Promise<Array<{ incident: OpinionIncident; messages: Array<RecapMessage> }>> {
  const hours: number = Math.min(720, Math.ceil((Date.now() - from) / 3_600_000) + 1);
  const list: OpinionListResponse = await requestPresenceJson<OpinionListResponse>(
    'GET', `/opinion/incidents?hours=${ hours }&minSeverity=3&limit=300`, { auth: true, timeoutMs: 30_000 });
  const inWindow: Array<OpinionIncident> = list.incidents.filter((incident: OpinionIncident): boolean => incident.startAt < to && incident.lastAt >= from);
  const out: Array<{ incident: OpinionIncident; messages: Array<RecapMessage> }> = [];

  for (const incident of inWindow) {
    try {
      const detail: OpinionDetail = await requestPresenceJson<OpinionDetail>('GET', `/opinion/incidents/${ incident.id }`, { auth: true, timeoutMs: 30_000 });
      const messages: Array<RecapMessage> = detail.segments
        .flatMap((segment: OpinionDetail['segments'][number]): Array<OpinionMessage> => segment.messages)
        .filter((m: OpinionMessage): boolean => m.t >= from && m.t < to)
        .sort((a: OpinionMessage, b: OpinionMessage): number => a.t - b.t)
        .map((m: OpinionMessage, k: number): RecapMessage => ({
          id: Number(`${ incident.id }${ String(k).padStart(4, '0') }`),
          t: m.t,
          bj: m.bj,
          member: m.member,
          type: m.type,
          text: stripFans(m.text),
          media: m.media ?? null
        }));

      out.push({ incident: detail, messages });
    } catch (err) {
      console.warn('速报：取不到这件事的详情', incident.id, err);
    }
  }

  return out;
}
