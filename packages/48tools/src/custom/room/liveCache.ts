import { createDbOpener, requestResult as result, transactionDone as done } from '../common/idb';
import type { LiveEvent } from './liveStore';

/**
 * 直播间进出记录的本地缓存（IndexedDB，和房间消息、上下线记录分开）。
 * 服务端只留 7 天，这里留得更久，聊天记录往前翻也能看到。
 * 一条记录同时属于两个房间：主播的房间（hostOwnerId 索引，「谁来了她的直播间」）和访客的房间（accid 索引，「她去了谁的直播间」）。
 */
const DB_NAME: string = 'custom-room-live';
const DB_VERSION: number = 1;
const STORE_NAME: string = 'events';
const MAX_EVENTS: number = 50_000;
const READ_LIMIT: number = 2_000;

const openDb: () => Promise<IDBDatabase> = createDbOpener(DB_NAME, DB_VERSION, function(db: IDBDatabase): void {
  if (!db.objectStoreNames.contains(STORE_NAME)) {
    const store: IDBObjectStore = db.createObjectStore(STORE_NAME, { keyPath: 'key' });

    store.createIndex('host', ['hostOwnerId', 'time']);
    store.createIndex('visitor', ['accid', 'time']);
    store.createIndex('time', 'time');
  }
});

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined';
}

/* 从某个索引倒着读最新的 limit 条 */
function readNewest(index: IDBIndex, range: IDBKeyRange, limit: number): Promise<Array<LiveEvent>> {
  return new Promise((resolve: (records: Array<LiveEvent>) => void, reject: (reason: unknown) => void): void => {
    const records: Array<LiveEvent> = [];
    const request: IDBRequest<IDBCursorWithValue | null> = index.openCursor(range, 'prev');

    request.onerror = (): void => reject(request.error);
    request.onsuccess = (): void => {
      const cursor: IDBCursorWithValue | null = request.result;

      if (!cursor || records.length >= limit) return resolve(records);

      records.push(cursor.value as LiveEvent);
      cursor.continue();
    };
  });
}

/* 读某个成员房间要显示的直播进出记录：别人进出她的直播间 + 她进出别人的直播间（从旧到新） */
export async function readLiveCache(hostOwnerId: number, accid: string | undefined): Promise<Array<LiveEvent>> {
  if (!hasIndexedDb()) return [];

  try {
    const db: IDBDatabase = await openDb();
    const store: IDBObjectStore = db.transaction([STORE_NAME], 'readonly').objectStore(STORE_NAME);
    const incoming: Array<LiveEvent> = await readNewest(
      store.index('host'), IDBKeyRange.bound([hostOwnerId, -Infinity], [hostOwnerId, Infinity]), READ_LIMIT);
    const outgoing: Array<LiveEvent> = accid
      ? await readNewest(store.index('visitor'), IDBKeyRange.bound([accid, -Infinity], [accid, Infinity]), READ_LIMIT)
      : [];

    return [...incoming, ...outgoing].sort((a: LiveEvent, b: LiveEvent): number => a.time - b.time);
  } catch (err) {
    console.error('读取直播间进出记录缓存失败', err);

    return [];
  }
}

/* 批量写入（同一个 key 覆盖）；总数超过上限时清掉最早的一批 */
export async function writeLiveEvents(events: Array<LiveEvent>): Promise<void> {
  if (!hasIndexedDb() || events.length === 0) return;

  try {
    const db: IDBDatabase = await openDb();
    const transaction: IDBTransaction = db.transaction([STORE_NAME], 'readwrite');
    const store: IDBObjectStore = transaction.objectStore(STORE_NAME);
    const finished: Promise<void> = done(transaction);

    for (const event of events) store.put(event);

    const extra: number = (await result<number>(store.count())) - MAX_EVENTS;

    if (extra >= 500) {
      await new Promise<void>((resolve: () => void, reject: (reason: unknown) => void): void => {
        let removed: number = 0;
        const request: IDBRequest<IDBCursorWithValue | null> = store.index('time').openCursor(null, 'next');

        request.onerror = (): void => reject(request.error);
        request.onsuccess = (): void => {
          const cursor: IDBCursorWithValue | null = request.result;

          if (!cursor || removed >= extra) return resolve();

          cursor.delete();
          removed++;
          cursor.continue();
        };
      });
    }

    await finished;
  } catch (err) {
    console.error('写入直播间进出记录缓存失败', err);
  }
}
