/* eslint-disable require-await */ // 假的接口函数要返回 Promise，但里面没有什么可等的
/**
 * 成员的聊天频道表（./roomChannels）：读接口返回的内容；一次运行里只问一次，没取到时隔一会儿再问，旧的那份照用。
 */
jest.mock('./roomApi', (): object => ({ requestServerChannelList: jest.fn() }));

import { readChannelList, chatChannelOf, resetRoomChannelsForTest } from './roomChannels';
import type { ServerChannelListResult } from './roomApi';

function listOf(...items: Array<[number, number, number]>): ServerChannelListResult {
  return {
    status: 200,
    success: true,
    message: 'OK',
    content: {
      teamChatChannelList: [
        { teamName: '一队', serverChannelApiList: items.slice(0, 1).map(([serverOwner, serverId, channelId]: [number, number, number]) => ({ serverOwner, serverId, channelId })) },
        { teamName: '二队', serverChannelApiList: items.slice(1).map(([serverOwner, serverId, channelId]: [number, number, number]) => ({ serverOwner, serverId, channelId })) }
      ]
    }
  };
}

describe('roomChannels', function(): void {
  let warn: jest.SpyInstance;

  beforeEach(function(): void {
    resetRoomChannelsForTest();
    warn = jest.spyOn(console, 'warn').mockImplementation((): void => undefined);
  });

  afterEach(function(): void {
    warn.mockRestore();
  });

  test('readChannelList collects every team and skips broken entries', function(): void {
    const res: ServerChannelListResult = listOf([7, 11, 22], [8, 12, 23]);

    res.content!.teamChatChannelList!.push({ serverChannelApiList: [{ serverOwner: 9, serverId: 13, channelId: 0 }] });

    expect([...readChannelList(res)]).toEqual([[7, { serverId: 11, channelId: 22 }], [8, { serverId: 12, channelId: 23 }]]);
    expect(readChannelList(undefined).size).toBe(0);
    expect(readChannelList({ status: 500, success: false, message: '出错' }).size).toBe(0);
  });

  test('the table is asked for once and kept for 12 hours', async function(): Promise<void> {
    const request: jest.Mock = jest.fn(async (): Promise<ServerChannelListResult> => listOf([7, 11, 22]));
    let now: number = 1_000_000;

    expect(await Promise.all([chatChannelOf(7, request, (): number => now), chatChannelOf(8, request, (): number => now)]))
      .toEqual([{ serverId: 11, channelId: 22 }, undefined]); // 同时问的两处只发一次请求；8 不在表里
    expect(request).toHaveBeenCalledTimes(1);

    now += 11 * 3_600_000;
    await chatChannelOf(7, request, (): number => now);
    expect(request).toHaveBeenCalledTimes(1);

    now += 2 * 3_600_000;
    request.mockResolvedValueOnce(listOf([7, 11, 99]));
    expect(await chatChannelOf(7, request, (): number => now)).toEqual({ serverId: 11, channelId: 99 });
    expect(request).toHaveBeenCalledTimes(2);
  });

  test('a failed request gives undefined, is retried after 5 minutes, and never throws', async function(): Promise<void> {
    const request: jest.Mock = jest.fn(async (): Promise<ServerChannelListResult> => {
      throw new Error('网络不通');
    });
    let now: number = 1_000_000;

    expect(await chatChannelOf(7, request, (): number => now)).toBeUndefined();

    now += 60_000;
    expect(await chatChannelOf(7, request, (): number => now)).toBeUndefined();
    expect(request).toHaveBeenCalledTimes(1); // 5 分钟内不再问

    now += 5 * 60_000;
    request.mockResolvedValueOnce(listOf([7, 11, 22]));
    expect(await chatChannelOf(7, request, (): number => now)).toEqual({ serverId: 11, channelId: 22 });
  });

  test('an old table stays in use when refreshing it fails or comes back empty', async function(): Promise<void> {
    const request: jest.Mock = jest.fn(async (): Promise<ServerChannelListResult> => listOf([7, 11, 22]));
    let now: number = 1_000_000;

    await chatChannelOf(7, request, (): number => now);

    now += 13 * 3_600_000;
    request.mockResolvedValueOnce({ status: 200, success: true, message: 'OK', content: { teamChatChannelList: [] } });
    expect(await chatChannelOf(7, request, (): number => now)).toEqual({ serverId: 11, channelId: 22 });
    expect(request).toHaveBeenCalledTimes(2);
  });
});
