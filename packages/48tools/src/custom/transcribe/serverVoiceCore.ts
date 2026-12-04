/**
 * 服务器已经转好的语音文字（纯函数，不碰网络、缓存和界面）：接口返回什么样、怎么整理、多久拉一次、怎么一页页拉完。
 * 接口是舆情服务的 GET /opinion/voices（全团所有房间的语音，服务器为了判舆情本来就转了，这里只是把字拿下来）：
 *   - 按「转好的先后」给，cursor 是一个字符串，原样存、原样传回去；more 是 true 就接着拉
 *   - 每条靠语音地址（url）和本机的语音对上；text 是纯文字，没听到说话是空字符串
 *   - 同一条可能再出现一次（服务器重转过），按地址整条覆盖
 * 拉取在 ./serverVoiceWatcher，存在 ./transcriptCache 的 serverVoices 表里。
 */
export interface ServerVoiceRecord {
  url: string;              // 语音地址（主键，和房间消息里的地址一样）
  text: string;             // 转出来的字；没听到说话是 ''
  kind: 'audio' | 'audio_reply';
  serverId: number;         // 哪个房间
  channelId?: number;
  member: string;           // 成员名字
  t: number;                // 消息发出的时间（毫秒）
  duration: number | null;  // 语音秒数
  doneAt: number;           // 服务器转好的时间
}

export interface ServerVoicesPage {
  serverTime?: number;
  cursor?: unknown;
  more?: boolean;
  voices?: Array<unknown>;
}

export const POLL_INTERVAL_MS: number = 30 * 60_000; // 和舆情监测一样，每 30 分钟拉一次
export const RETRY_INTERVAL_MS: number = 5 * 60_000;  // 上一次没拉成，5 分钟后再试
export const FIRST_CURSOR: string = '0';              // 第一次从头拿：服务器上有的都拿下来
export const PAGE_LIMIT: number = 500;
const MAX_PAGES: number = 40;
const VOICE_REPLY_BASE: string = 'https://mp4.48.cn/'; // 语音回复的地址不完整时补成完整的（和 ../room/roomSearchText 的 voiceReplyOf 一样）

/* 请求哪个地址：有 cursor 就只拿那之后转好的，没有就从头拿（接口约定 cursor 传 0 是从头） */
export function voicesEndpoint(cursor: string | undefined, limit: number = PAGE_LIMIT): string {
  const params: URLSearchParams = new URLSearchParams();

  params.set('cursor', cursor || FIRST_CURSOR);
  params.set('limit', String(limit));

  return `/opinion/voices?${ params.toString() }`;
}

/* 接口给的 cursor 能不能用（非空的字符串；数字也收下，转成字符串） */
export function cleanCursor(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);

  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

/**
 * 整理接口给的一条：缺地址、缺房间、缺时间的不要。语音回复的地址补成完整的，这样和本机那条消息算出来的地址一样
 */
export function cleanVoice(raw: unknown): ServerVoiceRecord | undefined {
  if (!raw || typeof raw !== 'object') return undefined;

  const item: Record<string, unknown> = raw as Record<string, unknown>;
  const serverId: number = Number(item.serverId);
  const t: number = Number(item.t);

  if (typeof item.url !== 'string' || item.url === '' || typeof item.text !== 'string') return undefined;

  if (!Number.isFinite(serverId) || serverId <= 0 || !Number.isFinite(t) || t <= 0) return undefined;

  const kind: 'audio' | 'audio_reply' = item.kind === 'audio_reply' ? 'audio_reply' : 'audio';
  let url: string = item.url;

  if (kind === 'audio_reply') {
    try {
      url = new URL(url, VOICE_REPLY_BASE).href;
    } catch {
      return undefined;
    }
  }

  const channelId: number = Number(item.channelId);
  const duration: number = Number(item.duration);
  const doneAt: number = Number(item.doneAt);

  return {
    url,
    text: item.text.trim(),
    kind,
    serverId,
    channelId: Number.isFinite(channelId) && channelId > 0 ? channelId : undefined,
    member: typeof item.member === 'string' ? item.member : '',
    t,
    duration: item.duration !== null && Number.isFinite(duration) && duration > 0 ? duration : null,
    doneAt: Number.isFinite(doneAt) && doneAt > 0 ? doneAt : t
  };
}

/* 一页里能用的那些 */
export function cleanVoices(page: ServerVoicesPage): Array<ServerVoiceRecord> {
  const list: Array<ServerVoiceRecord> = [];

  for (const raw of Array.isArray(page.voices) ? page.voices : []) {
    const voice: ServerVoiceRecord | undefined = cleanVoice(raw);

    voice && list.push(voice);
  }

  return list;
}

/* 现在该不该拉：没拉过马上拉；上次没拉成 5 分钟后再试，拉成了 30 分钟后再拉 */
export function voicePollDue(lastAttemptAt: number | undefined, failed: boolean, now: number): boolean {
  if (lastAttemptAt === undefined) return true;

  return now - lastAttemptAt >= (failed ? RETRY_INTERVAL_MS : POLL_INTERVAL_MS);
}

/**
 * 一页页拉到没有为止。每拉到一页，连同这一页之后的游标交给 onPage 存下来；它返回 false（没存成）就停在这一页之前。
 * @return 拉到哪个游标了（没存成的那一页不算）、拉到多少条、是不是都存成了
 */
export async function drainVoices(
  fetchPage: (cursor: string | undefined) => Promise<ServerVoicesPage>,
  start: string | undefined,
  onPage: (voices: Array<ServerVoiceRecord>, next: string | undefined) => Promise<boolean>,
  maxPages: number = MAX_PAGES
): Promise<{ cursor: string | undefined; count: number; pages: number; saved: boolean }> {
  let cursor: string | undefined = start;
  let count: number = 0;
  let pages: number = 0;

  while (pages < maxPages) {
    const page: ServerVoicesPage = await fetchPage(cursor);
    const voices: Array<ServerVoiceRecord> = cleanVoices(page);

    const next: string | undefined = cleanCursor(page.cursor);

    pages += 1;

    if (!(await onPage(voices, next))) return { cursor, count, pages, saved: false };

    const stuck: boolean = next === undefined || next === cursor; // 游标没往前走：再拉也是同一页

    count += voices.length;
    cursor = next ?? cursor;

    if (page.more !== true || stuck) break;
  }

  return { cursor, count, pages, saved: true };
}

/**
 * 找一条语音转好的字：按给的几个键依次找（先是语音的标识，再是语音地址），第一个有的就是。
 * texts 是 ./transcriptCache 的 getAllTranscripts 给的那张表
 */
export function pickTranscript(texts: Map<string, string>, keys: Array<string | undefined>): string | undefined {
  for (const key of keys) {
    if (key === undefined || key === '') continue;

    const text: string | undefined = texts.get(key);

    if (text !== undefined) return text;
  }

  return undefined;
}
