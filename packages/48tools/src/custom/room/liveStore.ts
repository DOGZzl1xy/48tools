import { useSyncExternalStore } from 'react';
import { readJson, writeJson } from '../common/util';
import { readLiveCache, writeLiveEvents } from './liveCache';
import type { LiveEventsResponse, LiveServerEvent } from './presenceApi';
import type { PresenceFallbackLookup } from './presenceStore';

/**
 * 直播间进出记录（来自上下线服务的 GET /live/events），穿插进聊天记录，两个方向：
 *   - 别的成员来了她的直播间 / 离开（event.hostOwnerId === 房间成员）
 *   - 她去了别的成员的直播间 / 离开（event.accid === 房间成员的云信账号）
 * 和上下线记录一样只做展示：不算未读、不挂「以下是新消息」分隔线。
 * 记录存本地 IndexedDB（./liveCache），进房间时读这个房间的两类记录；新拉到的记录写缓存，并补进已打开的房间。
 */
export interface LiveEvent {
  key: string;
  time: number;
  type: 'enter' | 'leave';
  accid: string;             // 访客（进出直播间的成员）的云信账号
  ownerId?: number;          // 访客的 ownerId（映射不到就没有）
  name: string;              // 访客名字
  liveId: string;
  hostOwnerId: number;       // 主播的 ownerId
  hostName: string;          // 接口给的主播名，形如「SNH48-某某」
  liveType: number;          // 1 = 视频，2 = 电台
  enter: number;             // 这一次进房时间
  durationMs?: number;       // leave 才有：停留时长
  reason?: string;           // leave 才有：left = 自己离开，live_end = 主播下播时还在
  estimated: boolean;        // 服务重启跨过的那一段，时间是估的
}

export interface LiveServiceState {
  configured: boolean;
  available: boolean;        // 最近一次拉 /live/events 成功
  error?: string;
}

export interface LiveState {
  service: LiveServiceState;
  byRoom: Record<number, Array<LiveEvent>>;
  loaded: Record<number, boolean>;
}

const CURSOR_KEY: string = 'ROOM_LIVE_EVENTS_CURSOR';

/* 增量拉取往回多看的时间：离开事件取「第一次不在 / 最后一次看到」的时刻，要过一两分钟才写出来 */
export const LIVE_EVENTS_OVERLAP_MS: number = 5 * 60_000;

const listeners: Set<() => void> = new Set();
const roomAccids: Map<number, string | undefined> = new Map(); // 已打开的房间 → 她的云信账号
const loadingRooms: Set<number> = new Set();

function initialState(): LiveState {
  return { service: { configured: false, available: false }, byRoom: {}, loaded: {} };
}

function loadCursor(): number {
  if (typeof localStorage === 'undefined') return 0;

  const saved: unknown = readJson<unknown>(CURSOR_KEY, 0);

  return typeof saved === 'number' && Number.isFinite(saved) && saved > 0 ? saved : 0;
}

let eventsCursor: number = loadCursor();
let state: LiveState = initialState();

function saveCursor(value: number): void {
  if (typeof localStorage === 'undefined') return;

  writeJson(CURSOR_KEY, value);
}

function emit(): void {
  for (const listener of listeners) listener();
}

function setState(patch: Partial<LiveState>): void {
  state = { ...state, ...patch };
  emit();
}

function finiteNumber(value: unknown): number | undefined {
  const n: number = Number(value);

  return value !== null && value !== undefined && value !== '' && Number.isFinite(n) ? n : undefined;
}

function mergeByKey(existing: Array<LiveEvent>, incoming: Array<LiveEvent>): Array<LiveEvent> {
  const byKey: Map<string, LiveEvent> = new Map();

  for (const event of existing) byKey.set(event.key, event);

  for (const event of incoming) byKey.set(event.key, event);

  return [...byKey.values()].sort((a: LiveEvent, b: LiveEvent): number => a.time - b.time);
}

/* 这条记录该不该出现在某个房间里：她是主播，或者她是访客 */
export function liveEventInRoom(event: LiveEvent, ownerId: number, accid: string | undefined): boolean {
  return event.hostOwnerId === ownerId || (accid !== undefined && event.accid === accid) || event.ownerId === ownerId;
}

export function getLiveState(): LiveState {
  return state;
}

export function useLiveState(): LiveState {
  return useSyncExternalStore((listener: () => void): (() => void) => {
    listeners.add(listener);

    return (): void => {
      listeners.delete(listener);
    };
  }, getLiveState);
}

export function setLiveServiceConfigured(configured: boolean): void {
  if (state.service.configured === configured) return;

  setState({ service: { ...state.service, configured } });
}

export function markLiveServiceDown(error: string): void {
  setState({ service: { ...state.service, configured: true, available: false, error } });
}

export function getLiveEventsCursor(): number {
  return eventsCursor;
}

/* 下一次拉 /live/events 的 since：没拉过 = 0（服务端只留 7 天，量不大，全拿）；拉过 = 上次 serverTime 往回 5 分钟 */
export function getLiveEventsSince(): number {
  return eventsCursor > 0 ? Math.max(0, eventsCursor - LIVE_EVENTS_OVERLAP_MS) : 0;
}

export function liveEventKey(raw: Pick<LiveEvent, 'accid' | 'liveId' | 'type' | 'enter'>): string {
  return `live:${ raw.accid }:${ raw.liveId }:${ raw.type }:${ raw.enter }`;
}

export function normalizeLiveEvent(raw: LiveServerEvent, lookup?: PresenceFallbackLookup): LiveEvent | undefined {
  const time: number | undefined = finiteNumber(raw?.t);
  const hostOwnerId: number | undefined = finiteNumber(raw?.hostUserId);

  if (time === undefined || time <= 0 || hostOwnerId === undefined || !raw.accid || !raw.liveId) return undefined;

  if (raw.type !== 'enter' && raw.type !== 'leave') return undefined;

  const enter: number = finiteNumber(raw.enter) ?? time;
  const name: string = String(raw.name ?? '');
  const liveId: string = String(raw.liveId);
  const ownerId: number | undefined = lookup?.byAccid?.get(raw.accid) ?? (name ? lookup?.byName?.get(name) : undefined);

  return {
    key: liveEventKey({ accid: raw.accid, liveId, type: raw.type, enter }),
    time,
    type: raw.type,
    accid: raw.accid,
    ownerId,
    name,
    liveId,
    hostOwnerId,
    hostName: String(raw.hostName ?? ''),
    liveType: finiteNumber(raw.liveType) ?? 1,
    enter,
    durationMs: raw.type === 'leave' ? finiteNumber(raw.durationMs) : undefined,
    reason: raw.type === 'leave' && raw.reason ? String(raw.reason) : undefined,
    estimated: raw.estimated === true
  };
}

/**
 * 消费 GET /live/events（升序）：写本地缓存（同 key 覆盖），补进已打开的房间（按 key 去重），游标记这次的 serverTime。
 * 返回这次解析成功的条数（含回看窗口里重复的）。
 */
export function applyLiveEvents(response: LiveEventsResponse, lookup?: PresenceFallbackLookup): number {
  const events: Array<LiveEvent> = [];

  for (const raw of response?.events ?? []) {
    const event: LiveEvent | undefined = normalizeLiveEvent(raw, lookup);

    if (event) events.push(event);
  }

  const serverTime: number | undefined = finiteNumber(response?.serverTime);

  if (serverTime !== undefined && serverTime > eventsCursor) {
    eventsCursor = serverTime;
    saveCursor(serverTime);
  }

  const service: LiveServiceState = { configured: true, available: true, error: undefined };

  if (events.length === 0) {
    if (!state.service.available || state.service.error) setState({ service });

    return 0;
  }

  void writeLiveEvents(events);

  let byRoom: Record<number, Array<LiveEvent>> = state.byRoom;

  for (const [ownerId, accid] of roomAccids) {
    const matched: Array<LiveEvent> = events.filter((event: LiveEvent): boolean => liveEventInRoom(event, ownerId, accid));

    if (matched.length === 0) continue;

    if (byRoom === state.byRoom) byRoom = { ...state.byRoom };

    byRoom[ownerId] = mergeByKey(byRoom[ownerId] ?? [], matched);
  }

  setState({ service, byRoom });

  return events.length;
}

/* 进房间时读本地缓存里这个房间的两类记录（同一个房间、同一个账号只读一次；账号后来才知道时再读一次） */
export async function loadLiveHistory(ownerId: number, accid: string | undefined): Promise<void> {
  const known: boolean = roomAccids.has(ownerId);

  if ((known && roomAccids.get(ownerId) === accid && state.loaded[ownerId]) || loadingRooms.has(ownerId)) return;

  roomAccids.set(ownerId, accid);
  loadingRooms.add(ownerId);

  try {
    const cached: Array<LiveEvent> = await readLiveCache(ownerId, accid);

    setState({
      byRoom: { ...state.byRoom, [ownerId]: mergeByKey(cached, state.byRoom[ownerId] ?? []) },
      loaded: { ...state.loaded, [ownerId]: true }
    });
  } finally {
    loadingRooms.delete(ownerId);
  }
}

/* 主播显示名：成员表里有就用成员表的名字，没有就把「SNH48-」这样的团名前缀去掉 */
export function liveHostLabel(event: LiveEvent, directoryName?: string): string {
  if (directoryName) return directoryName;

  return event.hostName.replace(/^[A-Za-z0-9]+-/, '') || event.hostName;
}

function formatStay(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return '';

  const minutes: number = Math.floor(ms / 60_000);

  if (minutes < 1) return ' · 停留不到 1 分钟';

  if (minutes < 60) return ` · 停留 ${ minutes } 分钟`;

  const hours: number = Math.floor(minutes / 60);
  const rem: number = minutes % 60;

  return ` · 停留 ${ hours } 小时${ rem > 0 ? ` ${ rem } 分钟` : '' }`;
}

/**
 * 聊天记录里这一行写什么（roomOwnerId / roomName 是正在看的这个房间的成员）：
 *   - 别人来她的直播间：「乙 来了她的直播间」「乙 离开她的直播间 · 停留 12 分钟」「乙 一直看到她下播 · 停留 40 分钟」
 *   - 她去别人的直播间：「甲 去了 丙 的直播间」「甲 离开 丙 的直播间 · 停留 5 分钟」「甲 一直看到 丙 下播 · 停留 1 小时」
 */
export function liveEventText(event: LiveEvent, roomOwnerId: number, roomName: string, hostLabel: string): string {
  const stay: string = event.type === 'leave' ? formatStay(event.durationMs) : '';

  if (event.hostOwnerId === roomOwnerId) {
    if (event.type === 'enter') return `${ event.name } 来了她的直播间`;

    return event.reason === 'live_end' ? `${ event.name } 一直看到她下播${ stay }` : `${ event.name } 离开她的直播间${ stay }`;
  }

  if (event.type === 'enter') return `${ roomName } 去了 ${ hostLabel } 的直播间`;

  return event.reason === 'live_end' ? `${ roomName } 一直看到 ${ hostLabel } 下播${ stay }` : `${ roomName } 离开 ${ hostLabel } 的直播间${ stay }`;
}

/* 测试用 */
export function resetLiveStoreForTest(): void {
  eventsCursor = 0;
  state = initialState();
  roomAccids.clear();
  loadingRooms.clear();
  listeners.clear();
}
