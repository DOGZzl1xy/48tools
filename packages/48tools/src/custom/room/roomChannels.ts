import { requestServerChannelList, type ServerChannelListResult } from './roomApi';

/**
 * 每个在籍成员的聊天频道在哪（serverId / channelId），以口袋48 自己的频道表为准（./roomApi 的 requestServerChannelList）。
 *
 * 为什么不能只靠「找房间」的接口（server/jump）：一个成员的 server 下面有好几个频道，jump 给的不一定是聊天的那个，
 * 有时是她的「直播」频道（里面只有开播通知）。以前查到一次就记在本机，记错了就一直错：
 * 2026-12-02 用户发现杨宝君的房间「一直没有消息」，本机缓存记的就是她的「直播」频道，聊天频道里其实每天都有消息。
 *
 * 频道表一次请求拿到所有人，这次运行里留 12 小时；没取到时 5 分钟内不再问，返回 undefined，
 * 调用的地方照旧用本机记的 / jump 查到的（已经离开、房间关闭的成员本来就不在表里，也是走那条路）。
 */
export interface RoomChannel {
  serverId: number;
  channelId: number;
}

const KEEP_MS: number = 12 * 3_600_000;
const RETRY_AFTER_MS: number = 5 * 60_000;

let table: Map<number, RoomChannel> | undefined;
let loadedAt: number = -Infinity;
let failedAt: number = -Infinity;
let loading: Promise<void> | undefined;

/* 接口返回的内容 → 成员 ID 对应的聊天频道 */
export function readChannelList(res: ServerChannelListResult | undefined): Map<number, RoomChannel> {
  const result: Map<number, RoomChannel> = new Map();

  for (const team of res?.content?.teamChatChannelList ?? []) {
    for (const item of team?.serverChannelApiList ?? []) {
      const ownerId: number = Number(item?.serverOwner);
      const serverId: number = Number(item?.serverId);
      const channelId: number = Number(item?.channelId);

      if (ownerId > 0 && serverId > 0 && channelId > 0) result.set(ownerId, { serverId, channelId });
    }
  }

  return result;
}

async function load(request: () => Promise<ServerChannelListResult | undefined>, now: () => number): Promise<void> {
  try {
    const next: Map<number, RoomChannel> = readChannelList(await request());

    if (next.size === 0) throw new Error('频道表是空的');

    table = next;
    loadedAt = now();
  } catch (err) {
    failedAt = now();
    console.warn('成员的聊天频道表没取到，照旧用本机记的房间地址', err);
  }
}

/**
 * 这个成员的聊天频道；表里没有她、或者表没取到时是 undefined
 * @param { number } ownerId
 */
export async function chatChannelOf(
  ownerId: number,
  request: () => Promise<ServerChannelListResult | undefined> = requestServerChannelList,
  now: () => number = Date.now
): Promise<RoomChannel | undefined> {
  if (now() - loadedAt >= KEEP_MS && now() - failedAt >= RETRY_AFTER_MS) {
    loading ??= load(request, now).finally((): void => {
      loading = undefined;
    });
  }

  if (loading) await loading;

  return table?.get(ownerId); // 过了 12 小时又没取到新的：旧的那份照用
}

/* 测试用 */
export function resetRoomChannelsForTest(): void {
  table = undefined;
  loadedAt = -Infinity;
  failedAt = -Infinity;
  loading = undefined;
}
