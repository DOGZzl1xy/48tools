import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as https from 'node:https';
import * as net from 'node:net';
import * as path from 'node:path';
import * as tls from 'node:tls';
import { noteServerResult } from './serverHealth';
import { getLocalConfigRoot, getPocket48LocalConfig, type Pocket48LocalConfig } from '../pocket48Proxy/pocket48Proxy';

/**
 * 连自己那台服务器的 HTTPS 客户端。在线状态、成员名单、内容包、舆情、直播间进出、语音文字都走它：
 *   - 服务器地址、这台设备的密钥和自签证书指纹全部来自本机 local/pocket48.json，不写进代码库
 *     （serverUrl / serverKey / serverCert / serverCertPin；以前叫 presenceUrl 这一组，还认）
 *   - 除 GET /health 外，请求统一带 Authorization: Bearer <key>
 *   - 严格证书 Pin：在 TLS 握手完成后、发送任何 HTTP 请求头之前校验对端证书 SHA-256 指纹，不符立即断开
 *   - 连接用完留着给下一次请求接着用（keep-alive，最多四条，空闲 30 秒就关）：新开的连接照样完整握手、核对指纹，复用的是核对过的那条
 *   - 复用的连接其实已经断了（请求一发出去就被断开、还没收到回应）时，GET 换一条新连接重发一次；POST 不自动重发
 *   - 直连服务器，不走口袋48 专用代理
 * 每次请求的结果记进 ./serverHealth（状态面板用）：连不上、密钥不对、这把密钥没有这项权限，分开记。
 * 各功能自己的接口函数放在各自的模块里（room/presenceApi、opinion/opinionApi、sync/…），这里只管怎么连。
 */
export interface ServerClientConfig {
  baseUrl: string;
  apiKey: string;
  certPem?: string;
  certPin?: string;
}

export class ServerApiError extends Error {
  public readonly statusCode?: number;

  constructor(message: string, statusCode?: number) {
    super(message);
    this.name = 'ServerApiError';
    this.statusCode = statusCode;
  }
}

const DEFAULT_TIMEOUT_MS: number = 15_000;
const IDLE_SOCKET_MS: number = 30_000; // 空闲的连接留多久：比 nginx 默认的 keepalive_timeout（75 秒）短，不拿服务器那边已经关掉的连接去发
const MAX_SOCKETS: number = 4;         // 同时最多开几条连接：慢的 POST /list（最长 75 秒）和下内容包同时在跑时，取在线状态不用排队
const DEFAULT_CERT_CANDIDATES: Array<string> = [
  path.join('local', 'presence', 'server.crt'),
  path.join('local', 'presence', 'cert.pem')
];
let warnedInsecure: boolean = false;

/* 服务地址能不能用：https 都可以；http 只允许本机（开发、测试时用） */
export function isAllowedServerUrl(baseUrl: string): boolean {
  let url: URL;

  try {
    url = new URL(baseUrl);
  } catch {
    return false;
  }

  if (url.protocol === 'https:') return true;

  return url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
}

/* 规范化 SHA-256 指纹：去掉冒号和空白并转大写 */
export function normalizePin(pin: string | undefined): string {
  return (pin ?? '').replace(/[^0-9a-fA-F]/g, '').toUpperCase();
}

/* 从 PEM 公钥证书提取规范化 SHA-256 指纹 */
export function fingerprintFromPem(pem: string): string {
  const cert: crypto.X509Certificate = new crypto.X509Certificate(pem);

  return normalizePin(cert.fingerprint256);
}

function resolveCertPem(configuredPath: string | undefined): string | undefined {
  const root: string | undefined = getLocalConfigRoot();
  const candidates: Array<string> = [];

  if (configuredPath && configuredPath.trim() !== '') {
    candidates.push(path.isAbsolute(configuredPath) || !root ? configuredPath.trim() : path.join(root, configuredPath.trim()));
  } else if (root) {
    for (const rel of DEFAULT_CERT_CANDIDATES) candidates.push(path.join(root, rel));
  }

  for (const file of candidates) {
    try {
      if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8');
    } catch { /* ignore unreadable cert */ }
  }

  return undefined;
}

/* 从本机 local/pocket48.json 读取服务配置；未配置时返回 undefined（功能静默不启用） */
export function getServerConfig(): ServerClientConfig | undefined {
  const local: Pocket48LocalConfig = getPocket48LocalConfig();
  const baseUrl: string = (local.serverUrl ?? local.presenceUrl ?? '').trim().replace(/\/+$/, '');
  const apiKey: string = (local.serverKey ?? local.presenceKey ?? '').trim();

  if (!baseUrl || !apiKey) return undefined;

  if (!isAllowedServerUrl(baseUrl)) {
    if (!warnedInsecure) {
      warnedInsecure = true;
      console.error('服务器地址必须以 https:// 开头（http 会把密钥明文发出去），这次不连服务器。请改 local/pocket48.json 的 serverUrl。');
    }

    return undefined;
  }

  const certPem: string | undefined = resolveCertPem(local.serverCert ?? local.presenceCert);
  let certPin: string | undefined = normalizePin(local.serverCertPin ?? local.presenceCertPin) || undefined;

  if (!certPin && certPem) {
    try {
      certPin = fingerprintFromPem(certPem);
    } catch (err) {
      console.error('解析服务器证书失败', err);
    }
  }

  return { baseUrl, apiKey, certPem, certPin };
}

/**
 * 构造带证书 pin 校验的 https.Agent：新开的连接握手通过且指纹一致后，才把连接交给 http 层发送请求头。
 * 连接用完留着复用（keepAlive）：复用的就是当初核对过指纹的那一条连接，不用再核对。
 * TLS 会话复用时对端不重发证书，getPeerCertificate() 会是空的、拿不到指纹（会被误判成指纹不符）。
 * 所以这里不缓存会话（maxCachedSessions: 0，tls.connect 也不传 session）：每条新开的连接都完整握手、都校验指纹。
 */
export function createPinnedAgent(certPem: string | undefined, expectedPin: string): https.Agent {
  const agent: https.Agent = new https.Agent({
    keepAlive: true,
    maxSockets: MAX_SOCKETS,
    maxFreeSockets: MAX_SOCKETS,
    timeout: IDLE_SOCKET_MS, // 连接空闲这么久就关（请求进行中的超时另由 requestServerJson 设）
    maxCachedSessions: 0
  });

  agent.createConnection = function(
    options: https.RequestOptions,
    callback?: (err: Error | null, stream: tls.TLSSocket) => void
  ): tls.TLSSocket | undefined {
    const host: string = String(options.host ?? options.hostname ?? '127.0.0.1');
    const port: number = Number(options.port ?? 443);
    let settled: boolean = false;

    const finish: (err: Error | null, stream?: tls.TLSSocket) => void = (err: Error | null, stream?: tls.TLSSocket): void => {
      if (settled) return;

      settled = true;
      callback?.(err, stream as tls.TLSSocket);
    };

    const socket: tls.TLSSocket = tls.connect({
      host,
      port,
      servername: net.isIP(host) ? undefined : host,
      ca: certPem,
      rejectUnauthorized: false // 由下方 secureConnect 在写任何 HTTP 字节前执行严格指纹 pin 校验
    });

    socket.once('error', (err: Error): void => finish(err));
    socket.once('close', (): void => finish(new Error('TLS 连接在校验完成前关闭')));
    socket.once('secureConnect', (): void => {
      const peer: tls.PeerCertificate = socket.getPeerCertificate(false);
      const actualPin: string = normalizePin(peer?.fingerprint256);

      // 不缓存会话，正常不会走到复用；万一复用了（拿不到证书），说明这个会话来自之前一次已校验过指纹的完整握手，放行
      if (!actualPin && socket.isSessionReused()) {
        finish(null, socket);

        return;
      }

      if (!actualPin || actualPin !== expectedPin) {
        const err: Error = new ServerApiError(`证书指纹不匹配（收到 ${ actualPin || '无' }）`);

        socket.destroy(err);
        finish(err);

        return;
      }

      finish(null, socket);
    });

    return undefined;
  };

  return agent;
}

interface PinnedPool {
  key: string;        // 服务器的 host:port|证书指纹
  agent: https.Agent;
  active: number;     // 正在用它发的请求
  lastUsedAt: number; // 上一次有请求开始或结束的时间（墙上时间）
}

let pinnedPool: PinnedPool | undefined;

/* 不再用这一个 agent：空闲的连接马上关掉，正在用的那几条用完就关、不再放回去 */
function retirePool(pool: PinnedPool): void {
  if (pinnedPool === pool) pinnedPool = undefined;

  pool.agent.keepSocketAlive = (): boolean => false;

  for (const sockets of Object.values(pool.agent.freeSockets)) {
    for (const socket of sockets ?? []) socket.destroy();
  }
}

/**
 * 连服务器用的 agent：整个程序共用一个，连接留着复用。
 * 地址或证书指纹变了（改了 local/pocket48.json）就换一个新的，旧的连接不再用。
 * 空闲超过 IDLE_SOCKET_MS 的连接本该已经关了，还在的话多半是电脑睡过一觉（睡着时计时器不走、墙上时间照走），
 * 服务器那边早就关掉了：这时也整个换新的，不拿旧连接去发。
 */
function acquirePinnedPool(url: URL, certPem: string | undefined, pin: string, now: number = Date.now()): PinnedPool {
  const key: string = `${ url.hostname }:${ url.port || '443' }|${ pin }`;

  if (pinnedPool) {
    const idleTooLong: boolean = pinnedPool.active === 0 && now - pinnedPool.lastUsedAt > IDLE_SOCKET_MS;

    if (pinnedPool.key === key && !idleTooLong) return pinnedPool;

    retirePool(pinnedPool);
  }

  const pool: PinnedPool = { key, agent: createPinnedAgent(certPem, pin), active: 0, lastUsedAt: now };

  pinnedPool = pool;

  return pool;
}

/* 测试用：关掉留着的连接 */
export function resetServerAgentForTest(): void {
  pinnedPool?.agent.destroy();
  pinnedPool = undefined;
}

/* 复用的连接其实已经断了：请求一发出去就被对方断开（ECONNRESET、EPIPE、socket hang up），还没收到任何回应 */
class StaleSocketError extends Error {}

function isStaleSocketError(err: Error): boolean {
  const code: string | undefined = (err as NodeJS.ErrnoException).code;

  return code === 'ECONNRESET' || code === 'EPIPE' || /socket hang up/i.test(err.message);
}

interface PreparedRequest {
  method: 'GET' | 'POST';
  endpoint: string;
  url: URL;
  headers: Record<string, string>;
  payload?: string;
  timeoutMs: number;
  certPem?: string;
  pin?: string; // https 且有指纹时才有：走共用的 pinned agent
}

/**
 * 发一次请求。retryable 时，如果是复用的连接、还没收到回应就被断开，用 StaleSocketError 拒绝（不记进 serverHealth），由调用方换新连接重发。
 * fresh：这一次一定新开连接（重发时用）。
 */
function sendOnce<T>(prepared: PreparedRequest, retryable: boolean, fresh: boolean): Promise<T> {
  const { method, endpoint, url, headers, payload, timeoutMs, certPem, pin }: PreparedRequest = prepared;
  const isHttps: boolean = url.protocol === 'https:';
  const pool: PinnedPool | undefined = pin ? acquirePinnedPool(url, certPem, pin) : undefined;
  const agent: https.Agent | false | undefined = pool ? pool.agent : (fresh ? false : undefined);

  if (pool) {
    pool.active += 1;
    pool.lastUsedAt = Date.now();
  }

  return new Promise<T>((resolve: (value: T) => void, reject: (reason: unknown) => void): void => {
    let settled: boolean = false;
    let responded: boolean = false;

    const settle: (action: () => void) => void = (action: () => void): void => {
      if (settled) return;

      settled = true;

      if (pool) {
        pool.active -= 1;
        pool.lastUsedAt = Date.now();
      }

      action();
    };

    const fail: (err: Error) => void = (err: Error): void => settle((): void => {
      noteServerResult(endpoint, undefined, err.message);
      reject(err instanceof ServerApiError ? err : new ServerApiError(err.message));
    });

    const transport: typeof https | typeof http = isHttps ? https : http;
    const req: http.ClientRequest = transport.request(url, {
      method,
      headers,
      agent,
      ca: !pool && isHttps && certPem ? certPem : undefined,
      rejectUnauthorized: isHttps ? true : undefined
    }, (res: http.IncomingMessage): void => {
      const chunks: Array<Buffer> = [];

      responded = true;
      res.on('data', (chunk: Buffer): void => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });
      res.on('end', (): void => settle((): void => {
        const status: number = res.statusCode ?? 0;
        const text: string = Buffer.concat(chunks).toString('utf8');

        noteServerResult(endpoint, status, status < 200 || status >= 300 ? text : undefined);

        if (status < 200 || status >= 300) {
          reject(new ServerApiError(`服务器返回 ${ status }${ text ? `: ${ text.slice(0, 160) }` : '' }`, status));

          return;
        }

        try {
          resolve(JSON.parse(text) as T);
        } catch (err) {
          reject(new ServerApiError(`服务器的响应不是有效的 JSON: ${ err instanceof Error ? err.message : String(err) }`, status));
        }
      }));
      // 回应收到一半连接断了：这时 req 不报错，不在这里收尾的话会一直等下去
      res.on('close', (): void => {
        if (!res.complete) fail(new ServerApiError('服务器的响应没收完连接就断了'));
      });
    });

    req.setTimeout(timeoutMs, (): void => {
      req.destroy(new ServerApiError('连服务器超时'));
    });
    req.on('error', (err: Error): void => {
      if (retryable && !responded && req.reusedSocket && isStaleSocketError(err)) {
        // 这一池连接多半都断了（比如刚睡醒）：整个换掉，重发时新开连接（完整握手、核对指纹）
        settle((): void => {
          if (pool) retirePool(pool);

          reject(new StaleSocketError(err.message));
        });

        return;
      }

      fail(err);
    });

    if (payload !== undefined) req.write(payload);

    req.end();
  });
}

export async function requestServerJson<T>(
  method: 'GET' | 'POST',
  endpoint: string,
  options: {
    config?: ServerClientConfig;
    body?: unknown;
    auth?: boolean;
    timeoutMs?: number;
  } = {}
): Promise<T> {
  const config: ServerClientConfig | undefined = options.config ?? getServerConfig();

  if (!config) throw new ServerApiError('还没有配置服务器');

  const url: URL = new URL(endpoint, `${ config.baseUrl }/`);
  const isHttps: boolean = url.protocol === 'https:';
  const payload: string | undefined = options.body === undefined ? undefined : JSON.stringify(options.body);
  const headers: Record<string, string> = {
    Accept: 'application/json'
  };

  if (options.auth !== false) headers.Authorization = `Bearer ${ config.apiKey }`;

  if (payload !== undefined) {
    headers['Content-Type'] = 'application/json; charset=utf-8';
    headers['Content-Length'] = String(Buffer.byteLength(payload, 'utf8'));
  }

  const prepared: PreparedRequest = {
    method,
    endpoint,
    url,
    headers,
    payload,
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    certPem: config.certPem,
    pin: isHttps ? normalizePin(config.certPin) || undefined : undefined
  };

  // 只有 GET 自动重发。POST 只有 /list（整份关注清单），服务器收到后要花时间解析新成员；发失败了由 room/presenceWatcher 下一轮带着最新的清单重发
  try {
    return await sendOnce<T>(prepared, method === 'GET', false);
  } catch (err) {
    if (!(err instanceof StaleSocketError)) throw err;

    return await sendOnce<T>(prepared, false, true);
  }
}
