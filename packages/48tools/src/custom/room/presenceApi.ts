import { requestServerJson, ServerApiError, type ServerClientConfig } from '../server/serverClient';

/**
 * 在线状态和直播间进出的接口（服务器的 /list、/presence、/events、/live/*、/health）。
 * 怎么连服务器（地址、密钥、证书指纹）在 ../server/serverClient；客户端不碰云信 SDK，不做关注操作，不解析成员 accid。
 */
export interface ListMemberInput {
  ownerId: number;
  name: string;
  serverId?: number;
}

export interface ListTrackedMember {
  ownerId: number;
  name: string;
  serverId?: number;
  accid: string;
}

export interface ListPendingMember {
  ownerId: number;
  name: string;
  serverId?: number;
  reason?: string;
}

export interface ListSyncResponse {
  ok: boolean;
  userId: string;
  unionSize: number;
  tracked: Array<ListTrackedMember>;
  pending: Array<ListPendingMember>;
}

export interface PresenceLinkInfo {
  connected: boolean;              // 在线列表连接是不是好的；false 时所有人按「未知」显示
  mainConnected?: boolean;         // 收发言广播的主连接（次要信息）
  lastPollAt: number | null;
  node?: string | null;
  listNode?: string | null;
}

/* 最后一次心跳的来源：全局房间重连 / 发言 / 她自己在直播 / 她在看别人直播 */
export type PresenceHeartbeatSource = 'reconnect' | 'speak' | 'live-host' | 'live-watch';

export interface PresenceServerMember {
  ownerId: number;
  accid: string;
  name: string;
  serverId?: number;
  online: boolean;
  since: number | null;            // 在线 = 这一段的上线时刻；离线 = 下线时刻（最后一次心跳）
  stale: boolean;                  // true = 状态未知，不要当成离线
  lastSeenAt?: number | null;      // 最后一次心跳的时间
  source?: PresenceHeartbeatSource | string | null;
}

export interface PresenceResponse {
  serverTime: number;
  link: PresenceLinkInfo;
  members: Array<PresenceServerMember>;
}

export interface PresenceServerEvent {
  t: number;
  accid: string;
  ownerId: number;
  name: string;
  online: boolean;
  durationMs?: number;             // 下线事件带：这一段在线时长
}

/* GET /live/now 里的一场直播 */
export interface LiveServerSession {
  liveId: string;
  hostName: string;
  hostUserId: number;
  liveType: number;                // 1 = 视频，2 = 电台
  title?: string;
  viewers: number | null;          // 真实在线人数，偶尔为 null
  connected: boolean;
  lastPollAt?: number | null;
}

/* GET /live/now 里「名单成员正在看谁的直播」 */
export interface LiveServerWatching {
  accid: string;
  name: string;
  liveId: string;
  hostName: string;
  hostUserId: number;
  since: number;
  lastSeen: number;
}

export interface LiveNowResponse {
  serverTime: number;
  listOk: boolean;                 // 直播列表是否正常刷新；false 时数据可能过时，界面显示「暂不可用」
  lives: Array<LiveServerSession>;
  watching: Array<LiveServerWatching>;
}

export interface LiveServerEvent {
  t: number;
  type: 'enter' | 'leave';
  accid: string;
  name: string;
  liveId: string;
  hostName: string;
  hostUserId: number;
  liveType: number;
  enter: number;
  durationMs?: number;
  reason?: 'left' | 'live_end' | string;
  estimated?: boolean;
}

export interface LiveEventsResponse {
  serverTime: number;
  retentionMs: number;
  events: Array<LiveServerEvent>;
}

export interface PresenceEventsResponse {
  serverTime: number;
  retentionMs: number;
  events: Array<PresenceServerEvent>;
}

export interface PresenceHealthResponse {
  ok: boolean;
  uptime?: number;
  connected?: boolean;
  union?: number;
  users?: number;
  members?: number;
  lastPollAt?: number | null;
}

const LIST_PUSH_TIMEOUT_MS: number = 75_000; // POST /list 服务端需按 diff 解析新成员，超时给 ≥60s

/* POST /list —— 推送某用户的完整关注清单（全量，服务端自行 diff；超时 ≥60s） */
export function pushFollowList(
  userId: string,
  members: Array<ListMemberInput>,
  config?: ServerClientConfig
): Promise<ListSyncResponse> {
  if (!userId) return Promise.reject(new ServerApiError('缺少 userId', 400));

  const cleaned: Array<ListMemberInput> = members.map((item: ListMemberInput): ListMemberInput => (
    item.serverId === undefined
      ? { ownerId: item.ownerId, name: item.name }
      : { ownerId: item.ownerId, name: item.name, serverId: item.serverId }
  ));

  return requestServerJson<ListSyncResponse>('POST', '/list', {
    config,
    auth: true,
    body: { userId, members: cleaned },
    timeoutMs: LIST_PUSH_TIMEOUT_MS
  });
}

/* GET /presence?userId=<id> —— 拉取该用户追踪成员的在线快照 */
export function fetchPresence(options: {
  userId?: string;
  config?: ServerClientConfig;
} = {}): Promise<PresenceResponse> {
  const params: URLSearchParams = new URLSearchParams();

  if (options.userId) params.set('userId', options.userId);

  const query: string = params.toString();
  const endpoint: string = query ? `/presence?${ query }` : '/presence';

  return requestServerJson<PresenceResponse>('GET', endpoint, { config: options.config, auth: true });
}

/* GET /events?since=<ms>&userId=<id>&accid=<可选> —— 近 7 天上下线事件（升序），用于补齐时间线 */
export function fetchPresenceEvents(options: {
  since?: number;
  userId?: string;
  accid?: string;
  config?: ServerClientConfig;
} = {}): Promise<PresenceEventsResponse> {
  const params: URLSearchParams = new URLSearchParams();

  if (options.since !== undefined && Number.isFinite(options.since) && options.since >= 0) {
    params.set('since', String(Math.floor(options.since)));
  }

  if (options.userId) params.set('userId', options.userId);

  if (options.accid) params.set('accid', options.accid);

  const query: string = params.toString();
  const endpoint: string = query ? `/events?${ query }` : '/events';

  return requestServerJson<PresenceEventsResponse>('GET', endpoint, { config: options.config, auth: true });
}

/* GET /live/now?userId=<id> —— 正在直播的场次 + 名单成员正在看谁的直播 */
export function fetchLiveNow(options: {
  userId?: string;
  config?: ServerClientConfig;
} = {}): Promise<LiveNowResponse> {
  const params: URLSearchParams = new URLSearchParams();

  if (options.userId) params.set('userId', options.userId);

  const query: string = params.toString();

  return requestServerJson<LiveNowResponse>('GET', query ? `/live/now?${ query }` : '/live/now', { config: options.config, auth: true });
}

/* GET /live/events?since=<ms>&userId=<id>&accid=&limit= —— 近 7 天直播间进出事件（升序） */
export function fetchLiveEvents(options: {
  since?: number;
  userId?: string;
  accid?: string;
  limit?: number;
  config?: ServerClientConfig;
} = {}): Promise<LiveEventsResponse> {
  const params: URLSearchParams = new URLSearchParams();

  if (options.since !== undefined && Number.isFinite(options.since) && options.since >= 0) {
    params.set('since', String(Math.floor(options.since)));
  }

  if (options.userId) params.set('userId', options.userId);

  if (options.accid) params.set('accid', options.accid);

  if (options.limit !== undefined && Number.isFinite(options.limit) && options.limit > 0) {
    params.set('limit', String(Math.floor(options.limit)));
  }

  const query: string = params.toString();

  return requestServerJson<LiveEventsResponse>('GET', query ? `/live/events?${ query }` : '/live/events', { config: options.config, auth: true });
}

/* GET /health —— 健康检查（默认不带鉴权头） */
export function fetchPresenceHealth(
  config?: ServerClientConfig,
  options: { auth?: boolean } = {}
): Promise<PresenceHealthResponse> {
  return requestServerJson<PresenceHealthResponse>('GET', '/health', { config, auth: options.auth ?? false });
}
