/**
 * 舆情监测里不碰界面和网络的部分：接口的数据长什么样、把拉到的事件合进本机那份、要不要提醒、
 * 进行中还是已了结、翻页、多久拉一次、出错时怎么说。
 *
 * 服务器（独立服务，不在这个仓库里）把成员在口袋48 自己房间里说的话聚成一段一段，判严重度 1–5，
 * 同一场风波的好几段合成「一件事」。客户端只读：每 30 分钟拉一次有变化的事件（见 ./opinionWatcher）。
 */
export type OpinionUpdateKind = 'new' | 'continue' | 'escalate' | 'rejudge';

export interface OpinionMember {
  serverId: number;
  name: string;
  team: string;
}

/* 时间线上的一条 */
export interface OpinionUpdate {
  t: number;
  bj: string;
  kind: OpinionUpdateKind;
  severity: number;
  category: string;
  summary: string;
  quote: string;
  alert: boolean;
  episodeId: number;
}

/* 一件事 */
export interface OpinionIncident {
  id: number;
  severity: number;           // 到目前为止最高的严重度
  firstSeverity: number;
  category: string;
  summary: string;            // 最新进展
  quote: string;
  members: Array<OpinionMember>;
  startAt: number;
  startBj: string;
  lastAt: number;             // 最近一次动静
  lastBj: string;
  active: boolean;            // 拉的那一刻是不是还在进行；显示时不用它，用 activeUntil 和现在比
  activeUntil: number;
  episodes: number;
  alertAt: number | null;
  lastAlertAt: number | null; // 最近一次该提醒的时间：靠它判断要不要提醒
  updatedAt: number;
  rev: number;
  updates: Array<OpinionUpdate>; // 最新的在前
}

/* 图片、语音的原文件（口袋48 的 CDN，不用登录）。duration 是语音的秒数，图片没有 */
export interface OpinionMedia {
  kind: 'image' | 'audio';
  url: string;
  duration: number | null;
}

/* 一段里的一句原话 */
export interface OpinionMessage {
  t: number;
  bj: string;
  serverId: number;
  member: string;
  type: string;
  text: string;
  media?: OpinionMedia | null; // 服务器还没拿到地址时是 null，照旧显示 text
}

/* 一句原话拆开以后怎么显示（见 messageParts） */
export interface OpinionMessageParts {
  media?: OpinionMedia;  // 能直接显示 / 播放的图片、语音
  quote?: string;        // 回复：粉丝的那一句
  text: string;          // 她说的话；图片是看图的描述，语音是转出来的字。没有就是空的
  words?: string;        // 图片：图里的字
  machine: boolean;      // text 是机器看图、转写出来的（可能有错字），不是她打的字
  fallback: string;      // 图片、语音加载不出来时显示的那句（去掉引用以后的原文）
}

/* 挂在一件事上的一段：member 是一位成员连续发言，mention 是好几位成员提到同一人，topic 是好几位成员说到同一个词 */
export interface OpinionSegment {
  id: number;
  kind: string;
  key: string;
  member: string | null;
  startAt: number;
  endAt: number;
  startBj: string;
  endBj: string;
  count: number;
  severity: number;
  messages: Array<OpinionMessage>;
}

export interface OpinionDetail extends OpinionIncident {
  segments: Array<OpinionSegment>;
}

export interface OpinionListResponse {
  serverTime: number;
  cursor: number;
  more: boolean;
  minSeverity: number;
  incidents: Array<OpinionIncident>;
}

export interface OpinionHealth {
  ok: boolean;
  serverTime?: number;
  connected?: boolean;
  lastMessageAt?: number;
  uptimeSec?: number;
  today?: { judged: number; alerts: number; deepseekCalls: number; waiting: number };
  activeIncidents?: number;
}

/* 一次请求带什么参数：第一次（或者手动重拉）按小时数，之后按上次的 cursor */
export interface OpinionQuery {
  cursor?: number;
  hours?: number;
}

export const POLL_INTERVAL_MS: number = 30 * 60_000; // 每 30 分钟拉一次（用户定的：不做长连接）
export const RETRY_INTERVAL_MS: number = 5 * 60_000; // 上一次没拉成，5 分钟后再试
export const FIRST_HOURS: number = 24;               // 第一次拉最近 24 小时有更新的
export const MIN_SEVERITY: number = 2;               // 严重度 2 的也拉下来存着，页面上默认不显示
export const KEEP_DAYS: number = 14;                 // 本机留多久以内的事件
export const KEEP_MAX: number = 300;
const MAX_PAGES: number = 20;

function isIncident(value: unknown): value is OpinionIncident {
  return Boolean(value) && typeof value === 'object' && Number.isFinite((value as OpinionIncident).id);
}

/* 接口给的一件事：缺的列表补成空的，免得界面上到处判断 */
export function cleanIncident(raw: OpinionIncident): OpinionIncident {
  return {
    ...raw,
    members: Array.isArray(raw.members) ? raw.members : [],
    updates: Array.isArray(raw.updates) ? raw.updates : [],
    alertAt: raw.alertAt ?? null,
    lastAlertAt: raw.lastAlertAt ?? null
  };
}

/**
 * 要不要提醒：这件事的 lastAlertAt 比本机记的新，或者本机还没有这一件（而它到过提醒线）。
 * 新出来就到线的、升级以后到线的都算；只是延续的（时间线多了一条、最新进展变了、最近动静往后推了）不提醒。
 * 从来没到过提醒线的（lastAlertAt 是空的，比如只有严重度 2）不提醒。
 */
export function shouldAlert(local: OpinionIncident | undefined, incoming: OpinionIncident): boolean {
  if (incoming.lastAlertAt === null || incoming.lastAlertAt === undefined) return false;

  if (!local) return true;

  return incoming.lastAlertAt > (local.lastAlertAt ?? 0);
}

/* 本机那份只留最近的：太久没动静的、超出数量的去掉 */
export function pruneIncidents(incidents: Array<OpinionIncident>, now: number): Array<OpinionIncident> {
  const oldest: number = now - (KEEP_DAYS * 86_400_000);
  const kept: Array<OpinionIncident> = incidents.filter((item: OpinionIncident): boolean => item.lastAt >= oldest || item.activeUntil > now);

  if (kept.length <= KEEP_MAX) return kept;

  return [...kept].sort((a: OpinionIncident, b: OpinionIncident): number => b.lastAt - a.lastAt).slice(0, KEEP_MAX);
}

/**
 * 把拉到的事件合进本机那份：按 id 整条覆盖（同一件事每更新一次，就带着最新的完整状态再出现一次）。
 * 返回合并后的全部事件，和这次该提醒的那些（同一件在一批里出现几次只提醒一次）。
 */
export function mergeIncidents(
  local: Array<OpinionIncident>,
  incoming: Array<OpinionIncident>
): { incidents: Array<OpinionIncident>; alerts: Array<OpinionIncident> } {
  const byId: Map<number, OpinionIncident> = new Map();
  const alertIds: Set<number> = new Set();

  for (const item of local) byId.set(item.id, item);

  for (const raw of incoming ?? []) {
    if (!isIncident(raw)) continue;

    const item: OpinionIncident = cleanIncident(raw);

    if (shouldAlert(byId.get(item.id), item)) alertIds.add(item.id);

    byId.set(item.id, item);
  }

  const incidents: Array<OpinionIncident> = [...byId.values()];

  return {
    incidents,
    alerts: incidents.filter((item: OpinionIncident): boolean => alertIds.has(item.id))
  };
}

/* 进行中还是已了结：拿 activeUntil 和现在比，不用等下次拉 */
export function isActive(incident: OpinionIncident, now: number): boolean {
  return incident.activeUntil > now;
}

/* 到没到过提醒线 */
export function reachedAlertLine(incident: OpinionIncident): boolean {
  return incident.lastAlertAt !== null && incident.lastAlertAt !== undefined;
}

/* 页面上的顺序：最近有动静的在前；minor 为 false 时只留到过提醒线的 */
export function listIncidents(incidents: Array<OpinionIncident>, minor: boolean): Array<OpinionIncident> {
  return incidents
    .filter((item: OpinionIncident): boolean => minor || reachedAlertLine(item))
    .sort((a: OpinionIncident, b: OpinionIncident): number => (b.lastAt - a.lastAt) || (b.id - a.id));
}

/* 请求的地址（不带服务地址） */
export function incidentsEndpoint(query: OpinionQuery): string {
  const params: URLSearchParams = new URLSearchParams();

  if (query.cursor !== undefined) {
    params.set('cursor', String(query.cursor));
  } else {
    params.set('hours', String(query.hours ?? FIRST_HOURS));
  }

  params.set('minSeverity', String(MIN_SEVERITY));

  return `/opinion/incidents?${ params.toString() }`;
}

/**
 * 一页一页拉到没有为止：more 是 true 就用新的 cursor 接着拉。每拉到一页就交给 onPage（合并、存 cursor），
 * 这样拉到一半出错，前面几页也不白拉。返回最后的 cursor 和服务器的时间。
 */
export async function drainPages(
  fetchPage: (query: OpinionQuery) => Promise<OpinionListResponse>,
  start: OpinionQuery,
  onPage: (page: OpinionListResponse) => void,
  maxPages: number = MAX_PAGES
): Promise<{ cursor: number | undefined; serverTime: number | undefined; pages: number }> {
  let query: OpinionQuery = start;
  let cursor: number | undefined = start.cursor;
  let serverTime: number | undefined;
  let pages: number = 0;

  while (pages < maxPages) {
    const page: OpinionListResponse = await fetchPage(query);

    pages += 1;
    serverTime = Number.isFinite(page.serverTime) ? page.serverTime : serverTime;
    onPage(page);

    const next: number | undefined = Number.isFinite(page.cursor) ? page.cursor : undefined;
    const stuck: boolean = next === undefined || next === cursor; // cursor 没往前走：再拉也是同一页

    cursor = next ?? cursor;

    if (!page.more || stuck) break;

    query = { cursor };
  }

  return { cursor, serverTime, pages };
}

/* 该不该拉了：上次成功的过 30 分钟，上次没成的过 5 分钟；电脑休眠醒来后时间早过了，马上拉 */
export function pollDue(lastAttemptAt: number | undefined, failed: boolean, now: number): boolean {
  if (lastAttemptAt === undefined) return true;

  return now - lastAttemptAt >= (failed ? RETRY_INTERVAL_MS : POLL_INTERVAL_MS);
}

/* 出错时页面上怎么说 */
export function opinionErrorText(statusCode: number | undefined, message: string): string {
  if (statusCode === 401) return '舆情服务不认这把 key（401）：看一下 local/pocket48.json 的 presenceKey，要用管理用的那一把';

  if (statusCode === 502) return '舆情服务正在重启（502），过几分钟会自动再拉';

  if (statusCode === 500) return '舆情服务内部出错（500），过几分钟会自动再拉';

  if (statusCode === 404) return '服务器上没有舆情接口（404）：服务地址可能不对，或者那边还没装舆情服务';

  if (statusCode !== undefined) return `舆情服务返回 ${ statusCode }，过几分钟会自动再拉`;

  if (/指纹/.test(message)) return '服务器的证书和本机记的指纹对不上，没有发出请求：看一下 local/pocket48.json 的 presenceCertPin';

  if (/超时/.test(message)) return '舆情服务没有回应（超时），过几分钟会自动再拉';

  return `连不上舆情服务（${ message || '网络不通' }），过几分钟会自动再拉`;
}

export function memberNames(incident: OpinionIncident): string {
  return incident.members.map((member: OpinionMember): string => member.name).join('、') || '成员';
}

/* 列表里一行放不下几个名字：三位以上写「甲、乙 等 4 人」 */
export function shortNames(incident: OpinionIncident): string {
  const { members }: OpinionIncident = incident;

  if (members.length <= 2) return memberNames(incident);

  return `${ members[0].name }、${ members[1].name } 等 ${ members.length } 人`;
}

/* 弹出来的提醒写什么：一件的写它的最新进展，好几件的合成一条（第一次拉、隔了很久再开程序时会一次来好几件） */
export function alertNotice(alerts: Array<OpinionIncident>): { title: string; body: string } | undefined {
  if (alerts.length === 0) return undefined;

  const sorted: Array<OpinionIncident> = [...alerts].sort((a: OpinionIncident, b: OpinionIncident): number => (
    (b.severity - a.severity) || ((b.lastAlertAt ?? 0) - (a.lastAlertAt ?? 0))));

  if (sorted.length === 1) {
    const [only]: Array<OpinionIncident> = sorted;

    return {
      title: `舆情提醒：${ memberNames(only) }（${ only.category } · 严重度 ${ only.severity }）`,
      body: only.summary
    };
  }

  const lines: Array<string> = sorted.slice(0, 3).map((item: OpinionIncident): string => (
    `${ memberNames(item) }：${ item.category }（严重度 ${ item.severity }）`));

  if (sorted.length > 3) lines.push(`还有 ${ sorted.length - 3 } 件`);

  return { title: `舆情提醒：${ sorted.length } 件事到了提醒线`, body: lines.join('\n') };
}

const kindText: Record<string, string> = {
  new: '新出现',
  continue: '延续',
  escalate: '升级',
  rejudge: '重新判了一次'
};

/* 时间线上这一条是什么 */
export function updateKindText(kind: string): string {
  return kindText[kind] ?? kind;
}

/* 一段是什么：一位成员连续发言、好几位成员提到同一人、好几位成员说到同一个词 */
export function segmentTitle(segment: Pick<OpinionSegment, 'kind' | 'key' | 'member'>): string {
  if (segment.kind === 'member') return `${ segment.member || '成员' }连续发言`;

  if (segment.kind === 'mention') return `几位成员提到${ segment.member || segment.key || '同一人' }`;

  if (segment.kind === 'topic') return `几位成员说到「${ segment.key }」`;

  return segment.member || segment.key || segment.kind;
}

/* 页面上面那一行：服务现在怎么样（每一项一小段，页面上用「·」隔开）；connected 是 false 时第一项要标出来 */
export function healthParts(health: OpinionHealth | undefined): Array<string> {
  if (!health) return [];

  const parts: Array<string> = [health.connected === false ? '服务没连上口袋48，现在收不到新消息' : '服务在线'];

  if (health.today) parts.push(`今天判了 ${ health.today.judged } 段，提醒 ${ health.today.alerts } 次`);

  if (health.today && health.today.waiting > 0) parts.push(`${ health.today.waiting } 段等着判`);

  return parts;
}

/**
 * 回复类的原话，服务器补全以后是「回复「粉丝的昵称: 粉丝的话」 成员回的话」：拆成引用的那一句和成员自己说的。
 * 不是这个样子的原样返回。
 */
export function splitReply(text: string): { quote?: string; text: string } {
  const matched: RegExpMatchArray | null = text.match(/^回复「([\s\S]*?)」\s?([\s\S]*)$/);

  if (!matched || matched[1].trim() === '') return { text };

  return { quote: matched[1], text: matched[2] };
}

/* 接口给的 media 能不能用：只认图片和语音，地址只认 http(s)（别的一律当作没有，照旧显示文字） */
export function messageMedia(raw: unknown): OpinionMedia | undefined {
  if (!raw || typeof raw !== 'object') return undefined;

  const { kind, url, duration }: { kind?: unknown; url?: unknown; duration?: unknown } = raw as Record<string, unknown>;

  if ((kind !== 'image' && kind !== 'audio') || typeof url !== 'string' || !/^https?:\/\/\S+$/i.test(url)) return undefined;

  return { kind, url, duration: typeof duration === 'number' && Number.isFinite(duration) && duration > 0 ? duration : null };
}

const VOICE_TAG: RegExp = /^\[语音(?:\s*(\d+)\s*秒)?\]\s*/;      // 「[语音 12秒] 转出来的字」
const VOICE_TYPE: string = '音频';                              // 语音消息的 type；别的 type 带着语音的是语音回复
const VOICE_REPLY: string = '／ 她的语音：';                     // 语音回复转好以后：「回复「粉丝的话」 … ／ 她的语音：转出来的字」
const IMAGE_SEEN: RegExp = /^\[图片\]\s*([\s\S]*?)(?:；图里的字：「([\s\S]*)」)?$/; // 「[图片] 一句话描述；图里的字：「…」」
const PLACEHOLDER: RegExp = /^\[[^[\]]{1,12}\]$/;                // 「[图片消息]」「[语音回复]」「[图片，没看出来]」这类占位，不用显示

/**
 * 一句原话怎么显示：
 *   - 普通文字、回复：和以前一样（回复拆出粉丝的那一句）
 *   - 图片（media.kind 是 image）：显示图，text 是看图的描述，words 是图里的字；只有占位的（「[图片消息]」）text 是空的
 *   - 语音（media.kind 是 audio）：显示播放条，text 是转出来的字（去掉前面的「[语音 N秒]」）；
 *     语音回复（type 不是「音频」，或者带着引用、带着「／ 她的语音：」）：文字部分是粉丝的话，放进 quote，
 *     她说的只有「／ 她的语音：」后面那段
 * media 是 null（服务器还没拿到地址）或者不认识时，按文字显示，一个字不改。
 * 秒数优先用 media.duration，没有时从「[语音 N秒]」里读。
 */
export function messageParts(message: Pick<OpinionMessage, 'text' | 'media'> & { type?: string }): OpinionMessageParts {
  const raw: string = message.text ?? '';
  const media: OpinionMedia | undefined = messageMedia(message.media);
  const reply: { quote?: string; text: string } = splitReply(raw);

  if (!media) return { quote: reply.quote, text: reply.text, machine: false, fallback: reply.text };

  if (media.kind === 'image') {
    const seen: RegExpMatchArray | null = reply.text.match(IMAGE_SEEN);

    if (seen) return { media, quote: reply.quote, text: seen[1].trim(), words: seen[2]?.trim() || undefined, machine: true, fallback: reply.text };

    return { media, quote: reply.quote, text: PLACEHOLDER.test(reply.text.trim()) ? '' : reply.text, machine: false, fallback: reply.text };
  }

  // 语音
  const at: number = reply.text.lastIndexOf(VOICE_REPLY);
  const head: string = (at >= 0 ? reply.text.slice(0, at) : reply.text).trim();
  const said: string | undefined = at >= 0 ? reply.text.slice(at + VOICE_REPLY.length).trim() : undefined;
  const tag: RegExpMatchArray | null = head.match(VOICE_TAG);
  const rest: string = tag ? head.slice(tag[0].length).trim() : (PLACEHOLDER.test(head) ? '' : head);
  const seconds: number | null = media.duration ?? (tag?.[1] ? Number(tag[1]) : null);
  const isReply: boolean = said !== undefined || reply.quote !== undefined || (Boolean(message.type) && message.type !== VOICE_TYPE);

  // 语音回复：文字部分都是粉丝的话（放进引用），她说的只有「她的语音」后面转出来的那段，还没转好就是空的
  if (isReply) {
    return {
      media: { ...media, duration: seconds },
      quote: [reply.quote, rest].filter(Boolean).join('\n') || undefined,
      text: said ?? '',
      machine: Boolean(said),
      fallback: reply.text
    };
  }

  // 语音消息：标签后面就是转出来的字
  return { media: { ...media, duration: seconds }, text: rest, machine: Boolean(tag) && rest !== '', fallback: reply.text };
}

/* 侧边栏数字上显示的文字 */
export function badgeText(count: number): string {
  return count > 99 ? '99+' : String(count);
}
