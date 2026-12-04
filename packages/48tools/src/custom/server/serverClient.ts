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
 * 构造带证书 pin 校验的 https.Agent：握手通过且指纹一致后才把连接交给 http 层发送请求头。
 * TLS 会话复用时对端不重发证书，getPeerCertificate() 会是空的、拿不到指纹（会被误判成指纹不符）。
 * 所以这里不缓存会话（maxCachedSessions: 0，tls.connect 也不传 session），每次都完整握手、每次都校验指纹。
 */
export function createPinnedAgent(certPem: string | undefined, expectedPin: string): https.Agent {
  const agent: https.Agent = new https.Agent({ keepAlive: false, maxCachedSessions: 0 });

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

  const expectedPin: string | undefined = isHttps ? normalizePin(config.certPin) || undefined : undefined;
  const agent: https.Agent | undefined = isHttps && expectedPin ? createPinnedAgent(config.certPem, expectedPin) : undefined;

  return await new Promise<T>((resolve: (value: T) => void, reject: (reason: unknown) => void): void => {
    const transport: typeof https | typeof http = isHttps ? https : http;
    const req: http.ClientRequest = transport.request(url, {
      method,
      headers,
      agent,
      ca: !agent && isHttps && config.certPem ? config.certPem : undefined,
      rejectUnauthorized: isHttps ? true : undefined
    }, (res: http.IncomingMessage): void => {
      const chunks: Array<Buffer> = [];

      res.on('data', (chunk: Buffer): void => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });
      res.on('end', (): void => {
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
      });
    });

    req.setTimeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, (): void => {
      req.destroy(new ServerApiError('连服务器超时'));
    });
    req.on('error', (err: Error): void => {
      noteServerResult(endpoint, undefined, err.message);
      reject(err instanceof ServerApiError ? err : new ServerApiError(err.message));
    });

    if (payload !== undefined) req.write(payload);

    req.end();
  });
}
