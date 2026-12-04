/**
 * 语音转文字的本地缓存（IndexedDB，数据在程序的配置目录里，不会上传）。
 * 单独一个数据库（不和房间消息缓存放一起），这样「清除房间缓存」不会把已经转好的文字删掉。
 *   - transcripts：语音的标识 → 转出来的文字（转过一次就不用再转，不再花钱）
 *   - audio：语音的标识 → 语音文件本身。只存转写过的语音（转写时本来就要下载）。
 *     用处：重新转写时不用再下载；原来的地址失效时还能播放（见 ./VoiceMessage）。
 *     语音文件只保留 AUDIO_KEEP_DAYS 天（约 6 个月），更早的在程序启动后自动删掉（purgeOldAudio）；转好的文字一直保留。
 *   - serverVoices：服务器已经转好的语音文字（见 ./serverVoiceWatcher，定时拉下来的），按语音地址存，带着房间和时间。
 *     和上面两张表分开：本机自己转的优先，服务器的不会盖掉它；搜索时还能按房间找（那段聊天本机没存也找得到）。
 * 语音的标识：房间语音消息用消息里自带的 md5，没有的（翻牌语音）用地址。
 */
import { createDbOpener, requestResult, transactionDone } from '../common/idb';
import type { ServerVoiceRecord } from './serverVoiceCore';

export interface TranscriptRecord {
  id: string;
  text: string;
  model: string;
  createdAt: number;
}

export interface AudioRecord {
  id: string;
  mimeType: string;
  bytes: ArrayBuffer;
  savedAt: number;
}

const DB_NAME: string = 'custom-transcripts';
const TRANSCRIPTS: string = 'transcripts';
const AUDIO: string = 'audio';

const SERVER_VOICES: string = 'serverVoices';

const SAVED_INDEX: string = 'savedAt';
const ROOM_INDEX: string = 'room'; // [serverId, t]：按房间、按时间找
const AUDIO_KEEP_DAYS: number = 183;

// 版本 2：语音表加了按保存时间的索引（删旧语音时用）。版本 3：加了服务器转好的语音文字（serverVoices）
const openDb: () => Promise<IDBDatabase> = createDbOpener(DB_NAME, 3, function(db: IDBDatabase, transaction: IDBTransaction): void {
  if (!db.objectStoreNames.contains(TRANSCRIPTS)) db.createObjectStore(TRANSCRIPTS, { keyPath: 'id' });


  const audio: IDBObjectStore = db.objectStoreNames.contains(AUDIO)
    ? transaction.objectStore(AUDIO)
    : db.createObjectStore(AUDIO, { keyPath: 'id' });

  if (!audio.indexNames.contains(SAVED_INDEX)) audio.createIndex(SAVED_INDEX, 'savedAt');

  const voices: IDBObjectStore = db.objectStoreNames.contains(SERVER_VOICES)
    ? transaction.objectStore(SERVER_VOICES)
    : db.createObjectStore(SERVER_VOICES, { keyPath: 'url' });

  if (!voices.indexNames.contains(ROOM_INDEX)) voices.createIndex(ROOM_INDEX, ['serverId', 't']);
});

async function get<T>(store: string, id: string): Promise<T | undefined> {
  try {
    const db: IDBDatabase = await openDb();

    return await requestResult<T | undefined>(db.transaction(store, 'readonly').objectStore(store).get(id));
  } catch (err) {
    console.error('读取语音转文字缓存失败', err);

    return undefined;
  }
}

async function put(store: string, record: TranscriptRecord | AudioRecord): Promise<void> {
  try {
    const db: IDBDatabase = await openDb();
    const transaction: IDBTransaction = db.transaction(store, 'readwrite');

    transaction.objectStore(store).put(record);
    await transactionDone(transaction);
  } catch (err) {
    console.error('写入语音转文字缓存失败', err);
  }
}

export function getTranscript(id: string): Promise<TranscriptRecord | undefined> {
  return get<TranscriptRecord>(TRANSCRIPTS, id);
}

export function putTranscript(record: TranscriptRecord): Promise<void> {
  return put(TRANSCRIPTS, record);
}

export function getAudio(id: string): Promise<AudioRecord | undefined> {
  return get<AudioRecord>(AUDIO, id);
}

export function putAudio(record: AudioRecord): Promise<void> {
  return put(AUDIO, record);
}

/**
 * 所有转好的文字（搜索、导出房间消息时用）：语音的标识 → 文字。
 * 本机转的按语音的标识（md5 或地址）放；服务器转的按语音地址放，同一个键上本机已经有了就不放。
 * 所以找一条语音的字时，先拿标识找，找不到再拿地址找（见 ./serverVoiceCore 的 pickTranscript）
 */
export async function getAllTranscripts(): Promise<Map<string, string>> {
  const texts: Map<string, string> = new Map();

  try {
    const db: IDBDatabase = await openDb();
    const transaction: IDBTransaction = db.transaction([TRANSCRIPTS, SERVER_VOICES], 'readonly');
    const [records, voices]: [Array<TranscriptRecord>, Array<ServerVoiceRecord>] = await Promise.all([
      requestResult<Array<TranscriptRecord>>(transaction.objectStore(TRANSCRIPTS).getAll()),
      requestResult<Array<ServerVoiceRecord>>(transaction.objectStore(SERVER_VOICES).getAll())
    ]);

    for (const record of records) texts.set(record.id, record.text);

    for (const voice of voices) texts.has(voice.url) || texts.set(voice.url, voice.text);
  } catch (err) {
    console.error('读取语音转文字缓存失败', err);
  }

  return texts;
}

/* 服务器转好的某一条语音（按语音地址）；没有时是 undefined */
export function getServerVoice(url: string): Promise<ServerVoiceRecord | undefined> {
  return get<ServerVoiceRecord>(SERVER_VOICES, url);
}

/**
 * 存下从服务器拉到的一批（同一个地址的整条覆盖：服务器重转过的会带着新的文字再来一次）。
 * @return { boolean } 存成了没有。没存成时这一批不算拉到（游标不往前走，下次再拉）
 */
export async function putServerVoices(records: Array<ServerVoiceRecord>): Promise<boolean> {
  if (records.length === 0) return true;

  try {
    const db: IDBDatabase = await openDb();
    const transaction: IDBTransaction = db.transaction(SERVER_VOICES, 'readwrite');
    const store: IDBObjectStore = transaction.objectStore(SERVER_VOICES);

    for (const record of records) store.put(record);

    await transactionDone(transaction);

    return true;
  } catch (err) {
    console.error('写入服务器转好的语音文字失败', err);

    return false;
  }
}

/* 本机存了多少条服务器转好的语音文字 */
export async function countServerVoices(): Promise<number> {
  try {
    const db: IDBDatabase = await openDb();

    return await requestResult<number>(db.transaction(SERVER_VOICES, 'readonly').objectStore(SERVER_VOICES).count());
  } catch (err) {
    console.error('读取语音转文字缓存失败', err);

    return 0;
  }
}

/**
 * 在一个房间里找服务器转好的语音：从新到旧一条条看，match 返回 true 的留下，最多 limit 条。
 * 搜索消息内容时用（见 ../room/RoomSearch）：那段聊天本机没存下来，也能搜到里面的语音。出错时返回空
 */
export async function searchServerVoices(
  serverId: number,
  match: (voice: ServerVoiceRecord) => boolean,
  limit: number = 200
): Promise<Array<ServerVoiceRecord>> {
  try {
    const db: IDBDatabase = await openDb();
    const source: IDBIndex = db.transaction(SERVER_VOICES, 'readonly').objectStore(SERVER_VOICES).index(ROOM_INDEX);

    return await new Promise((resolve: (found: Array<ServerVoiceRecord>) => void, reject: (reason: unknown) => void): void => {
      const found: Array<ServerVoiceRecord> = [];
      const request: IDBRequest<IDBCursorWithValue | null> = source.openCursor(
        IDBKeyRange.bound([serverId, -Infinity], [serverId, Infinity]), 'prev');

      request.onerror = (): void => reject(request.error);
      request.onsuccess = (): void => {
        const cursor: IDBCursorWithValue | null = request.result;

        if (!cursor || found.length >= limit) return resolve(found);

        const voice: ServerVoiceRecord = cursor.value as ServerVoiceRecord;

        match(voice) && found.push(voice);
        cursor.continue();
      };
    });
  } catch (err) {
    console.error('搜索服务器转好的语音文字失败', err);

    return [];
  }
}

/**
 * 删掉保存时间早于 keepDays 天之前的语音文件（文字不删），返回删了多少条
 * @param { number } [keepDays]
 * @param { number } [now] - 测试用
 */
export async function purgeOldAudio(keepDays: number = AUDIO_KEEP_DAYS, now: number = Date.now()): Promise<number> {
  try {
    const db: IDBDatabase = await openDb();
    const transaction: IDBTransaction = db.transaction(AUDIO, 'readwrite');
    const store: IDBObjectStore = transaction.objectStore(AUDIO);
    const finished: Promise<void> = transactionDone(transaction);
    const keys: Array<IDBValidKey> = await requestResult<Array<IDBValidKey>>(
      store.index(SAVED_INDEX).getAllKeys(IDBKeyRange.upperBound(now - (keepDays * 86_400_000), true)));

    for (const key of keys) store.delete(key);

    await finished;

    return keys.length;
  } catch (err) {
    console.error('清理旧语音失败', err);

    return 0;
  }
}
