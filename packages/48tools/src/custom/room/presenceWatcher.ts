import { Pocket48Login } from '../../functionalComponents/Pocket48Login/enum';
import type { UserInfo } from '../../functionalComponents/Pocket48Login/types';
import { getMemberDirectory, loadMemberDirectory, type DirectoryState } from './memberDirectory';
import { getRoomState, onFollowChange, type RoomMember } from './roomStore';
import { getChannel } from './unreadStore';
import {
  pushFollowList,
  fetchPresence,
  fetchPresenceEvents,
  type ListMemberInput,
  type ListSyncResponse,
  type PresenceEventsResponse,
  type PresenceResponse
} from './presenceApi';
import { getServerConfig, ServerApiError, type ServerClientConfig } from '../server/serverClient';
import { taskOk, taskFailed, taskOff } from '../status/taskRegistry';
import {
  applyServerEvents,
  applyServerPresence,
  getPresenceEventsSince,
  markPresenceServiceDown,
  setPresencePending,
  setPresenceServiceConfigured,
  type PresenceFallbackLookup
} from './presenceStore';
import { retryDelayMs, startLiveWatcher } from './liveWatcher';

/**
 * 远端在线状态服务的纯 HTTP 后台同步器：
 *   - userId 取本机已登录口袋48账号的 accid（稳定、每人唯一）
 *   - 启动时 & 每次本地关注列表变化（加/删）时，把完整关注清单全量推给 POST /list（服务端自行 diff 与解析）
 *   - 每 25 秒拉一次 GET /presence?userId=<accid>（接口文档建议 20～30 秒），直接按响应里的 ownerId 更新 UI
 *   - 启动 / 断线恢复 / 电脑休眠唤醒时拉一次 GET /events?since=<上次 serverTime 往回 10 分钟>&userId=<accid> 补齐期间上下线记录
 *   - 同时启动直播间进出记录轮询（./liveWatcher：GET /live/events）
 *   - 服务不可用、link.connected=false 或 stale=true 时静默显示「未知」并自动重试，不弹窗打扰；
 *     连着失败时拉长间隔（25 秒 → 1 分钟 → 2 分钟 → 最多 5 分钟，成功一次就回到 25 秒），/presence 和 /list 各算各的
 *   - POST /list 返回 403 forbidden（这台设备的密钥没有 list 权限）：这次运行里不再发关注清单，在线状态照常取
 *   - 测试窗口（检查脚本启动的）只读：照常取状态，不推关注清单。测试用的那份数据登录的可能和平时用的是同一个账号，
 *     推了就会把服务端那份真实的清单整份换掉
 * 接入点：custom/shell/AppShell.tsx 启动时调用 startPresenceWatcher。
 */
const POLL_INTERVAL_MS: number = 25_000;
const FIRST_SYNC_DELAY_MS: number = 3_000;
const FOLLOW_DEBOUNCE_MS: number = 400;
const WAKE_GAP_MS: number = 90_000;
const MIN_TICK_MS: number = 1_000;
const LIST_DENIED_NOTE: string = '关注清单没发给服务器：这台设备的密钥没有 list 权限';

let started: boolean = false;
let polling: boolean = false;
let pushingList: boolean = false;
let syncingEvents: boolean = false;
let listDirty: boolean = true;
let listDenied: boolean = false; // POST /list 返回过 403 forbidden：这次运行里不再发
let activeUserId: string | undefined;
let scheduledAt: number = 0;     // 上一次定下一轮的时间：下一轮比这晚了很多，说明电脑睡过
let pollFailures: number = 0;    // GET /presence 连着失败了几次
let listFailures: number = 0;    // POST /list 连着失败了几次
let nextPollAt: number = 0;      // 下一次取在线状态的时间（失败后往后推）
let nextListAt: number = 0;      // 关注清单发失败后，下一次重发的时间
let debounceTimer: number | undefined;
let tickTimer: number | undefined;
const trackedAccidToOwner: Map<string, number> = new Map();

/* 是不是测试窗口（检查脚本启动的）：是的话不改服务端的关注清单 */
export function isPresenceReadOnly(): boolean {
  const initial: { isTest?: boolean } | undefined = (globalThis as { __INITIAL_STATE__?: { isTest?: boolean } }).__INITIAL_STATE__;

  return Boolean(initial?.isTest) || process.env.TEST === 'true';
}

/* 为服务端历史旧事件（升级前尚未带 ownerId 字段）和直播接口（只带 accid）提供纯内存兜底映射，不发任何请求 */
export function buildFallbackLookup(): PresenceFallbackLookup {
  const byAccid: Map<string, number> = new Map(trackedAccidToOwner);
  const byName: Map<string, number> = new Map();
  const nameCounts: Map<string, number> = new Map();
  const follows: Array<RoomMember> = getRoomState().follows;

  for (const member of follows) {
    nameCounts.set(member.name, (nameCounts.get(member.name) ?? 0) + 1);
  }

  for (const member of follows) {
    if (nameCounts.get(member.name) === 1) byName.set(member.name, member.ownerId);
  }

  for (const dir of getMemberDirectory().members) {
    if (dir.account && !byAccid.has(dir.account)) byAccid.set(dir.account, dir.id);
  }

  return { byAccid, byName };
}

/* 取本机当前登录口袋48账号的 accid 作为 userId */
export function getCurrentUserId(): string | undefined {
  if (typeof localStorage === 'undefined') return undefined;

  try {
    const raw: string | null = localStorage.getItem(Pocket48Login.StorageKey);

    if (!raw) return undefined;

    const info: Partial<UserInfo> = JSON.parse(raw);

    return typeof info.accid === 'string' && info.accid.trim() !== '' ? info.accid.trim() : undefined;
  } catch {
    return undefined;
  }
}

/* 组装当前完整关注清单（带上已知的 serverId 可省服务端一次 jump，没有也没关系） */
export function buildFollowListPayload(follows: Array<RoomMember>, directory: DirectoryState): Array<ListMemberInput> {
  return follows.map((member: RoomMember): ListMemberInput => {
    const serverId: number | undefined = directory.byId[member.ownerId]?.serverId ?? getChannel(member.ownerId)?.serverId;

    return serverId === undefined
      ? { ownerId: member.ownerId, name: member.name }
      : { ownerId: member.ownerId, name: member.name, serverId };
  });
}

/* 拉取 GET /events?since=<游标>&userId=<accid> 补齐期间翻转 */
export async function syncPresenceEvents(userId?: string, config?: ServerClientConfig): Promise<number> {
  const cfg: ServerClientConfig | undefined = config ?? getServerConfig();
  const uid: string | undefined = userId ?? getCurrentUserId();

  if (!cfg || !uid || syncingEvents) return 0;

  syncingEvents = true;

  try {
    const since: number = getPresenceEventsSince(uid);
    const res: PresenceEventsResponse = await fetchPresenceEvents({ since, userId: uid, config: cfg });

    return applyServerEvents(res, uid, buildFallbackLookup());
  } catch (err) {
    console.warn('拉取历史上下线记录失败:', err instanceof Error ? err.message : String(err));

    return 0;
  } finally {
    syncingEvents = false;
  }
}

/* 拉一次 GET /presence?userId=<accid>，更新在线 / 离线 / 未知状态 */
export async function pollPresenceOnce(userId?: string, config?: ServerClientConfig): Promise<boolean> {
  const cfg: ServerClientConfig | undefined = config ?? getServerConfig();
  const uid: string | undefined = userId ?? getCurrentUserId();

  // 没登录就不知道是谁的关注名单：不查，状态面板上说明原因
  if (cfg && !uid) taskOff('presence', '还没有登录口袋48');

  if (!cfg || !uid || polling) return false;

  polling = true;

  const startedAt: number = Date.now();

  try {
    const wasDown: boolean = pollFailures > 0;
    const res: PresenceResponse = await fetchPresence({ userId: uid, config: cfg });

    applyServerPresence(res, buildFallbackLookup());
    pollFailures = 0;
    taskOk('presence', listDenied ? LIST_DENIED_NOTE : undefined);

    if (wasDown) void syncPresenceEvents(uid, cfg);

    return true;
  } catch (err) {
    const msg: string = err instanceof Error ? err.message : String(err);

    pollFailures += 1;

    if (pollFailures === 1) console.warn('在线状态服务暂不可用（将自动重试，连着失败会拉长间隔）:', msg);

    // 一轮里只在这里报一次「服务不可用」：发关注清单失败不算（那不影响已经在盯的成员）
    markPresenceServiceDown(msg);
    taskFailed('presence', msg);

    return false;
  } finally {
    nextPollAt = startedAt + retryDelayMs(pollFailures, POLL_INTERVAL_MS);
    polling = false;
  }
}

/* 这把密钥没有这项权限（403 forbidden）；过期、被收回（403 expired / revoked）不算，和 ../server/serverHealth 的判断一样 */
function isForbidden(err: unknown): boolean {
  return err instanceof ServerApiError && err.statusCode === 403 && !/expired|revoked/.test(err.message);
}

/* 把当前完整关注清单全量推给服务端 POST /list；若推送期间又有变更则紧接着再推一次 */
export async function syncFollowList(userId?: string, config?: ServerClientConfig): Promise<ListSyncResponse | undefined> {
  const cfg: ServerClientConfig | undefined = config ?? getServerConfig();
  const uid: string | undefined = userId ?? getCurrentUserId();

  if (!cfg || !uid) return undefined;

  if (isPresenceReadOnly() || listDenied) {
    listDirty = false;

    return undefined;
  }

  if (pushingList) {
    listDirty = true;

    return undefined;
  }

  pushingList = true;

  const startedAt: number = Date.now();
  let lastRes: ListSyncResponse | undefined;

  try {
    await loadMemberDirectory();

    do {
      listDirty = false;

      const payload: Array<ListMemberInput> = buildFollowListPayload(getRoomState().follows, getMemberDirectory());

      lastRes = await pushFollowList(uid, payload, cfg);

      for (const item of lastRes.tracked ?? []) {
        if (item.accid && Number.isFinite(item.ownerId) && item.ownerId > 0) {
          trackedAccidToOwner.set(item.accid, item.ownerId);
        }
      }

      setPresencePending(lastRes.pending ?? []);
    } while (listDirty);

    listFailures = 0;
    nextListAt = 0;

    return lastRes;
  } catch (err) {
    const msg: string = err instanceof Error ? err.message : String(err);

    if (isForbidden(err)) {
      // 服务器那边给这把密钥加上 list 权限之前，重试也没用。状态面板「服务器」一行会写着用不了关注名单（serverHealth 的 denied）
      listDenied = true;
      listDirty = false;
      console.warn('这台设备的密钥没有 list 权限，这次运行里不再发关注清单（在线状态照常取）:', msg);

      return undefined;
    }

    listDirty = true;
    listFailures += 1;
    nextListAt = startedAt + retryDelayMs(listFailures, POLL_INTERVAL_MS);

    if (listFailures === 1) console.warn('同步关注清单到在线状态服务失败（将自动重试，连着失败会拉长间隔）:', msg);

    return undefined;
  } finally {
    pushingList = false;
  }
}

/* 关注列表发生加/删变化时防抖推送最新整份清单，推完顺手刷新一次在线状态 */
function scheduleFollowListSync(): void {
  listDirty = true;

  if (typeof window === 'undefined') return;

  window.clearTimeout(debounceTimer);
  debounceTimer = window.setTimeout(async (): Promise<void> => {
    const res: ListSyncResponse | undefined = await syncFollowList();

    if (res) await pollPresenceOnce();
  }, FOLLOW_DEBOUNCE_MS);
}

async function tick(): Promise<void> {
  const cfg: ServerClientConfig | undefined = getServerConfig();
  const now: number = Date.now();

  if (!cfg) {
    nextPollAt = now + POLL_INTERVAL_MS;

    return;
  }

  const uid: string | undefined = getCurrentUserId();

  if (!uid) {
    nextPollAt = now + POLL_INTERVAL_MS;

    return taskOff('presence', '还没有登录口袋48');
  }

  const switchedUser: boolean = activeUserId !== uid;
  const wokeFromSleep: boolean = scheduledAt > 0 && now - scheduledAt >= WAKE_GAP_MS;

  if (switchedUser) {
    activeUserId = uid;
    listDirty = true;
    listFailures = 0;
    nextListAt = 0;
  }

  if (listDirty && now >= nextListAt) await syncFollowList(uid, cfg);

  if (switchedUser || wokeFromSleep) await syncPresenceEvents(uid, cfg);

  if (switchedUser || now >= nextPollAt) await pollPresenceOnce(uid, cfg);
}

/**
 * 定下一轮（一轮跑完再定下一轮，不会叠在一起）：取在线状态、重发关注清单里最早到点的那个；
 * 最长 25 秒一轮（换了账号、电脑睡醒都靠这一轮发现），没到点的那一轮只看一眼、不发请求。
 * 正在进行的那件事（比如关注变化时的推送）不算，它自己结束时会定好下一次的时间。
 * @param { number } [delayMs] - 指定多久以后（第一轮用）；不填就按上面算
 */
function scheduleTick(delayMs?: number): void {
  const now: number = Date.now();
  const pollAt: number = polling ? Infinity : nextPollAt;
  const listAt: number = listDirty && !listDenied && !pushingList ? nextListAt : Infinity;
  const delay: number = delayMs ?? Math.min(POLL_INTERVAL_MS, Math.max(MIN_TICK_MS, Math.min(pollAt, listAt) - now));

  scheduledAt = now;
  window.clearTimeout(tickTimer);
  tickTimer = window.setTimeout((): void => {
    tick()
      .catch((err: unknown): void => console.warn('在线状态这一轮出错:', err))
      .finally((): void => scheduleTick());
  }, delay);
}

/* 启动后台轮询与关注变动监听（只启动一次；未配置服务地址时静默不启动） */
export function startPresenceWatcher(): void {
  if (started) return;

  const cfg: ServerClientConfig | undefined = getServerConfig();

  if (!cfg) return;

  started = true;
  setPresenceServiceConfigured(true);
  startLiveWatcher({ getLookup: buildFallbackLookup });

  onFollowChange((): void => {
    scheduleFollowListSync();
  });

  // 第一轮：还没有当前账号，算作「换了账号」，按顺序发关注清单、补上下线记录、取在线状态
  scheduleTick(FIRST_SYNC_DELAY_MS);
}

/* 测试用 */
export function resetPresenceWatcherForTest(): void {
  if (typeof window !== 'undefined') {
    window.clearTimeout(tickTimer);
    window.clearTimeout(debounceTimer);
  }

  started = false;
  polling = false;
  pushingList = false;
  syncingEvents = false;
  listDirty = true;
  listDenied = false;
  activeUserId = undefined;
  scheduledAt = 0;
  pollFailures = 0;
  listFailures = 0;
  nextPollAt = 0;
  nextListAt = 0;
  tickTimer = undefined;
  debounceTimer = undefined;
  trackedAccidToOwner.clear();
}
