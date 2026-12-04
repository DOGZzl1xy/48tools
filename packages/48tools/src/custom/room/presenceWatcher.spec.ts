import { ServerApiError, type ServerClientConfig } from '../server/serverClient';
import { getTasks, resetTasksForTest, type TaskStatus } from '../status/taskRegistry';
import { fetchPresence, fetchPresenceEvents, pushFollowList, type PresenceResponse } from './presenceApi';
import { markPresenceServiceDown } from './presenceStore';
import { resetPresenceWatcherForTest, startPresenceWatcher } from './presenceWatcher';
import { retryDelayMs } from './liveWatcher';

/**
 * 在线状态后台同步：连着失败时拉长间隔、成功后回到 25 秒；POST /list 返回 403 forbidden 后不再发；一轮失败只报一次「服务不可用」。
 * 接口、房间、名单都换成假的，用假计时器走时间，不连任何服务器。
 */
const mockConfig: ServerClientConfig = { baseUrl: 'https://example.test', apiKey: 'test-key', certPin: 'AB'.repeat(32) };
const mockFollow: { listener?: () => void } = {};

jest.mock('../server/serverClient', (): object => ({
  ...jest.requireActual('../server/serverClient'),
  getServerConfig: (): ServerClientConfig => mockConfig
}));
jest.mock('./presenceApi', (): object => ({ pushFollowList: jest.fn(), fetchPresence: jest.fn(), fetchPresenceEvents: jest.fn() }));
jest.mock('./presenceStore', (): object => ({
  applyServerEvents: jest.fn((): number => 0),
  applyServerPresence: jest.fn(),
  getPresenceEventsSince: jest.fn((): number => 0),
  markPresenceServiceDown: jest.fn(),
  setPresencePending: jest.fn(),
  setPresenceServiceConfigured: jest.fn()
}));
jest.mock('./memberDirectory', (): object => ({
  getMemberDirectory: (): object => ({ members: [], byId: {} }),
  loadMemberDirectory: (): Promise<void> => Promise.resolve()
}));
jest.mock('./roomStore', (): object => ({
  getRoomState: (): object => ({ follows: [{ ownerId: 6001, name: '甲' }] }),
  onFollowChange: (listener: () => void): void => {
    mockFollow.listener = listener;
  }
}));
jest.mock('./unreadStore', (): object => ({ getChannel: (): undefined => undefined }));
jest.mock('./liveWatcher', (): object => ({ ...jest.requireActual('./liveWatcher'), startLiveWatcher: jest.fn() }));

const T0: number = Date.UTC(2026, 11, 4, 4, 0, 0);
const presenceOk: PresenceResponse = { serverTime: T0, link: { connected: true, lastPollAt: T0 }, members: [] };
const down: ServerApiError = new ServerApiError('连不上');

type TimedMock = jest.Mock & { times: Array<number> };

/* 每次调用时离开始过了多少毫秒 */
function callTimes(fn: unknown): Array<number> {
  return (fn as TimedMock).times;
}

/* 前 count 次失败（抛 err），之后成功（返回 value）；记下每次调用的时间 */
function failFirst(fn: unknown, count: number, err: Error, value: unknown): void {
  const mock: TimedMock = fn as TimedMock;

  mock.times = [];
  mock.mockImplementation((): Promise<unknown> => {
    mock.times.push(Date.now() - T0);

    return mock.times.length <= count ? Promise.reject(err) : Promise.resolve(value);
  });
}

describe('presenceWatcher：失败后拉长间隔、没有 list 权限就不再发', function(): void {
  const globals: Record<string, unknown> = globalThis as unknown as Record<string, unknown>;

  beforeAll(function(): void {
    globals.window = globalThis;
    globals.localStorage = {
      getItem: (key: string): string | null => (key === 'POCKET48_USER_INFO' ? JSON.stringify({ accid: 'acc_me' }) : null)
    };
  });

  afterAll(function(): void {
    delete globals.window;
    delete globals.localStorage;
  });

  beforeEach(function(): void {
    jest.clearAllMocks();
    jest.useFakeTimers({ now: T0 });
    jest.spyOn(console, 'warn').mockImplementation((): void => undefined);
    resetPresenceWatcherForTest();
    resetTasksForTest();
    delete process.env.TEST;
    mockFollow.listener = undefined;
    jest.mocked(fetchPresenceEvents).mockResolvedValue({ serverTime: T0, retentionMs: 604_800_000, events: [] });
    failFirst(pushFollowList, 0, down, { ok: true, userId: 'acc_me', unionSize: 1, tracked: [], pending: [] });
    failFirst(fetchPresence, 0, down, presenceOk);
  });

  afterEach(function(): void {
    resetPresenceWatcherForTest();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  test('retryDelayMs：平时是基本间隔，连着失败 1 分钟、2 分钟，最多 5 分钟', function(): void {
    expect([0, 1, 2, 3, 4, 10].map((n: number): number => retryDelayMs(n, 25_000))).toEqual([25_000, 60_000, 120_000, 300_000, 300_000, 300_000]);
    expect(retryDelayMs(0, 30_000)).toBe(30_000);
  });

  test('GET /presence 连着失败：25 秒 → 1 分钟 → 2 分钟 → 5 分钟；成功一次就回到 25 秒', async function(): Promise<void> {
    failFirst(fetchPresence, 4, down, presenceOk);
    startPresenceWatcher();
    await jest.advanceTimersByTimeAsync(840_000);

    expect(callTimes(fetchPresence)).toEqual([3_000, 63_000, 183_000, 483_000, 783_000, 808_000, 833_000]);
    expect(markPresenceServiceDown).toHaveBeenCalledTimes(4);
    expect(getTasks().find((task: TaskStatus): boolean => task.key === 'presence')).toMatchObject({ state: 'ok', failures: 0 });
  });

  test('POST /list 连着失败：重发也拉长间隔，在线状态照常每 25 秒取；一轮失败只报一次「服务不可用」', async function(): Promise<void> {
    failFirst(pushFollowList, 3, down, { ok: true, userId: 'acc_me', unionSize: 1, tracked: [], pending: [] });
    startPresenceWatcher();
    await jest.advanceTimersByTimeAsync(600_000);

    expect(callTimes(pushFollowList)).toEqual([3_000, 63_000, 183_000, 483_000]);

    const polls: Array<number> = callTimes(fetchPresence);

    expect(polls[0]).toBe(3_000);
    expect(polls.slice(1).every((t: number, i: number): boolean => t - polls[i] === 25_000)).toBe(true);
    expect(markPresenceServiceDown).not.toHaveBeenCalled(); // 只是清单没发上去，在线状态是好的
  });

  test('同一轮里发清单和取状态都失败：「服务不可用」只报一次', async function(): Promise<void> {
    failFirst(pushFollowList, 1, down, { ok: true, userId: 'acc_me', unionSize: 1, tracked: [], pending: [] });
    failFirst(fetchPresence, 1, down, presenceOk);
    startPresenceWatcher();
    await jest.advanceTimersByTimeAsync(3_000);

    expect(pushFollowList).toHaveBeenCalledTimes(1);
    expect(fetchPresence).toHaveBeenCalledTimes(1);
    expect(markPresenceServiceDown).toHaveBeenCalledTimes(1);
  });

  test('POST /list 返回 403 forbidden：这次运行里不再发（关注变了也不发），在线状态照常取，状态面板写明原因', async function(): Promise<void> {
    failFirst(pushFollowList, Infinity, new ServerApiError('服务器返回 403: {"error":"forbidden"}', 403), undefined);
    startPresenceWatcher();
    await jest.advanceTimersByTimeAsync(600_000);
    mockFollow.listener?.();
    await jest.advanceTimersByTimeAsync(60_000);

    expect(pushFollowList).toHaveBeenCalledTimes(1);
    expect(jest.mocked(fetchPresence).mock.calls.length).toBeGreaterThanOrEqual(25);
    expect(markPresenceServiceDown).not.toHaveBeenCalled();
    expect(getTasks().find((task: TaskStatus): boolean => task.key === 'presence')?.note).toMatch(/list 权限/);
  });

  test('403 expired / revoked 是密钥本身的问题，不当成「没有 list 权限」：照常按间隔重试', async function(): Promise<void> {
    failFirst(pushFollowList, Infinity, new ServerApiError('服务器返回 403: {"error":"expired"}', 403), undefined);
    startPresenceWatcher();
    await jest.advanceTimersByTimeAsync(200_000);

    expect(callTimes(pushFollowList)).toEqual([3_000, 63_000, 183_000]);
  });

  test('测试窗口（TEST=true）只读：不发关注清单，照常取状态', async function(): Promise<void> {
    process.env.TEST = 'true';
    startPresenceWatcher();
    mockFollow.listener?.();
    await jest.advanceTimersByTimeAsync(60_000);

    expect(pushFollowList).not.toHaveBeenCalled();
    expect(callTimes(fetchPresence)).toEqual([3_000, 28_000, 53_000]);
    delete process.env.TEST;
  });
});
