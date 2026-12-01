import { useSyncExternalStore } from 'react';
import { readJson, writeJson } from '../common/util';
import {
  cleanIncident,
  mergeIncidents,
  pruneIncidents,
  type OpinionDetail,
  type OpinionHealth,
  type OpinionIncident,
  type OpinionListResponse
} from './opinionCore';

/**
 * 舆情监测在本机的状态（页面、侧边栏上的数字都从这里取）。
 *
 * 存在本机（localStorage 的 OPINION_STATE，重启后接着用）：
 *   - cursor：上次拉到哪了
 *   - incidents：拉到过的事件，按 id 整条覆盖；只留最近两周的
 *   - unread：提醒过、还没在页面上看过的事件（侧边栏上的数字）
 *   - minor：页面上要不要也显示没到提醒线的
 * 不存的：这次打开页面时算「新」的（fresh）、上次拉成没成、服务的状况、点开的那一件的详情。
 *
 * 怎么算看过：打开「舆情监测」页面，侧边栏的数字就清掉，这些事件在页面上标着「新」，离开页面后不再标。
 * 页面开着的时候来的提醒直接标「新」，不往侧边栏上加数字。
 */
export interface OpinionDetailEntry {
  loading: boolean;
  error?: string;
  data?: OpinionDetail;
  stale?: boolean; // 取完详情以后这件事又有了变化：正开着的马上重新取（没开着的，点开时本来就会现取）
}

export interface OpinionError {
  text: string;
  at: number;
  statusCode?: number;
}

export interface OpinionState {
  configured: boolean;                 // local/pocket48.json 里有没有配置服务（没配置时整个功能不启用）
  incidents: Array<OpinionIncident>;
  cursor?: number;
  unread: Array<number>;
  fresh: Array<number>;
  minor: boolean;
  polling: boolean;
  lastOkAt?: number;                   // 上次拉成功是什么时候（本机的时间）
  error?: OpinionError;                // 上次没拉成：为什么
  health?: OpinionHealth;
  openId?: number;                     // 页面上点开的是哪一件
  details: Record<number, OpinionDetailEntry>;
}

interface SavedState {
  cursor?: number;
  incidents?: Array<OpinionIncident>;
  unread?: Array<number>;
  minor?: boolean;
}

const SAVED_KEY: string = 'OPINION_STATE';
const QUICK_LEAVE_MS: number = 1_000; // 开发模式下页面会挂载两次（挂上、马上卸掉、再挂上）：这么快就离开的不算看完
const listeners: Set<() => void> = new Set();
let viewing: boolean = false;
let enteredAt: number = 0;

function readSaved(): SavedState {
  if (typeof localStorage === 'undefined') return {};

  const saved: unknown = readJson<unknown>(SAVED_KEY, null);

  return saved && typeof saved === 'object' ? saved as SavedState : {};
}

function initialState(saved: SavedState): OpinionState {
  const incidents: Array<OpinionIncident> = (Array.isArray(saved.incidents) ? saved.incidents : [])
    .filter((item: OpinionIncident): boolean => Boolean(item) && Number.isFinite(item.id))
    .map(cleanIncident);
  const ids: Set<number> = new Set(incidents.map((item: OpinionIncident): number => item.id));

  return {
    configured: false,
    incidents,
    cursor: typeof saved.cursor === 'number' && Number.isFinite(saved.cursor) ? saved.cursor : undefined,
    unread: (Array.isArray(saved.unread) ? saved.unread : []).filter((id: number): boolean => ids.has(id)),
    fresh: [],
    minor: saved.minor === true,
    polling: false,
    details: {}
  };
}

let state: OpinionState = initialState(readSaved());

function save(): void {
  if (typeof localStorage === 'undefined') return;

  const saved: SavedState = { cursor: state.cursor, incidents: state.incidents, unread: state.unread, minor: state.minor };

  writeJson(SAVED_KEY, saved);
}

function setState(patch: Partial<OpinionState>, persist: boolean = false): void {
  state = { ...state, ...patch };
  persist && save();

  for (const listener of listeners) listener();
}

export function getOpinionState(): OpinionState {
  return state;
}

export function useOpinionState(): OpinionState {
  return useSyncExternalStore((listener: () => void): (() => void) => {
    listeners.add(listener);

    return (): void => {
      listeners.delete(listener);
    };
  }, getOpinionState);
}

export function setOpinionConfigured(configured: boolean): void {
  if (state.configured !== configured) setState({ configured });
}

export function setOpinionPolling(polling: boolean): void {
  if (state.polling !== polling) setState({ polling });
}

function union(a: Array<number>, b: Array<number>): Array<number> {
  return [...new Set([...a, ...b])];
}

/**
 * 拉到一页：合进本机那份，记下新的 cursor，返回这一页里该提醒的事件。
 * 这一页里的事件要是点开看过详情，详情就过时了，标出来（正开着的马上重新取，别的下次点开再取）。
 */
export function applyOpinionPage(page: OpinionListResponse, now: number = Date.now()): Array<OpinionIncident> {
  const { incidents, alerts }: { incidents: Array<OpinionIncident>; alerts: Array<OpinionIncident> }
    = mergeIncidents(state.incidents, page.incidents);
  const kept: Array<OpinionIncident> = pruneIncidents(incidents, now);
  const keptIds: Set<number> = new Set(kept.map((item: OpinionIncident): number => item.id));
  const alertIds: Array<number> = alerts.map((item: OpinionIncident): number => item.id).filter((id: number): boolean => keptIds.has(id));
  let details: Record<number, OpinionDetailEntry> = state.details;

  for (const item of page.incidents ?? []) {
    const entry: OpinionDetailEntry | undefined = item ? details[item.id] : undefined;

    if (entry && !entry.stale) {
      if (details === state.details) details = { ...details };

      details[item.id] = { ...entry, stale: true };
    }
  }

  setState({
    incidents: kept,
    cursor: Number.isFinite(page.cursor) ? page.cursor : state.cursor,
    unread: (viewing ? state.unread : union(state.unread, alertIds)).filter((id: number): boolean => keptIds.has(id)),
    fresh: viewing ? union(state.fresh, alertIds) : state.fresh,
    details
  }, true);

  return alerts;
}

/* 这一轮拉成了 */
export function markOpinionOk(now: number = Date.now()): void {
  setState({ lastOkAt: now, error: undefined });
}

/* 这一轮没拉成：记下为什么，页面上显示出来（已经有的事件照常显示） */
export function markOpinionError(text: string, statusCode?: number, now: number = Date.now()): void {
  setState({ error: { text, at: now, statusCode } });
}

export function setOpinionHealth(health: OpinionHealth | undefined): void {
  setState({ health });
}

/* 页面上要不要也显示没到提醒线的 */
export function setOpinionMinor(minor: boolean): void {
  setState({ minor }, true);
}

/* 打开了「舆情监测」页面：侧边栏的数字清掉，这些事件在页面上标「新」 */
export function enterOpinionPage(now: number = Date.now()): void {
  viewing = true;
  enteredAt = now;

  if (state.unread.length > 0) setState({ fresh: union(state.fresh, state.unread), unread: [] }, true);
}

/* 离开了页面：不再标「新」，点开的那一件也关上 */
export function leaveOpinionPage(now: number = Date.now()): void {
  viewing = false;

  if (now - enteredAt < QUICK_LEAVE_MS) return;

  if (state.fresh.length > 0 || state.openId !== undefined) setState({ fresh: [], openId: undefined });
}

/* 点开 / 关上一件事 */
export function setOpinionOpen(id: number | undefined): void {
  if (state.openId !== id) setState({ openId: id });
}

export function setOpinionDetail(id: number, entry: OpinionDetailEntry): void {
  setState({ details: { ...state.details, [id]: entry } });
}

/* 测试用 */
export function resetOpinionStoreForTest(saved: SavedState = {}): void {
  viewing = false;
  enteredAt = 0;
  listeners.clear();
  state = initialState(saved);
}
