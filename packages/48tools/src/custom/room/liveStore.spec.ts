import * as http from 'node:http';
import type { CustomMessageV2 } from '@48tools-api/48';
import {
  applyLiveEvents,
  getLiveEventsCursor,
  getLiveEventsSince,
  getLiveState,
  liveEventInRoom,
  liveEventText,
  liveHostLabel,
  loadLiveHistory,
  normalizeLiveEvent,
  resetLiveStoreForTest,
  LIVE_EVENTS_OVERLAP_MS,
  type LiveEvent
} from './liveStore';
import { pollLiveOnce, resetLiveWatcherForTest } from './liveWatcher';
import { fetchLiveEvents, fetchLiveNow, type LiveEventsResponse, type LiveServerEvent } from './presenceApi';
import { type ServerClientConfig } from '../server/serverClient';
import { mergeChatTimeline, type ChatTimelineItem, type PresenceFallbackLookup } from './presenceStore';
import type { RoomMessageItem } from './roomStore';

// 测试数据全是编的名字、账号和 id。甲（6001）是主播，乙（acc_b → 5002）来看甲的直播；甲（acc_a）也去看丙（6003）的直播
const T0: number = Date.UTC(2026, 11, 2, 12, 0, 0);
const lookup: PresenceFallbackLookup = { byAccid: new Map([['acc_a', 6001], ['acc_b', 5002]]), byName: new Map() };

function raw(patch: Partial<LiveServerEvent>): LiveServerEvent {
  return {
    t: T0, type: 'enter', accid: 'acc_b', name: '乙', liveId: 'L1', hostName: 'TEAM-甲', hostUserId: 6001, liveType: 1, enter: T0,
    ...patch
  };
}

const visitEnter: LiveServerEvent = raw({ t: T0 - 300_000, enter: T0 - 300_000 });
const visitLeave: LiveServerEvent = raw({ t: T0 - 60_000, type: 'leave', enter: T0 - 300_000, durationMs: 240_000, reason: 'left' });
const goEnter: LiveServerEvent = raw({ t: T0 - 200_000, accid: 'acc_a', name: '甲', liveId: 'L3', hostName: 'GROUP-丙', hostUserId: 6003, enter: T0 - 200_000 });
const goEnd: LiveServerEvent = raw({ t: T0 - 10_000, type: 'leave', accid: 'acc_a', name: '甲', liveId: 'L3', hostName: 'GROUP-丙', hostUserId: 6003,
  enter: T0 - 200_000, durationMs: 3_900_000, reason: 'live_end', estimated: true });
const unrelated: LiveServerEvent = raw({ accid: 'acc_x', name: '戊', liveId: 'L9', hostName: 'TEAM-己', hostUserId: 6009 });

function msg(id: string, msgTime: number): RoomMessageItem {
  const rawMsg: CustomMessageV2 = { msgIdServer: 1, msgIdClient: id, msgTime, msgType: 'TEXT', bodys: id, extInfo: '{}' };

  return { key: id, raw: rawMsg, message: { type: 'text', body: id } as unknown as RoomMessageItem['message'] };
}

describe('liveStore', function(): void {
  beforeEach(function(): void {
    resetLiveStoreForTest();
  });

  test('normalizeLiveEvent：映射访客 ownerId、只有 leave 带停留时长和原因、坏数据跳过', function(): void {
    const leave: LiveEvent | undefined = normalizeLiveEvent(visitLeave, lookup);

    expect(leave).toMatchObject({ type: 'leave', ownerId: 5002, hostOwnerId: 6001, durationMs: 240_000, reason: 'left', estimated: false });
    expect(normalizeLiveEvent({ ...visitEnter, durationMs: 5, reason: 'left' }, lookup)).toMatchObject({ durationMs: undefined, reason: undefined });
    expect(normalizeLiveEvent(raw({ t: Number.NaN }))).toBeUndefined();
    expect(normalizeLiveEvent(raw({ type: 'other' as 'enter' }))).toBeUndefined();
    // 进和出的 key 不一样，同一次进出的重复拉取 key 一样
    expect(normalizeLiveEvent(visitEnter)?.key).not.toBe(leave?.key);
    expect(normalizeLiveEvent(visitLeave)?.key).toBe(leave?.key);
  });

  test('双向：房间里既有别人来她的直播间，也有她去别人的直播间；无关的不进来', async function(): Promise<void> {
    await loadLiveHistory(6001, 'acc_a'); // 打开甲的房间（测试环境没有 IndexedDB，读出来是空的）
    await loadLiveHistory(5002, 'acc_b'); // 打开乙的房间

    expect(applyLiveEvents({ serverTime: T0, retentionMs: 604_800_000, events: [visitEnter, goEnter, visitLeave, goEnd, unrelated] }, lookup)).toBe(5);

    const room6001: Array<LiveEvent> = getLiveState().byRoom[6001];
    const room5002: Array<LiveEvent> = getLiveState().byRoom[5002];

    expect(room6001.map((e: LiveEvent): string => `${ e.type }:${ e.accid }>${ e.hostOwnerId }`)).toEqual([
      'enter:acc_b>6001', 'enter:acc_a>6003', 'leave:acc_b>6001', 'leave:acc_a>6003'
    ]);
    expect(room5002.map((e: LiveEvent): string => `${ e.type }:${ e.hostOwnerId }`)).toEqual(['enter:6001', 'leave:6001']);
    expect(getLiveState().byRoom[6009]).toBeUndefined(); // 没打开的房间不放内存
    expect(getLiveState().service.available).toBe(true);
  });

  test('增量：游标记 serverTime，since 往回 5 分钟；回看窗口里重复的不会重复出现', async function(): Promise<void> {
    expect(getLiveEventsSince()).toBe(0);
    await loadLiveHistory(6001, 'acc_a');
    applyLiveEvents({ serverTime: T0, retentionMs: 1, events: [visitEnter, visitLeave] }, lookup);
    expect(getLiveEventsCursor()).toBe(T0);
    expect(getLiveEventsSince()).toBe(T0 - LIVE_EVENTS_OVERLAP_MS);

    applyLiveEvents({ serverTime: T0 + 30_000, retentionMs: 1, events: [visitLeave, goEnd] }, lookup);
    expect(getLiveState().byRoom[6001]).toHaveLength(3);
    expect(getLiveEventsCursor()).toBe(T0 + 30_000);
  });

  test('房间成员的云信账号后来才知道：账号到了再读一次，她去别人直播间的记录也能补上', async function(): Promise<void> {
    await loadLiveHistory(6001, undefined);
    applyLiveEvents({ serverTime: T0, retentionMs: 1, events: [raw({ accid: 'acc_q', name: '庚', liveId: 'L5', hostUserId: 6005, hostName: 'T-辛' })] });
    expect(getLiveState().byRoom[6001]).toEqual([]);

    // 访客 ownerId 能映射上时，即使不知道账号也能归到她的房间
    expect(liveEventInRoom(normalizeLiveEvent(goEnter, lookup)!, 6001, undefined)).toBe(true);
    expect(liveEventInRoom(normalizeLiveEvent(goEnter)!, 6001, undefined)).toBe(false);
    expect(liveEventInRoom(normalizeLiveEvent(goEnter)!, 6001, 'acc_a')).toBe(true);

    await loadLiveHistory(6001, 'acc_a');
    applyLiveEvents({ serverTime: T0 + 1, retentionMs: 1, events: [goEnter] });
    expect(getLiveState().byRoom[6001].map((e: LiveEvent): number | undefined => e.hostOwnerId)).toEqual([6003]);
  });

  test('文案：别人来她的直播间 / 她去别人的直播间 / 一直看到下播；主播名去掉团名前缀', function(): void {
    const e: (r: LiveServerEvent) => LiveEvent = (r: LiveServerEvent): LiveEvent => normalizeLiveEvent(r, lookup)!;

    expect(liveHostLabel(e(goEnter))).toBe('丙');
    expect(liveHostLabel(e(goEnter), '丙丙')).toBe('丙丙');
    expect(liveEventText(e(visitEnter), 6001, '甲', '甲')).toBe('乙 来了她的直播间');
    expect(liveEventText(e(visitLeave), 6001, '甲', '甲')).toBe('乙 离开她的直播间 · 停留 4 分钟');
    expect(liveEventText(e(raw({ ...visitLeave, reason: 'live_end', durationMs: 30_000 })), 6001, '甲', '甲')).toBe('乙 一直看到她下播 · 停留不到 1 分钟');
    expect(liveEventText(e(goEnter), 6001, '甲', '丙')).toBe('甲 去了 丙 的直播间');
    expect(liveEventText(e(goEnd), 6001, '甲', '丙')).toBe('甲 一直看到 丙 下播 · 停留 1 小时 5 分钟');
    expect(liveEventText(e(raw({ ...goEnd, reason: 'left', durationMs: 7_200_000 })), 6001, '甲', '丙')).toBe('甲 离开 丙 的直播间 · 停留 2 小时');
  });

  test('mergeChatTimeline 把直播进出穿插进消息：同一时间进在消息前、出在消息后；默认不早于最早一条消息', function(): void {
    const events: Array<LiveEvent> = [visitEnter, goEnter, visitLeave].map((r: LiveServerEvent): LiveEvent => normalizeLiveEvent(r, lookup)!);
    const messages: Array<RoomMessageItem> = [msg('m1', T0 - 300_000), msg('m2', T0 - 60_000), msg('m3', T0)];
    const label: (x: ChatTimelineItem) => string = (x: ChatTimelineItem): string => (x.kind === 'live' ? `${ x.event.type }` : x.kind === 'presence' ? x.event.kind : x.key);

    expect(mergeChatTimeline(messages, [{ ownerId: 6001, time: T0 - 100_000, kind: 'offline' }], false, events).map(label))
      .toEqual(['enter', 'm1', 'enter', 'offline', 'm2', 'leave', 'm3']);
    expect(mergeChatTimeline(messages.slice(1), [], false, events).map(label)).toEqual(['m2', 'leave', 'm3']);
    expect(mergeChatTimeline(messages.slice(1), [], true, events).map(label)).toEqual(['enter', 'enter', 'm2', 'leave', 'm3']);
  });
});

describe('liveWatcher + fetchLive*（本机假服务）', function(): void {
  let server: http.Server;
  let config: ServerClientConfig;

  type Seen = { method: string; url: string; auth?: string };
  const seen: Array<Seen> = [];
  let eventsBody: LiveEventsResponse = { serverTime: T0, retentionMs: 604_800_000, events: [visitEnter] };

  beforeAll(async function(): Promise<void> {
    server = http.createServer((req: http.IncomingMessage, res: http.ServerResponse): void => {
      seen.push({ method: req.method ?? '', url: req.url ?? '', auth: req.headers.authorization });

      if (req.headers.authorization !== 'Bearer test-key') {
        res.writeHead(401).end('{"error":"unauthorized"}');

        return;
      }

      const url: URL = new URL(req.url ?? '/', 'http://localhost');
      let body: unknown;

      if (url.pathname === '/live/now') body = { serverTime: T0, listOk: true, lives: [], watching: [] };
      else if (url.pathname === '/live/events') body = eventsBody;

      if (body === undefined) {
        res.writeHead(404).end();

        return;
      }

      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(body));
    });
    await new Promise<void>((resolve: () => void): void => {
      server.listen(0, '127.0.0.1', resolve);
    });

    const port: number = (server.address() as { port: number }).port;

    config = { baseUrl: `http://127.0.0.1:${ port }`, apiKey: 'test-key' };
  });

  afterAll(async function(): Promise<void> {
    await new Promise<void>((resolve: () => void): void => {
      server.close((): void => resolve());
    });
  });

  beforeEach(function(): void {
    resetLiveStoreForTest();
    resetLiveWatcherForTest();
    seen.length = 0;
    eventsBody = { serverTime: T0, retentionMs: 604_800_000, events: [visitEnter] };
  });

  test('fetchLiveNow / fetchLiveEvents 只发 GET、带密钥和查询参数', async function(): Promise<void> {
    await fetchLiveNow({ userId: 'u_1', config });
    await fetchLiveEvents({ since: 123.9, userId: 'u_1', accid: 'acc_a', limit: 50, config });

    expect(seen.map((s: Seen): string => `${ s.method } ${ s.url }`)).toEqual([
      'GET /live/now?userId=u_1',
      'GET /live/events?since=123&userId=u_1&accid=acc_a&limit=50'
    ]);
    expect(seen.every((s: Seen): boolean => s.auth === 'Bearer test-key')).toBe(true);
  });

  test('pollLiveOnce：不带 userId 拉全部成员；第一次 since=0，之后往回 5 分钟；失败标不可用', async function(): Promise<void> {
    const deps: Parameters<typeof pollLiveOnce>[0] = { getLookup: (): PresenceFallbackLookup => lookup };

    await loadLiveHistory(6001, 'acc_a');
    expect(await pollLiveOnce(deps, config)).toBe(true);
    expect(await pollLiveOnce(deps, config)).toBe(true);
    expect(seen.map((s: Seen): string => s.url)).toEqual(['/live/events?since=0', `/live/events?since=${ T0 - LIVE_EVENTS_OVERLAP_MS }`]);
    expect(getLiveState().byRoom[6001]).toHaveLength(1);

    expect(await pollLiveOnce(deps, { ...config, apiKey: 'wrong' })).toBe(false);
    expect(getLiveState().service).toMatchObject({ available: false });
    expect(getLiveState().service.error).toMatch(/401/);
    expect(getLiveState().byRoom[6001]).toHaveLength(1);
    expect(seen.every((s: Seen): boolean => s.method === 'GET')).toBe(true);
  });
});
