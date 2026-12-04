import type { ServerClientConfig } from '../server/serverClient';
import { ServerApiError } from '../server/serverClient';
import { fetchLiveEvents, type LiveEventsResponse } from './presenceApi';
import { markLiveServiceDown } from './liveStore';
import { resetLiveWatcherForTest, startLiveWatcher } from './liveWatcher';

/**
 * 直播间进出记录轮询：连着失败时拉长间隔（30 秒 → 1 分钟 → 2 分钟 → 5 分钟），成功一次就回到 30 秒。
 * 接口换成假的，用假计时器走时间。拉取本身（since、去重、只发 GET）在 ./liveStore.spec.ts 里测。
 */
const mockConfig: ServerClientConfig = { baseUrl: 'https://example.test', apiKey: 'test-key', certPin: 'AB'.repeat(32) };

jest.mock('../server/serverClient', (): object => ({
  ...jest.requireActual('../server/serverClient'),
  getServerConfig: (): ServerClientConfig => mockConfig
}));
jest.mock('./presenceApi', (): object => ({ fetchLiveEvents: jest.fn() }));
jest.mock('./liveStore', (): object => ({
  applyLiveEvents: jest.fn(),
  getLiveEventsSince: jest.fn((): number => 0),
  markLiveServiceDown: jest.fn(),
  setLiveServiceConfigured: jest.fn()
}));

const T0: number = Date.UTC(2026, 11, 4, 4, 0, 0);

describe('liveWatcher：失败后拉长间隔', function(): void {
  const globals: Record<string, unknown> = globalThis as unknown as Record<string, unknown>;

  beforeAll(function(): void {
    globals.window = globalThis;
  });

  afterAll(function(): void {
    delete globals.window;
  });

  beforeEach(function(): void {
    jest.clearAllMocks();
    jest.useFakeTimers({ now: T0 });
    jest.spyOn(console, 'warn').mockImplementation((): void => undefined);
    resetLiveWatcherForTest();
  });

  afterEach(function(): void {
    resetLiveWatcherForTest();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  test('连着失败 3 次：5 秒（第一次）→ 1 分钟 → 2 分钟 → 5 分钟；成功后回到 30 秒', async function(): Promise<void> {
    const times: Array<number> = [];
    const ok: LiveEventsResponse = { serverTime: T0, retentionMs: 604_800_000, events: [] };

    jest.mocked(fetchLiveEvents).mockImplementation((): Promise<LiveEventsResponse> => {
      times.push(Date.now() - T0);

      return times.length <= 3 ? Promise.reject(new ServerApiError('连不上')) : Promise.resolve(ok);
    });
    startLiveWatcher({ getLookup: (): { byAccid: Map<string, number>; byName: Map<string, number> } => ({ byAccid: new Map(), byName: new Map() }) });
    await jest.advanceTimersByTimeAsync(550_000);

    expect(times).toEqual([5_000, 65_000, 185_000, 485_000, 515_000, 545_000]);
    expect(markLiveServiceDown).toHaveBeenCalledTimes(3);
  });
});
