import { fetchLiveEvents, type LiveEventsResponse } from './presenceApi';
import { getServerConfig, type ServerClientConfig } from '../server/serverClient';
import { taskOk, taskFailed } from '../status/taskRegistry';
import {
  applyLiveEvents,
  getLiveEventsSince,
  markLiveServiceDown,
  setLiveServiceConfigured
} from './liveStore';
import type { PresenceFallbackLookup } from './presenceStore';

/**
 * 直播间进出记录轮询（只读，只发 GET）：
 *   - 每 30 秒增量拉一次 GET /live/events?since=...，不带 userId：要拿到所有成员的进出，
 *     这样「谁来了她的直播间」里不在关注列表的成员也能看到
 *   - 第一次 since=0（服务端只留 7 天），以后用上次的 serverTime 往回 5 分钟，重复的按 key 去重
 *   - 失败静默重试，不弹窗；连着失败时拉长间隔（retryDelayMs：1 分钟、2 分钟，最多 5 分钟），成功一次就回到 30 秒
 * 由 ./presenceWatcher 的 startPresenceWatcher 启动（同一个服务），所以 AppShell 不用改。
 */
export interface LiveWatcherDeps {
  getLookup: () => PresenceFallbackLookup;
}

const LIVE_POLL_INTERVAL_MS: number = 30_000;
const LIVE_FIRST_DELAY_MS: number = 5_000;
const BACKOFF_STEPS_MS: ReadonlyArray<number> = [60_000, 120_000, 300_000];

let started: boolean = false;
let polling: boolean = false;
let failures: number = 0; // 连着失败了几次
let timer: number | undefined;

/**
 * 连着失败时下一次等多久：没失败是平时的间隔 baseMs；失败 1 次等 1 分钟，2 次 2 分钟，3 次以上 5 分钟。
 * 服务器连不上时不用每 25、30 秒就问一次；成功一次就回到平时。在线状态（./presenceWatcher）也用它。
 */
export function retryDelayMs(failureCount: number, baseMs: number): number {
  if (failureCount <= 0) return baseMs;

  return Math.max(baseMs, BACKOFF_STEPS_MS[Math.min(failureCount, BACKOFF_STEPS_MS.length) - 1]);
}

export async function pollLiveOnce(deps: LiveWatcherDeps, config?: ServerClientConfig): Promise<boolean> {
  const cfg: ServerClientConfig | undefined = config ?? getServerConfig();

  if (!cfg || polling) return false;

  polling = true;

  try {
    const res: LiveEventsResponse = await fetchLiveEvents({ since: getLiveEventsSince(), config: cfg });

    applyLiveEvents(res, deps.getLookup());
    failures = 0;
    taskOk('live');

    return true;
  } catch (err) {
    const msg: string = err instanceof Error ? err.message : String(err);

    failures += 1;

    if (failures === 1) console.warn('拉取直播间进出记录失败（将自动重试，连着失败会拉长间隔）:', msg);

    markLiveServiceDown(msg);
    taskFailed('live', msg);

    return false;
  } finally {
    polling = false;
  }
}

/* 拉完一次再定下一次：平时 30 秒，连着失败时按 retryDelayMs 拉长 */
function scheduleLivePoll(deps: LiveWatcherDeps, delayMs: number): void {
  timer = window.setTimeout(async (): Promise<void> => {
    try {
      await pollLiveOnce(deps);
    } finally {
      scheduleLivePoll(deps, retryDelayMs(failures, LIVE_POLL_INTERVAL_MS));
    }
  }, delayMs);
}

export function startLiveWatcher(deps: LiveWatcherDeps): void {
  if (started || typeof window === 'undefined') return;

  const cfg: ServerClientConfig | undefined = getServerConfig();

  if (!cfg) return;

  started = true;
  setLiveServiceConfigured(true);
  scheduleLivePoll(deps, LIVE_FIRST_DELAY_MS);
}

/* 测试用 */
export function resetLiveWatcherForTest(): void {
  if (typeof window !== 'undefined') window.clearTimeout(timer);

  timer = undefined;
  started = false;
  polling = false;
  failures = 0;
}
