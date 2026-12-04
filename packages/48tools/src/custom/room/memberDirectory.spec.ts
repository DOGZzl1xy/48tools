import { requestRoomId, type RoomIdObj, type RoomItem } from '@48tools-api/48/jsdelivrCDN';
import { canSyncMembers } from '../sync/memberSource';
import { getMemberDirectory, loadMemberDirectory, resetMemberDirectoryForTest, type DirectoryState } from './memberDirectory';

/**
 * 成员名单什么时候去取：配了同步服务却只拿到公开名单时，一小时最多再试一次（公开名单每次都整份重下）；
 * 内容没变不重写本机存的那一份、不通知界面；同时几处要名单时共用一次请求。
 * 名单来源（requestRoomId）和「配没配同步服务」都换成假的；localStorage 用一个记账的假对象。
 */
jest.mock('@48tools-api/48/jsdelivrCDN', (): object => ({ requestRoomId: jest.fn() }));
jest.mock('../sync/memberSource', (): object => ({ canSyncMembers: jest.fn() }));

const T0: number = Date.UTC(2026, 11, 4, 4, 0, 0);
const HOUR: number = 3_600_000;

function item(id: number, name: string, serverId: number): RoomItem {
  return { id, ownerName: name, team: 'TEAM 甲', groupName: 'SNH48', pinyin: 'jia', account: `acc_${ id }`, serverId };
}

const publicList: RoomIdObj = { roomId: [item(6001, '甲', 9001), item(6002, '乙', 9002)], buildTime: '2026-12-01' };
const syncedList: RoomIdObj & { synced: true } = { roomId: [...publicList.roomId, item(6003, '丙', 9003)], buildTime: '2026-12-04', synced: true };

describe('memberDirectory：什么时候重新取名单', function(): void {
  const globals: Record<string, unknown> = globalThis as unknown as Record<string, unknown>;
  const writes: Array<string> = [];
  let now: number = T0;

  beforeAll(function(): void {
    globals.localStorage = {
      getItem: (): null => null,
      setItem: (key: string): void => {
        writes.push(key);
      },
      removeItem: (): void => undefined
    };
  });

  afterAll(function(): void {
    delete globals.localStorage;
  });

  beforeEach(function(): void {
    jest.clearAllMocks();
    resetMemberDirectoryForTest();
    writes.length = 0;
    now = T0;
    jest.spyOn(Date, 'now').mockImplementation((): number => now);
  });

  afterEach(function(): void {
    jest.restoreAllMocks();
  });

  test('配了同步服务、拿到的却是公开名单：一小时里不再下载；内容没变不重写、不通知界面', async function(): Promise<void> {
    jest.mocked(canSyncMembers).mockReturnValue(true);
    jest.mocked(requestRoomId).mockResolvedValue(publicList);

    await loadMemberDirectory();

    const first: DirectoryState = getMemberDirectory();

    expect(first.members.map((m: { name: string }): string => m.name)).toEqual(['甲', '乙']);
    expect(writes).toHaveLength(1);

    // 在线状态每一轮都会要名单：一小时里都不去下载
    for (const minutes of [1, 5, 30, 59]) {
      now = T0 + (minutes * 60_000);
      await loadMemberDirectory();
    }

    expect(requestRoomId).toHaveBeenCalledTimes(1);

    // 一小时后再试一次：还是公开名单、内容一样 → 不重写、名单对象不变（界面不重画）
    now = T0 + HOUR + 1;
    await loadMemberDirectory();
    expect(requestRoomId).toHaveBeenCalledTimes(2);
    expect(writes).toHaveLength(1);
    expect(getMemberDirectory()).toBe(first);
  });

  test('同步服务恢复后拿到它的名单：存下来、通知界面，之后一天都不再取', async function(): Promise<void> {
    jest.mocked(canSyncMembers).mockReturnValue(true);
    jest.mocked(requestRoomId).mockResolvedValueOnce(publicList).mockResolvedValue(syncedList);

    await loadMemberDirectory();
    now = T0 + HOUR + 1;
    await loadMemberDirectory();

    expect(getMemberDirectory().members).toHaveLength(3);
    expect(writes).toHaveLength(2);

    now = T0 + (20 * HOUR);
    await loadMemberDirectory();
    expect(requestRoomId).toHaveBeenCalledTimes(2);
  });

  test('没配同步服务：公开名单就是该用的那份，一天取一次', async function(): Promise<void> {
    jest.mocked(canSyncMembers).mockReturnValue(false);
    jest.mocked(requestRoomId).mockResolvedValue(publicList);

    await loadMemberDirectory();
    now = T0 + (23 * HOUR);
    await loadMemberDirectory();
    expect(requestRoomId).toHaveBeenCalledTimes(1);

    now = T0 + (24 * HOUR) + 1;
    await loadMemberDirectory();
    expect(requestRoomId).toHaveBeenCalledTimes(2);
  });

  test('一份都没取到：5 分钟后再试；同时几处要名单时只发一次请求', async function(): Promise<void> {
    jest.mocked(canSyncMembers).mockReturnValue(true);
    jest.mocked(requestRoomId).mockResolvedValueOnce(null).mockResolvedValue(publicList);

    await loadMemberDirectory();
    now = T0 + (4 * 60_000);
    await loadMemberDirectory();
    expect(requestRoomId).toHaveBeenCalledTimes(1);
    expect(getMemberDirectory().members).toEqual([]);

    now = T0 + (5 * 60_000) + 1;
    await Promise.all([loadMemberDirectory(), loadMemberDirectory(), loadMemberDirectory()]);
    expect(requestRoomId).toHaveBeenCalledTimes(2);
    expect(getMemberDirectory().members).toHaveLength(2);
  });
});
