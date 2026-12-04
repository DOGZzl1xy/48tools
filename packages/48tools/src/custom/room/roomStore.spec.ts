/* eslint-disable require-await */ // 假的接口函数要返回 Promise，但里面没有什么可等的
import type { CustomMessageV2 } from '@48tools-api/48';

/**
 * 房间消息的加载和同步（roomStore）：接口、本地缓存、未读统计都换成假的，只测这里自己的逻辑：
 * 第一次打开取最新一批、补新消息时一直取到和已有的接上、接不上时放弃旧的、往上翻、去重和排序；
 * 本机记的房间地址和口袋的聊天频道表对不上时清掉重新取。
 * 关注列表的头像用房间的头像（公式照），不用成员自己的口袋头像。
 */
const pages: Record<number, { messages: Array<CustomMessageV2>; nextTime: number }> = {};
const written: Array<{ stream: string; count: number }> = [];
const cleared: Array<string> = [];
let requests: Array<number> = [];
let channels: Array<number> = [];                                    // 每次取消息用的是哪个频道
let official: { serverId: number; channelId: number } | undefined; // 口袋的聊天频道表里这个成员的频道（没有就是不在表里）

jest.mock('@48tools-api/48', (): object => ({
  requestServerSearch: jest.fn(),
  requestServerJump: jest.fn(async (): Promise<object> => ({ content: { serverId: 11, channelId: 22 } })),
  requestHomeownerMessage: jest.fn(async (channelId: number, serverId: number, nextTime: number): Promise<object> => {
    requests.push(nextTime);
    channels.push(channelId);

    return { success: true, content: { message: pages[nextTime]?.messages ?? [], nextTime: pages[nextTime]?.nextTime ?? 0 } };
  })
}), { virtual: true });
jest.mock('../../pages/48/RoomMessage/utils/formatData', (): object => ({
  FormatData: (raw: CustomMessageV2): object => ({ type: 'text', body: raw.bodys, user: JSON.parse(raw.extInfo).user })
}));
jest.mock('../../utils/snh48', (): object => ({ source: (value: string): string => value, getPocket48Token: (): string => 'token' }));
jest.mock('./roomApi', (): object => ({
  requestAllMessage: jest.fn(async (): Promise<object> => ({ success: true, content: { message: [], nextTime: 0 } }))
}));
jest.mock('./roomChannels', (): object => ({ chatChannelOf: async (): Promise<object | undefined> => official }));
jest.mock('./roomCache', (): object => ({
  readRoomCache: jest.fn(async (): Promise<object> => ({ messages: [], more: false })),
  readRoomCacheBetween: jest.fn(async (): Promise<Array<unknown>> => []),
  writeRoomCache: jest.fn(async (stream: string, meta: unknown, messages: Array<unknown>): Promise<void> => {
    written.push({ stream, count: messages.length });
  }),
  clearRoomCache: jest.fn(async (stream: string): Promise<void> => {
    cleared.push(stream);
  })
}));
jest.mock('./unreadStore', (): object => ({ noteMessages: jest.fn(), getChannel: (): undefined => undefined, setChannel: jest.fn() }));

import {
  loadOlder,
  loadBackTo,
  dividerBeyondLoaded,
  syncNewest,
  openRoom,
  toggleFollow,
  repairFollowAvatars,
  isPersonalAvatar,
  mergeItems,
  toItems,
  getRoomState,
  resetRoomStoreForTest,
  type RoomData,
  type RoomMember,
  type RoomMessageItem
} from './roomStore';

const member: RoomMember = { ownerId: 7, name: '成员', avatar: '' };

/* 一批消息，接口返回的顺序是从新到旧 */
function batch(from: number, to: number): Array<CustomMessageV2> {
  const list: Array<CustomMessageV2> = [];

  for (let time: number = from; time >= to; time--) {
    list.push({
      msgIdServer: time,
      msgIdClient: `m${ time }`,
      msgTime: time * 1_000,
      msgType: 'TEXT',
      bodys: `第${ time }条`,
      extInfo: JSON.stringify({ user: { userId: 7, nickName: '成员', roleId: 3 } })
    } as CustomMessageV2);
  }

  return list;
}

function times(): Array<number> {
  return getRoomState().rooms[7].items.map((item: RoomMessageItem): number => item.raw.msgTime / 1_000);
}

describe('roomStore', function(): void {
  beforeEach(function(): void {
    resetRoomStoreForTest();
    for (const key of Object.keys(pages)) delete pages[Number(key)];
    written.length = 0;
    cleared.length = 0;
    requests = [];
    channels = [];
    official = undefined;
  });

  test('toItems keeps only member messages for the owner stream and returns oldest first', function(): void {
    const fan: CustomMessageV2 = { ...batch(5, 5)[0], msgIdClient: 'fan', extInfo: JSON.stringify({ user: { userId: 9, roleId: 1 } }) };
    const list: Array<CustomMessageV2> = [...batch(3, 1), fan];

    expect(toItems(list).map((item: RoomMessageItem): string => item.key)).toEqual(['m1', 'm2', 'm3']);
    expect(toItems(list, 'all').map((item: RoomMessageItem): string => item.key)).toEqual(['fan', 'm1', 'm2', 'm3']);
  });

  test('mergeItems removes duplicates and sorts by time', function(): void {
    const merged: Array<RoomMessageItem> = mergeItems(toItems(batch(6, 4)), toItems(batch(5, 1)));

    expect(merged.map((item: RoomMessageItem): string => item.key)).toEqual(['m1', 'm2', 'm3', 'm4', 'm5', 'm6']);
  });

  test('first open loads the newest page; scrolling up loads the next one and stops at the end', async function(): Promise<void> {
    pages[0] = { messages: batch(10, 6), nextTime: 6_000 };
    pages[6_000] = { messages: batch(5, 1), nextTime: 1_000 };
    pages[1_000] = { messages: [], nextTime: 0 };

    await loadOlder(member);
    expect(times()).toEqual([6, 7, 8, 9, 10]);
    expect(getRoomState().rooms[7]).toMatchObject({ opened: true, hasMore: true, serverId: 11, channelId: 22 });

    await loadOlder(member);
    expect(times()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

    await loadOlder(member);
    expect(getRoomState().rooms[7].hasMore).toBe(false);
    expect(requests).toEqual([0, 6_000, 1_000]);

    await loadOlder(member); // 已经到头：不再请求
    expect(requests).toHaveLength(3);
    expect(written.map((item: { count: number }): number => item.count)).toEqual([5, 5, 0]);
  });

  test('syncNewest fetches back until it connects with what is already loaded', async function(): Promise<void> {
    pages[0] = { messages: batch(10, 6), nextTime: 6_000 };
    await loadOlder(member);

    // 之后又来了 12 条新消息（11 ~ 22），每批 5 条
    pages[0] = { messages: batch(22, 18), nextTime: 18_000 };
    pages[18_000] = { messages: batch(17, 13), nextTime: 13_000 };
    pages[13_000] = { messages: batch(12, 8), nextTime: 8_000 };
    requests = [];

    await syncNewest(member);
    expect(requests).toEqual([0, 18_000, 13_000]); // 第三批里有已经加载过的，接上了，不再往回取
    expect(times()).toEqual([6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22]);
    expect(cleared).toEqual([]);
    expect(getRoomState().rooms[7].syncing).toBe(false);
  });

  test('syncNewest with nothing new makes one request and changes nothing', async function(): Promise<void> {
    pages[0] = { messages: batch(10, 6), nextTime: 6_000 };
    await loadOlder(member);
    requests = [];

    await syncNewest(member);
    expect(requests).toEqual([0]);
    expect(times()).toEqual([6, 7, 8, 9, 10]);
  });

  test('a failed sync keeps the loaded messages and shows no error', async function(): Promise<void> {
    pages[0] = { messages: batch(10, 6), nextTime: 6_000 };
    await loadOlder(member);

    const api: { requestHomeownerMessage: jest.Mock } = jest.requireMock('@48tools-api/48');
    const errorLog: jest.SpyInstance = jest.spyOn(console, 'error').mockImplementation((): void => undefined);

    api.requestHomeownerMessage.mockRejectedValueOnce(new Error('网络不通'));
    await syncNewest(member);
    errorLog.mockRestore();

    expect(times()).toEqual([6, 7, 8, 9, 10]);
    expect(getRoomState().rooms[7]).toMatchObject({ syncing: false, error: undefined });
  });

  test('dividerBeyondLoaded is true only when the last-read position is still in the unread part of the local cache', function(): void {
    const room: RoomData = { items: toItems(batch(10, 6)), nextTime: 0, hasMore: true, loading: false, opened: true, cacheMore: true };

    expect(dividerBeyondLoaded(room, 3_000)).toBe(true);   // 看到第 3 条，读进来的最早是第 6 条
    expect(dividerBeyondLoaded(room, 6_000)).toBe(false);  // 看到的那条已经在列表里
    expect(dividerBeyondLoaded(room, undefined)).toBe(false);
    expect(dividerBeyondLoaded({ ...room, cacheMore: false }, 3_000)).toBe(false); // 本地没有更早的了
    expect(dividerBeyondLoaded({ ...room, loading: true }, 3_000)).toBe(false);
    expect(dividerBeyondLoaded({ ...room, opened: false }, 3_000)).toBe(false);
    expect(dividerBeyondLoaded(undefined, 3_000)).toBe(false);
  });

  test('loadBackTo reads the local cache back to the given time and joins it to what is loaded', async function(): Promise<void> {
    pages[0] = { messages: batch(10, 6), nextTime: 6_000 };
    await loadOlder(member);

    const cache: { readRoomCache: jest.Mock; readRoomCacheBetween: jest.Mock } = jest.requireMock('./roomCache');

    cache.readRoomCacheBetween.mockResolvedValueOnce(batch(5, 2).reverse()); // 缓存返回的顺序是从旧到新
    cache.readRoomCache.mockResolvedValueOnce({ messages: batch(1, 1), more: false });

    expect(await loadBackTo(member, 'owner', 3_000)).toBe(true);
    expect(times()).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(getRoomState().rooms[7]).toMatchObject({ cacheMore: true, loading: false });
    expect(dividerBeyondLoaded(getRoomState().rooms[7], 3_000)).toBe(false);
  });

  /* 本机缓存里有 3 条消息，是从 channelId 这个频道取的 */
  function cachedFrom(channelId: number): void {
    const cache: { readRoomCache: jest.Mock } = jest.requireMock('./roomCache');

    cache.readRoomCache.mockResolvedValueOnce({
      meta: { ownerId: 7, serverId: 11, channelId, nextTime: 0, hasMore: false, updatedAt: 0 },
      messages: batch(3, 1).reverse(),
      more: false
    });
  }

  test('a room cached from another channel is cleared and loaded again from the chat channel', async function(): Promise<void> {
    official = { serverId: 11, channelId: 99 };
    cachedFrom(22); // 以前记下的是另一个频道（比如她的「直播」频道）
    pages[0] = { messages: batch(10, 6), nextTime: 6_000 };

    await openRoom(member);

    expect(cleared).toContain('owner');
    expect(times()).toEqual([6, 7, 8, 9, 10]); // 旧频道的那 3 条不留
    expect(getRoomState().rooms[7]).toMatchObject({ opened: true, loading: false, serverId: 11, channelId: 99 });
    expect(channels).toEqual([99]);
  });

  test('a room cached from the chat channel is kept and only the new messages are fetched', async function(): Promise<void> {
    official = { serverId: 11, channelId: 22 };
    cachedFrom(22);
    pages[0] = { messages: batch(5, 3), nextTime: 3_000 };

    await openRoom(member);

    expect(cleared).toEqual([]);
    expect(times()).toEqual([1, 2, 3, 4, 5]);
    expect(getRoomState().rooms[7]).toMatchObject({ fromCache: true, channelId: 22 });
  });

  test('a member who is not in the channel table keeps the cached address', async function(): Promise<void> {
    cachedFrom(22); // 已经离开的成员不在表里：本机记的照用，不清
    pages[0] = { messages: batch(5, 3), nextTime: 3_000 };

    await openRoom(member);

    expect(cleared).toEqual([]);
    expect(times()).toEqual([1, 2, 3, 4, 5]);
    expect(channels).toEqual([22]);
  });

  test('a room opened from the wrong channel earlier in this run is reloaded on the next visit', async function(): Promise<void> {
    const api: { requestAllMessage: jest.Mock } = jest.requireMock('./roomApi');

    pages[0] = { messages: batch(10, 6), nextTime: 6_000 };
    await openRoom(member); // 那时候频道表没取到，两路用的都是 jump 给的 22
    expect(getRoomState().rooms[7].channelId).toBe(22);
    expect(getRoomState().allRooms[7].channelId).toBe(22);

    official = { serverId: 11, channelId: 99 };
    pages[0] = { messages: batch(30, 26), nextTime: 26_000 };
    channels = [];
    await openRoom(member);

    expect(cleared).toEqual(expect.arrayContaining(['owner', 'all']));
    expect(times()).toEqual([26, 27, 28, 29, 30]);
    expect(getRoomState().rooms[7].channelId).toBe(99);
    expect(getRoomState().allRooms[7].channelId).toBe(99); // 另一路没有把旧地址带回来
    expect(channels).toEqual([99]);
    expect(api.requestAllMessage.mock.calls.at(-1)?.[0]).toBe(99);
  });

  describe('关注列表的头像', function(): void {
    const OFFICIAL: string = 'https://source.48.cn/backstage/2025/0603/official.jpg';
    const PERSONAL: string = 'https://source3.48.cn/avatar/2026/1013/113575101personal.jpg';
    const search: () => jest.Mock = (): jest.Mock => jest.requireMock('@48tools-api/48').requestServerSearch;
    const flush: () => Promise<void> = (): Promise<void> => new Promise((resolve: () => void): unknown => setTimeout(resolve, 0));
    const avatarOf: (ownerId: number) => string | undefined = (ownerId: number): string | undefined => (
      getRoomState().follows.find((item: RoomMember): boolean => item.ownerId === ownerId)?.avatar);

    function answer(list: Array<object>): void {
      search().mockReset();
      search().mockResolvedValue({ success: true, content: { serverApiList: list } });
    }

    test('口袋头像的地址在 /avatar/ 下面；房间的头像不是', function(): void {
      expect(isPersonalAvatar(PERSONAL)).toBe(true);
      expect(isPersonalAvatar(OFFICIAL)).toBe(false);
      expect(isPersonalAvatar('https://source.48.cn/2022/0112/000xj8z.jpg')).toBe(false);
    });

    test('从成员名单里关注的（没有头像）：按名字问搜索接口，换上房间的头像', async function(): Promise<void> {
      answer([
        { serverOwner: '999', serverDefaultName: '叶凡二号', serverDefaultIcon: 'https://source.48.cn/backstage/other.jpg' },
        { serverOwner: '113575101', serverDefaultName: '叶凡', serverDefaultIcon: OFFICIAL }
      ]);
      toggleFollow({ ownerId: 113575101, name: '叶凡', avatar: '' });
      await flush();

      expect(search()).toHaveBeenCalledWith('叶凡');
      expect(avatarOf(113575101)).toBe(OFFICIAL);
    });

    test('以前存下的口袋头像：打开房间页面时换成房间的头像；已经是房间头像的不问', async function(): Promise<void> {
      answer([{ serverOwner: '113575101', serverDefaultName: '叶凡', serverDefaultIcon: OFFICIAL }]);
      toggleFollow({ ownerId: 5, name: '别人', avatar: 'https://source.48.cn/backstage/someone.jpg' });
      toggleFollow({ ownerId: 113575101, name: '叶凡', avatar: PERSONAL });
      await flush();
      expect(avatarOf(113575101)).toBe(OFFICIAL); // 关注时就换了

      resetRoomStoreForTest();
      answer([{ serverOwner: '113575101', serverDefaultName: '叶凡', serverDefaultIcon: OFFICIAL }]);
      toggleFollow({ ownerId: 5, name: '别人', avatar: 'https://source.48.cn/backstage/someone.jpg' });
      search().mockClear();
      repairFollowAvatars();
      await flush();
      expect(search()).not.toHaveBeenCalled(); // 房间头像不动
    });

    test('接口找不到她：口袋头像先留着；接口出错（没登录）时下次还会再问', async function(): Promise<void> {
      answer([]);
      toggleFollow({ ownerId: 113575101, name: '叶凡', avatar: PERSONAL });
      await flush();
      expect(avatarOf(113575101)).toBe(PERSONAL);

      resetRoomStoreForTest();
      search().mockReset();
      search().mockRejectedValueOnce(new Error('请先登录'));
      toggleFollow({ ownerId: 113575101, name: '叶凡', avatar: PERSONAL });
      await flush();
      expect(avatarOf(113575101)).toBe(PERSONAL);

      search().mockResolvedValue({ success: true, content: { serverApiList: [{ serverOwner: '113575101', serverDefaultName: '叶凡', serverDefaultIcon: OFFICIAL }] } });
      repairFollowAvatars();
      await flush();
      expect(avatarOf(113575101)).toBe(OFFICIAL);
    });
  });
});
