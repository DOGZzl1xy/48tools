import { getServerConfig, ServerApiError } from '../server/serverClient';
import { taskOk, taskFailed } from '../status/taskRegistry';
import { fetchOpinionHealth, fetchOpinionIncident, fetchOpinionIncidents } from './opinionApi';
import {
  FIRST_HOURS,
  alertNotice,
  drainPages,
  opinionErrorText,
  pollDue,
  type OpinionDetail,
  type OpinionHealth,
  type OpinionIncident,
  type OpinionListResponse,
  type OpinionQuery
} from './opinionCore';
import {
  applyOpinionPage,
  getOpinionState,
  markOpinionError,
  markOpinionOk,
  setOpinionConfigured,
  setOpinionDetail,
  setOpinionHealth,
  setOpinionOpen,
  setOpinionPolling,
  type OpinionDetailEntry
} from './opinionStore';

/**
 * 舆情监测的后台：程序开着就每 30 分钟拉一次有变化的事件（用户定的：长连接不稳定，不做 SSE、WebSocket、推送）。
 *   - 第一次拉最近 24 小时的，之后带着上次的 cursor 只拿变过的；more 是 true 就接着拉到没有为止
 *   - 拉到的事件按 id 整条覆盖本机那份；到了提醒线的（见 ./opinionCore 的 shouldAlert）弹一次系统通知，点通知打开页面
 *   - 没拉成（服务在重启、网络不通）：页面上写着为什么，5 分钟后再试；key 不对（401）也一样，改好配置重启程序
 *   - 电脑休眠醒来：每分钟看一次到没到时间，醒来时早过了就马上拉
 *   - 服务器那边的数据重来过（返回的 cursor 比本机存的还小）：重新拉最近 24 小时的
 * 没有配置服务（local/pocket48.json 里没有 presenceUrl、presenceKey）时不启动，页面上写着没配置。
 * 测试窗口（检查脚本启动的）照常拉（接口只读），但不弹系统通知。
 * 接入点：custom/shell/AppShell.tsx 启动时调用 startOpinionWatcher。
 */
export const OPINION_HASH: string = '#/48/Opinion';
const FIRST_DELAY_MS: number = 8_000;
const CHECK_EVERY_MS: number = 60_000;

export interface OpinionDeps {
  fetchIncidents(query: OpinionQuery): Promise<OpinionListResponse>;
  fetchHealth(): Promise<OpinionHealth>;
  notify(alerts: Array<OpinionIncident>): void;
  now(): number;
}

let started: boolean = false;
let running: boolean = false;
let lastAttemptAt: number | undefined;
let lastFailed: boolean = false;

function isTestWindow(): boolean {
  const initial: { isTest?: boolean } | undefined = (globalThis as { __INITIAL_STATE__?: { isTest?: boolean } }).__INITIAL_STATE__;

  return Boolean(initial?.isTest) || process.env.TEST === 'true';
}

/* 打开「舆情监测」页面，看这一件 */
export function openOpinion(id?: number): void {
  if (id !== undefined) setOpinionOpen(id);

  window.location.hash = OPINION_HASH;
  window.focus();
}

function notifyAlerts(alerts: Array<OpinionIncident>): void {
  const notice: { title: string; body: string } | undefined = alertNotice(alerts);

  if (!notice || isTestWindow()) return;

  try {
    if (typeof Notification === 'undefined') return;

    const notification: Notification = new Notification(notice.title, { body: notice.body });

    notification.onclick = (): void => openOpinion(alerts.length === 1 ? alerts[0].id : undefined);
  } catch { /* 系统不让弹通知就算了，侧边栏上的数字和页面上都看得到 */ }
}

const defaultDeps: OpinionDeps = {
  fetchIncidents: (query: OpinionQuery): Promise<OpinionListResponse> => fetchOpinionIncidents(query),
  fetchHealth: (): Promise<OpinionHealth> => fetchOpinionHealth(),
  notify: notifyAlerts,
  now: (): number => Date.now()
};

/**
 * 拉一轮：有变化的事件拉到没有为止，再看一眼服务的状况。返回拉成了没有。
 * 页面上的「刷新」和后台定时拉的是同一个；正在拉的时候再点不会重复拉。
 */
export async function pollOpinion(overrides: Partial<OpinionDeps> = {}): Promise<boolean> {
  if (running) return false;

  const deps: OpinionDeps = { ...defaultDeps, ...overrides };
  const alerts: Array<OpinionIncident> = [];
  const onPage: (page: OpinionListResponse) => void = (page: OpinionListResponse): void => {
    alerts.push(...applyOpinionPage(page, deps.now()));
  };
  let ok: boolean = false;

  running = true;
  lastAttemptAt = deps.now();
  setOpinionPolling(true);

  try {
    const saved: number | undefined = getOpinionState().cursor;
    const first: { cursor: number | undefined } = await drainPages(
      deps.fetchIncidents, saved === undefined ? { hours: FIRST_HOURS } : { cursor: saved }, onPage);

    // 返回的 cursor 比发过去的还小：服务器那边的数据重来过，本机的 cursor 作废，重新拉最近的
    if (saved !== undefined && first.cursor !== undefined && first.cursor < saved) {
      await drainPages(deps.fetchIncidents, { hours: FIRST_HOURS }, onPage);
    }

    markOpinionOk(deps.now());
    taskOk('opinion');
    ok = true;
  } catch (err) {
    const statusCode: number | undefined = err instanceof ServerApiError ? err.statusCode : (err as { statusCode?: number })?.statusCode;
    const message: string = err instanceof Error ? err.message : String(err);

    console.warn('舆情监测这一轮没拉成（过几分钟自动再拉）:', statusCode ?? message);
    markOpinionError(opinionErrorText(statusCode, message), statusCode, deps.now());
    taskFailed('opinion', opinionErrorText(statusCode, message));
  }

  lastFailed = !ok;

  try {
    // 拉到一半出错时，前面几页里该提醒的照样提醒
    if (alerts.length > 0) deps.notify(alerts);

    if (ok) setOpinionHealth(await deps.fetchHealth());
  } catch { /* 服务的状况取不到不算这一轮失败：上面的事件已经拉到了 */ } finally {
    running = false;
    setOpinionPolling(false);
  }

  return ok;
}

/**
 * 取一件事的详情（完整时间线和每一段的原话）。每次点开都现取，不用上次取的：
 * 图片、语音的地址和转出来的字是服务器后补的，补上以后这件事不会在列表里再出现一次（rev 不变）。
 * 重新取的时候上次取到的先留着（页面上照常显示），没取成也留着；正在取的不重复取。
 */
export async function loadOpinionDetail(
  id: number,
  fetchDetail: (id: number) => Promise<OpinionDetail> = fetchOpinionIncident
): Promise<void> {
  const current: OpinionDetailEntry | undefined = getOpinionState().details[id];

  if (current?.loading) return;

  setOpinionDetail(id, { loading: true, data: current?.data });

  try {
    const data: OpinionDetail = await fetchDetail(id);

    setOpinionDetail(id, { loading: false, data: { ...data, segments: Array.isArray(data.segments) ? data.segments : [] } });
  } catch (err) {
    const statusCode: number | undefined = err instanceof ServerApiError ? err.statusCode : undefined;
    const message: string = err instanceof Error ? err.message : String(err);

    setOpinionDetail(id, {
      loading: false,
      data: current?.data,
      error: statusCode === 404 ? '服务器上已经没有这一件了（可能那边的数据重来过）' : opinionErrorText(statusCode, message)
    });
  }
}

function tick(): void {
  if (pollDue(lastAttemptAt, lastFailed, Date.now())) void pollOpinion();
}

/* 启动后台定时拉（只启动一次；没配置服务时不启动） */
export function startOpinionWatcher(): void {
  if (started) return;

  if (!getServerConfig()) return;

  started = true;
  setOpinionConfigured(true);

  // 检查脚本用（只有 TEST=true 启动时才有）：换成假的接口，看出错时、有数据时页面的样子
  if (process.env.TEST === 'true') {
    Object.assign(globalThis, { __opinionTest: { pollOpinion, getOpinionState, ServerApiError } });
  }

  window.setTimeout(tick, FIRST_DELAY_MS);
  window.setInterval(tick, CHECK_EVERY_MS);
}

/* 测试用 */
export function resetOpinionWatcherForTest(): void {
  started = false;
  running = false;
  lastAttemptAt = undefined;
  lastFailed = false;
}
