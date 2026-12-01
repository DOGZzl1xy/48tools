// @ts-expect-error
import type { Response as GotResponse } from 'got';
import type { HomeMessageResult } from '@48tools-api/48';
import got from '../pocket48Proxy/pocket48Got';
import { createHeaders, getPocket48Token } from '../../utils/snh48';

/**
 * 取房间里所有人的消息（成员 + 粉丝）：POST /im/api/v1/team/message/list/all。
 * 这个接口是从口袋48 App（iOS 7.1.48）抓包看到的，原版 48tools 没有用到。
 * 参数和返回的格式都和「只取成员消息」的 list/homeowner 一样（原版的 requestHomeownerMessage）：
 *   - nextTime 传 0 是最新的一批；传返回里的 nextTime 就是更早的一批；也可以直接传任意时间，从那个时间往回取
 *   - 每次最多返回 50 条（limit 写得再大也是 50）
 *   - 结果里也包含成员自己的消息。发送人的 roleId：成员是 3，粉丝是 1
 * 实测能取到半年以前的消息。
 * @param { number } channelId
 * @param { number } serverId
 * @param { number } [nextTime = 0] - 查询的位置
 */
export async function requestAllMessage(
  channelId: number,
  serverId: number,
  nextTime: number = 0
): Promise<HomeMessageResult | undefined> {
  const token: string | undefined = getPocket48Token();

  if (!token) return;

  const res: GotResponse<HomeMessageResult> = await got('https://pocketapi.48.cn/im/api/v1/team/message/list/all', {
    method: 'POST',
    headers: await createHeaders(token),
    responseType: 'json',
    json: { channelId, serverId, nextTime, limit: 100 }
  });

  return res.body;
}

export interface ServerChannelItem {
  serverId: number;
  serverOwner: number; // 成员的用户 ID
  channelId: number;   // 她的聊天频道
  serverName?: string;
}

export interface ServerChannelListResult {
  status: number;
  success: boolean;
  message: string;
  content?: {
    teamChatChannelList?: Array<{ teamName?: string; serverChannelApiList?: Array<ServerChannelItem> }>;
  };
}

/**
 * 所有在籍成员的聊天频道：POST /im/api/v1/im/server/channel/list，不用参数，一次返回全部（按队分组，2026-12 实测 276 人）。
 * 一个成员的 server 下面有好几个频道（聊天、「直播」、还有别的），这里给的是聊天的那个。
 * 已经离开、房间关闭的成员不在里面。用它的地方见 ./roomChannels。
 */
export async function requestServerChannelList(): Promise<ServerChannelListResult | undefined> {
  const token: string | undefined = getPocket48Token();

  if (!token) return;

  const res: GotResponse<ServerChannelListResult> = await got('https://pocketapi.48.cn/im/api/v1/im/server/channel/list', {
    method: 'POST',
    headers: await createHeaders(token),
    responseType: 'json',
    timeout: { request: 8_000 }, // 进房间时要等它，网络不好就不等了，照旧用本机记的
    json: {}
  });

  return res.body;
}
