import { useSyncExternalStore } from 'react';
import {
  readPresenceCache,
  writePresenceEvent,
  writePresenceEvents,
  clearPresenceCache,
  type PresenceEvent,
  type PresenceKind
} from './presenceCache';
import { readJson, writeJson } from '../common/util';
import { roomClock, type RoomClock } from './roomTime';
import type { RoomMessageItem } from './roomStore';
import type { ListPendingMember, PresenceEventsResponse, PresenceResponse } from './presenceApi';
import type { LiveEvent } from './liveStore';

export type { PresenceEvent, PresenceKind } from './presenceCache';

/**
 * 成员在线状态与上下线时间线记录（供成员栏、首页关注列表、聊天记录使用）。
 *
 * 三态展示规则：
 *   - online：服务端明确在线且未过期（头像右下角显示主题色圆点）
 *   - offline：服务端明确离线且未过期（头像右下角显示灰色圆点）
 *   - unknown：stale=true、link.connected=false、since=null 或服务不可用（灰色圆点 + 问号，不误标为离线，不写假下线）
 *
 * 隔离约束：
 *   - 与未读统计（./unreadStore）完全隔离，上下线记录不会触发未读数字、「以下是新消息」分隔线或「有新消息」提示
 *   - 直接用服务端返回的 ownerId 映射回本地成员，客户端不需要维护 accid 映射
 */
export type PresenceStatus = 'online' | 'offline' | 'unknown';

export interface MemberPresence {
  status: PresenceStatus;
  online: boolean;
  stale: boolean;
  since?: number;
  updatedAt: number;
  serverTime?: number;
  changedAt?: number;
  lastSeenAt?: number;            // 服务端最后一次心跳时间
  source?: string;                // 最后一次心跳来源：reconnect | speak | live-host | live-watch
  accid?: string;                 // 服务端给的她的云信账号（成员表里没有账号时，直播间进出靠它对上人）
}

export interface PresenceServiceState {
  configured: boolean;
  connected: boolean;
  lastPollAt?: number;
  error?: string;
}

export interface PresenceState {
  service: PresenceServiceState;
  byOwner: Record<number, MemberPresence>;
  events: Record<number, Array<PresenceEvent>>;
  loaded: Record<number, boolean>;
  unresolved: Record<number, string>; // POST /list 返回的 pending 成员（暂未解析出 accid，服务端会自动重试）
}

export type ChatTimelineItem =
  | { kind: 'message'; key: string; time: number; item: RoomMessageItem }
  | { kind: 'presence'; key: string; time: number; event: PresenceEvent }
  | { kind: 'live'; key: string; time: number; event: LiveEvent };

interface ConfirmedRecord {
  status: 'online' | 'offline';
  since?: number;
}

const LAST_CONFIRMED_KEY: string = 'ROOM_PRESENCE_LAST';
const EVENTS_CURSOR_KEY: string = 'ROOM_PRESENCE_EVENTS_CURSOR';
const DEDUPE_WINDOW_MS: number = 5_000;

/**
 * 增量拉 /events 时往回多看的时间：服务端下线事件的时间取「最后一次心跳」，要等 8 分钟（onlineHoldMs）没心跳才写出来，
 * 所以写出来时它的 t 已经比当时的 serverTime 早最多 8 分钟多。用 since=上次 serverTime 会漏掉这种事件，回看 10 分钟，重复的按时间去重。
 */
export const PRESENCE_EVENTS_OVERLAP_MS: number = 10 * 60_000;

const listeners: Set<() => void> = new Set();
const loadingOwners: Set<number> = new Set();

function loadLastConfirmed(): Record<number, ConfirmedRecord> {
  if (typeof localStorage === 'undefined') return {};

  const saved: unknown = readJson<unknown>(LAST_CONFIRMED_KEY, null);

  if (!saved || typeof saved !== 'object') return {};

  const out: Record<number, ConfirmedRecord> = {};

  for (const [k, v] of Object.entries(saved as Record<string, unknown>)) {
    const id: number = Number(k);

    if (!Number.isFinite(id) || !v || typeof v !== 'object') continue;

    const rec: Partial<ConfirmedRecord> = v as Partial<ConfirmedRecord>;

    if (rec.status === 'online' || rec.status === 'offline') {
      out[id] = { status: rec.status, since: typeof rec.since === 'number' ? rec.since : undefined };
    }
  }

  return out;
}

function saveLastConfirmed(next: Record<number, ConfirmedRecord>): void {
  if (typeof localStorage === 'undefined') return;

  writeJson(LAST_CONFIRMED_KEY, next);
}

function loadEventsCursors(): Record<string, number> {
  if (typeof localStorage === 'undefined') return {};

  const saved: unknown = readJson<unknown>(EVENTS_CURSOR_KEY, null);

  if (typeof saved === 'number' && Number.isFinite(saved) && saved > 0) return { default: saved };

  if (!saved || typeof saved !== 'object') return {};

  const out: Record<string, number> = {};

  for (const [k, v] of Object.entries(saved as Record<string, unknown>)) {
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) out[k] = v;
  }

  return out;
}

function saveEventsCursors(cursors: Record<string, number>): void {
  if (typeof localStorage === 'undefined') return;

  writeJson(EVENTS_CURSOR_KEY, cursors);
}

let lastConfirmed: Record<number, ConfirmedRecord> = loadLastConfirmed();
let eventsCursors: Record<string, number> = loadEventsCursors();
let state: PresenceState = {
  service: { configured: false, connected: false },
  byOwner: {},
  events: {},
  loaded: {},
  unresolved: {}
};

function emit(): void {
  for (const listener of listeners) listener();
}

function setState(patch: Partial<PresenceState>): void {
  state = { ...state, ...patch };
  emit();
}

export function getPresenceEventsCursor(userId: string = 'default'): number {
  return eventsCursors[userId] ?? 0;
}

/* 下一次增量拉 /events 用的 since：上次的 serverTime 往回看一段（见 PRESENCE_EVENTS_OVERLAP_MS）；第一次拉为 0 */
export function getPresenceEventsSince(userId: string = 'default'): number {
  const cursor: number = getPresenceEventsCursor(userId);

  return cursor > 0 ? Math.max(0, cursor - PRESENCE_EVENTS_OVERLAP_MS) : 0;
}

function finiteTime(value: unknown): number | undefined {
  const n: number = Number(value);

  return value !== null && value !== undefined && Number.isFinite(n) && n > 0 ? n : undefined;
}

export function presenceEventKey(event: PresenceEvent): string {
  return `presence:${ event.ownerId }:${ event.time }:${ event.kind }`;
}

/* 格式化持续时长（根据服务端 serverTime - since 计算，不受本机时钟偏差影响） */
export function formatPresenceDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '';

  const minutes: number = Math.floor(ms / 60_000);

  if (minutes < 1) return '不到 1 分钟';

  if (minutes < 60) return `${ minutes } 分钟`;

  const hours: number = Math.floor(minutes / 60);
  const rem: number = minutes % 60;

  return rem > 0 ? `${ hours } 小时 ${ rem } 分钟` : `${ hours } 小时`;
}

/* 头像圆点的悬停提示文字：只有「在线 / 离线 / 状态未知」三种说法，不带时间 */
export function presenceLabel(presence: MemberPresence | undefined): string {
  if (presence?.status === 'online') return '在线';

  if (presence?.status === 'offline') return '离线';

  return '状态未知';
}

/* 上次在线是什么时候：今天的只写几点，昨天的写「昨天 21:16」，更早的带上日期（跨年再带上年份） */
export function formatLastSeen(time: number, now: number, zone?: string): string {
  const then: RoomClock = roomClock(time, zone);
  const today: RoomClock = roomClock(now, zone);

  if (!then.time || !today.date) return '';

  if (then.date === today.date) return then.time;

  if (then.date === roomClock(now - 86_400_000, zone).date) return `昨天 ${ then.time }`;

  return then.date.slice(0, 4) === today.date.slice(0, 4)
    ? `${ then.date.slice(5) } ${ then.time }`
    : `${ then.date } ${ then.time }`;
}

/**
 * 房间标题里的状态：
 *   - 在线：「已在线多久」（按服务端的时间算，不写几点上线）
 *   - 离线：「离线 · 上次在线 21:16」（她下线的时间，也就是服务端记的这次离线从什么时候开始）
 *   - 未知：只写「状态未知」
 */
export function presenceHeadline(presence: MemberPresence | undefined, zone?: string): string {
  const label: string = presenceLabel(presence);

  if (!presence || presence.status === 'unknown') return label;

  const since: number | undefined = presence.since ?? presence.changedAt;

  if (since === undefined || !Number.isFinite(since) || since <= 0) return label;

  if (presence.status === 'offline') {
    const lastSeen: string = formatLastSeen(since, presence.serverTime ?? Date.now(), zone);

    return lastSeen ? `${ label } · 上次在线 ${ lastSeen }` : label;
  }

  if (presence.serverTime === undefined) return label;

  const duration: string = formatPresenceDuration(Math.max(0, presence.serverTime - since));

  return duration ? `已在线 ${ duration }` : label;
}

/* 状态说明（供聊天页标题栏悬停显示「为什么是未知 / 暂未解析」） */
export function presenceReason(
  presence: MemberPresence | undefined,
  service?: PresenceServiceState,
  unresolved?: boolean | string
): string | undefined {
  if (presence && presence.status !== 'unknown') return undefined;

  if (unresolved) return '还查不到她的账号信息，暂时看不到她的在线状态，过一会儿会自动再试';

  if (service && !service.configured) return '还没有配置在线状态服务';

  if (service && !service.connected) return '在线状态服务暂时没有连上，连上后会自动恢复';

  return '还没有拿到她的状态，稍等一会儿';
}

export function setPresencePending(pending: Array<ListPendingMember>): void {
  const next: Record<number, string> = {};

  for (const item of pending) {
    if (Number.isFinite(item.ownerId) && item.ownerId > 0) {
      next[item.ownerId] = item.reason || '服务端暂未解析到该成员，将自动重试';
    }
  }

  setState({ unresolved: next });
}

/* 合并两组上下线记录并去重，结果按时间从旧到新 */
function mergeEvents(existing: Array<PresenceEvent>, incoming: Array<PresenceEvent>): Array<PresenceEvent> {
  const byTime: Map<number, PresenceEvent> = new Map();

  for (const event of existing) byTime.set(event.time, event);

  for (const event of incoming) byTime.set(event.time, event);

  return [...byTime.values()].sort((a: PresenceEvent, b: PresenceEvent): number => a.time - b.time);
}

export function getPresenceState(): PresenceState {
  return state;
}

export function usePresenceState(): PresenceState {
  return useSyncExternalStore((listener: () => void): (() => void) => {
    listeners.add(listener);

    return (): void => {
      listeners.delete(listener);
    };
  }, getPresenceState);
}

/* 读取某个成员缓存在本机的上下线记录（进入房间时调用，多次调用只会读一次） */
export async function loadPresenceHistory(ownerId: number): Promise<void> {
  if (state.loaded[ownerId] || loadingOwners.has(ownerId)) return;

  loadingOwners.add(ownerId);

  try {
    const cached: Array<PresenceEvent> = await readPresenceCache(ownerId);
    const merged: Array<PresenceEvent> = mergeEvents(cached, state.events[ownerId] ?? []);
    const lastEvent: PresenceEvent | undefined = merged[merged.length - 1];
    const current: MemberPresence | undefined = state.byOwner[ownerId];
    const nextByOwner: Record<number, MemberPresence> = current && current.changedAt === undefined && lastEvent
      ? { ...state.byOwner, [ownerId]: { ...current, changedAt: lastEvent.time } }
      : state.byOwner;

    setState({
      byOwner: nextByOwner,
      events: { ...state.events, [ownerId]: merged },
      loaded: { ...state.loaded, [ownerId]: true }
    });
  } finally {
    loadingOwners.delete(ownerId);
  }
}

/* 写入一条上下线事件到内存和本地缓存（不改变未读状态） */
export function appendPresenceEvent(event: PresenceEvent): void {
  const prevList: Array<PresenceEvent> = state.events[event.ownerId] ?? [];
  const last: PresenceEvent | undefined = prevList[prevList.length - 1];

  if (last && last.kind === event.kind && Math.abs(event.time - last.time) <= DEDUPE_WINDOW_MS) return;

  const nextList: Array<PresenceEvent> = mergeEvents(prevList, [event]);

  setState({ events: { ...state.events, [event.ownerId]: nextList } });
  void writePresenceEvent(event);
}

export function setPresenceServiceConfigured(configured: boolean): void {
  if (state.service.configured === configured) return;

  setState({ service: { ...state.service, configured } });
}

/* 服务断连或请求失败：把已有成员统一标为「未知」，绝不写入虚假下线记录 */
export function markPresenceServiceDown(error: string): void {
  const nextByOwner: Record<number, MemberPresence> = {};

  for (const [k, cur] of Object.entries(state.byOwner)) {
    nextByOwner[Number(k)] = { ...cur, status: 'unknown', online: false, stale: true };
  }

  setState({
    service: { ...state.service, configured: true, connected: false, error },
    byOwner: nextByOwner
  });
}

export interface PresenceFallbackLookup {
  byAccid?: Map<string, number>;
  byName?: Map<string, number>;
}

function resolveOwnerId(
  rawOwnerId: number | null | undefined,
  accid: string | undefined,
  name: string | undefined,
  fallback?: PresenceFallbackLookup
): number | undefined {
  const direct: number = Number(rawOwnerId);

  if (Number.isFinite(direct) && direct > 0) return direct;

  if (accid && fallback?.byAccid?.has(accid)) return fallback.byAccid.get(accid);

  if (name && fallback?.byName?.has(name)) return fallback.byName.get(name);

  return undefined;
}

/**
 * 消费服务端 GET /presence?userId=... 的完整响应（直接按 ownerId 映射；旧数据缺 ownerId 时按内存表兜底）。
 * 服务端是心跳模型：重连 / 发言 / 自己直播 / 看别人直播都会刷新 lastSeenAt，8 分钟没心跳才判下线，下线时间 = 最后一次心跳。
 *   - link.connected === false（在线列表连接断了）→ 所有人 'unknown'，不管单个成员的 online/stale 怎么写
 *   - member.stale === true 或 member.since === null → 'unknown'（灰色空心圈，不当成离线，不写假下线）
 *   - 否则 status='online'|'offline'，仅当与上次确认状态发生切换时写入本地时间线缓存
 */
export function applyServerPresence(response: PresenceResponse, fallback?: PresenceFallbackLookup): void {
  const linkConnected: boolean = Boolean(response.link?.connected);
  const serverTime: number = Number(response.serverTime) || Date.now();
  const nextByOwner: Record<number, MemberPresence> = {};
  let nextEvents: Record<number, Array<PresenceEvent>> = state.events;
  let confirmedChanged: boolean = false;
  const nextConfirmed: Record<number, ConfirmedRecord> = { ...lastConfirmed };

  for (const item of response.members ?? []) {
    const ownerId: number | undefined = resolveOwnerId(item.ownerId, item.accid, item.name, fallback);

    if (ownerId === undefined) continue;

    const prev: MemberPresence | undefined = state.byOwner[ownerId];
    const isUnknown: boolean = !linkConnected || Boolean(item.stale) || item.since === null || item.since === undefined;
    const lastSeenAt: number | undefined = finiteTime(item.lastSeenAt) ?? prev?.lastSeenAt;
    const source: string | undefined = typeof item.source === 'string' && item.source ? item.source : prev?.source;
    const accid: string | undefined = typeof item.accid === 'string' && item.accid ? item.accid : prev?.accid;

    if (isUnknown) {
      nextByOwner[ownerId] = {
        status: 'unknown',
        online: false,
        stale: true,
        since: prev?.since,
        updatedAt: serverTime,
        serverTime,
        changedAt: prev?.changedAt,
        lastSeenAt,
        source,
        accid
      };
      continue;
    }

    const nextStatus: 'online' | 'offline' = item.online ? 'online' : 'offline';
    const since: number = Number(item.since);
    const prevConfirmed: ConfirmedRecord | undefined = nextConfirmed[ownerId];

    // 只有之前已有确认态、且状态确实发生了切换时才写入时间线记录
    if (prevConfirmed && prevConfirmed.status !== nextStatus) {
      const eventTime: number = Number.isFinite(since) && since > 0 ? since : serverTime;
      const prevList: Array<PresenceEvent> = nextEvents[ownerId] ?? [];
      const last: PresenceEvent | undefined = prevList[prevList.length - 1];
      const duplicate: boolean = Boolean(last && last.kind === nextStatus && Math.abs(eventTime - last.time) <= DEDUPE_WINDOW_MS);

      if (!duplicate) {
        const event: PresenceEvent = { ownerId, time: eventTime, kind: nextStatus };

        nextEvents = { ...nextEvents, [ownerId]: mergeEvents(prevList, [event]) };
        void writePresenceEvent(event);
      }
    }

    if (!prevConfirmed || prevConfirmed.status !== nextStatus || prevConfirmed.since !== since) {
      nextConfirmed[ownerId] = { status: nextStatus, since };
      confirmedChanged = true;
    }

    nextByOwner[ownerId] = {
      status: nextStatus,
      online: nextStatus === 'online',
      stale: false,
      since,
      updatedAt: serverTime,
      serverTime,
      changedAt: since,
      lastSeenAt,
      source,
      accid
    };
  }

  // 云信链路断开时，已跟踪但本次响应没带回来的旧条目也保留为「未知」
  if (!linkConnected) {
    for (const [k, cur] of Object.entries(state.byOwner)) {
      const id: number = Number(k);

      if (!nextByOwner[id]) {
        nextByOwner[id] = { ...cur, status: 'unknown', online: false, stale: true, serverTime };
      }
    }
  }

  if (confirmedChanged) {
    lastConfirmed = nextConfirmed;
    saveLastConfirmed(nextConfirmed);
  }

  setState({
    service: {
      configured: true,
      connected: linkConnected,
      lastPollAt: response.link?.lastPollAt ?? serverTime,
      error: undefined
    },
    byOwner: nextByOwner,
    events: nextEvents
  });
}

/**
 * 消费服务端 GET /events?since=...&userId=... 的历史上下线事件（直接按 ownerId 映射，按 t 升序），
 * 用于补齐程序关闭/电脑休眠/断网期间的空档；游标保存为「上次最大 t」，完全不影响未读数。
 */
export function applyServerEvents(
  response: PresenceEventsResponse,
  userId: string = 'default',
  fallback?: PresenceFallbackLookup
): number {
  const incomingByOwner: Map<number, Array<PresenceEvent>> = new Map();
  const prevCursor: number = eventsCursors[userId] ?? 0;
  let maxEventTime: number = 0;

  for (const raw of response.events ?? []) {
    const time: number = Number(raw.t);

    if (!Number.isFinite(time) || time <= 0) continue;

    if (time > maxEventTime) maxEventTime = time;

    const ownerId: number | undefined = resolveOwnerId(raw.ownerId, raw.accid, raw.name, fallback);

    if (ownerId === undefined) continue;

    const list: Array<PresenceEvent> = incomingByOwner.get(ownerId) ?? [];

    list.push({ ownerId, time, kind: raw.online ? 'online' : 'offline' });
    incomingByOwner.set(ownerId, list);
  }

  let nextEvents: Record<number, Array<PresenceEvent>> = state.events;
  const toPersist: Array<PresenceEvent> = [];

  for (const [ownerId, batch] of incomingByOwner) {
    const existing: Array<PresenceEvent> = nextEvents[ownerId] ?? [];
    const accepted: Array<PresenceEvent> = [];
    let merged: Array<PresenceEvent> = existing;

    for (const ev of batch) {
      const duplicate: boolean = merged.some(
        (cur: PresenceEvent): boolean => cur.time === ev.time
          || (cur.kind === ev.kind && Math.abs(cur.time - ev.time) <= DEDUPE_WINDOW_MS)
      );

      if (duplicate) continue;

      accepted.push(ev);
      merged = mergeEvents(merged, [ev]);
    }

    if (accepted.length > 0) {
      if (nextEvents === state.events) nextEvents = { ...state.events };

      nextEvents[ownerId] = merged;
      toPersist.push(...accepted);
    }
  }

  // 游标存这次的 serverTime（接口文档的做法），下次用 getPresenceEventsSince 往回多看一段；没有 serverTime 时退回到最大 t
  const serverTime: number | undefined = finiteTime(response.serverTime);
  const nextCursor: number = Math.max(prevCursor, serverTime ?? maxEventTime);

  if (nextCursor > prevCursor) {
    eventsCursors = { ...eventsCursors, [userId]: nextCursor };
    saveEventsCursors(eventsCursors);
  }

  if (toPersist.length > 0) {
    setState({ events: nextEvents });
    void writePresenceEvents(toPersist);
  }

  return toPersist.length;
}

/**
 * 手动更新单个成员的在线状态（单测或本地调试用）。
 */
export function updateMemberPresence(
  ownerId: number,
  online: boolean,
  time: number = Date.now(),
  options: { recordEvent?: boolean } = {}
): void {
  const prev: MemberPresence | undefined = state.byOwner[ownerId];
  const prevConfirmed: ConfirmedRecord | undefined = lastConfirmed[ownerId];
  const nextStatus: 'online' | 'offline' = online ? 'online' : 'offline';
  const transitioned: boolean = prevConfirmed !== undefined && prevConfirmed.status !== nextStatus;
  const shouldRecord: boolean = options.recordEvent ?? transitioned;

  let nextEvents: Record<number, Array<PresenceEvent>> = state.events;
  let changedAt: number | undefined = prev?.changedAt;

  if (shouldRecord) {
    const prevList: Array<PresenceEvent> = state.events[ownerId] ?? [];
    const last: PresenceEvent | undefined = prevList[prevList.length - 1];
    const duplicate: boolean = Boolean(last && last.kind === nextStatus && Math.abs(time - last.time) <= DEDUPE_WINDOW_MS);

    if (!duplicate) {
      const event: PresenceEvent = { ownerId, time, kind: nextStatus };

      nextEvents = { ...state.events, [ownerId]: mergeEvents(prevList, [event]) };
      changedAt = time;
      void writePresenceEvent(event);
    }
  }

  lastConfirmed = { ...lastConfirmed, [ownerId]: { status: nextStatus, since: changedAt } };
  setState({
    byOwner: {
      ...state.byOwner,
      [ownerId]: { status: nextStatus, online, stale: false, since: changedAt, updatedAt: time, changedAt }
    },
    events: nextEvents
  });
}

export async function clearMemberPresence(ownerId: number): Promise<void> {
  const nextByOwner: Record<number, MemberPresence> = { ...state.byOwner };
  const nextEvents: Record<number, Array<PresenceEvent>> = { ...state.events };
  const nextLoaded: Record<number, boolean> = { ...state.loaded };
  const nextConfirmed: Record<number, ConfirmedRecord> = { ...lastConfirmed };

  delete nextByOwner[ownerId];
  delete nextEvents[ownerId];
  delete nextLoaded[ownerId];
  delete nextConfirmed[ownerId];
  lastConfirmed = nextConfirmed;
  saveLastConfirmed(nextConfirmed);
  setState({ byOwner: nextByOwner, events: nextEvents, loaded: nextLoaded });
  await clearPresenceCache(ownerId);
}

/**
 * 把消息列表、缓存的上下线记录和直播间进出记录按时间穿插合并，结果从旧到新。
 * 默认只保留不早于「已加载的最早一条消息」的记录，避免历史记录堆在列表最前面；
 * 如果已经翻到最早的消息（includeBeforeOldest = true）或房间还没有消息，则全部显示。
 * 时间完全相同时：上线 / 进直播间排在消息前，下线 / 离开排在消息后。
 */
export function mergeChatTimeline(
  messages: Array<RoomMessageItem>,
  events: Array<PresenceEvent>,
  includeBeforeOldest: boolean = false,
  liveEvents: Array<LiveEvent> = []
): Array<ChatTimelineItem> {
  const toMessage: (item: RoomMessageItem) => ChatTimelineItem = (item: RoomMessageItem): ChatTimelineItem => ({
    kind: 'message',
    key: item.key,
    time: item.raw.msgTime,
    item
  });

  if (events.length === 0 && liveEvents.length === 0) return messages.map(toMessage);

  const oldestMsgTime: number | undefined = messages[0]?.raw.msgTime;
  const keep: (time: number) => boolean = (time: number): boolean => (
    oldestMsgTime === undefined || includeBeforeOldest || time >= oldestMsgTime
  );
  const side: Array<{ entry: ChatTimelineItem; first: boolean }> = [];

  for (const event of events) {
    if (keep(event.time)) {
      side.push({ entry: { kind: 'presence', key: presenceEventKey(event), time: event.time, event }, first: event.kind === 'online' });
    }
  }

  for (const event of liveEvents) {
    if (keep(event.time)) {
      side.push({ entry: { kind: 'live', key: event.key, time: event.time, event }, first: event.type === 'enter' });
    }
  }

  if (side.length === 0) return messages.map(toMessage);

  side.sort((a: { entry: ChatTimelineItem; first: boolean }, b: { entry: ChatTimelineItem; first: boolean }): number => a.entry.time - b.entry.time);

  const result: Array<ChatTimelineItem> = [];
  let i: number = 0;
  let j: number = 0;

  while (i < messages.length && j < side.length) {
    const msg: RoomMessageItem = messages[i];
    const ev: { entry: ChatTimelineItem; first: boolean } = side[j];
    const eventFirst: boolean = ev.entry.time < msg.raw.msgTime || (ev.entry.time === msg.raw.msgTime && ev.first);

    if (eventFirst) {
      result.push(ev.entry);
      j++;
    } else {
      result.push(toMessage(msg));
      i++;
    }
  }

  while (i < messages.length) result.push(toMessage(messages[i++]));

  while (j < side.length) result.push(side[j++].entry);

  return result;
}

/* 测试用 */
export function resetPresenceStoreForTest(): void {
  lastConfirmed = {};
  eventsCursors = {};
  state = {
    service: { configured: false, connected: false },
    byOwner: {},
    events: {},
    loaded: {},
    unresolved: {}
  };
  loadingOwners.clear();
  listeners.clear();
}
