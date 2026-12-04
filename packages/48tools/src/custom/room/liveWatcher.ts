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
 *   - 失败静默重试，不弹窗
 * 由 ./presenceWatcher 的 startPresenceWatcher 启动（同一个服务），所以 AppShell 不用改。
 */
export interface LiveWatcherDeps {
  getLookup: () => PresenceFallbackLookup;
}

const LIVE_POLL_INTERVAL_MS: number = 30_000;
const LIVE_FIRST_DELAY_MS: number = 5_000;

let started: boolean = false;
let polling: boolean = false;
let loggedDown: boolean = false;

export async function pollLiveOnce(deps: LiveWatcherDeps, config?: ServerClientConfig): Promise<boolean> {
  const cfg: ServerClientConfig | undefined = config ?? getServerConfig();

  if (!cfg || polling) return false;

  polling = true;

  try {
    const res: LiveEventsResponse = await fetchLiveEvents({ since: getLiveEventsSince(), config: cfg });

    applyLiveEvents(res, deps.getLookup());
    loggedDown = false;
    taskOk('live');

    return true;
  } catch (err) {
    const msg: string = err instanceof Error ? err.message : String(err);

    if (!loggedDown) {
      console.warn('拉取直播间进出记录失败（将自动重试）:', msg);
      loggedDown = true;
    }

    markLiveServiceDown(msg);
    taskFailed('live', msg);

    return false;
  } finally {
    polling = false;
  }
}

export function startLiveWatcher(deps: LiveWatcherDeps): void {
  if (started || typeof window === 'undefined') return;

  const cfg: ServerClientConfig | undefined = getServerConfig();

  if (!cfg) return;

  started = true;
  setLiveServiceConfigured(true);

  window.setTimeout((): void => {
    void pollLiveOnce(deps);
  }, LIVE_FIRST_DELAY_MS);
  window.setInterval((): void => {
    void pollLiveOnce(deps);
  }, LIVE_POLL_INTERVAL_MS);
}

/* 测试用 */
export function resetLiveWatcherForTest(): void {
  started = false;
  polling = false;
  loggedDown = false;
}
