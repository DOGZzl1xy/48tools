import * as crypto from 'node:crypto';
import type * as http from 'node:http';
import * as https from 'node:https';
import type * as net from 'node:net';
import {
  fingerprintFromPem,
  requestServerJson,
  resetServerAgentForTest,
  ServerApiError,
  type ServerClientConfig
} from './serverClient';
import { getServerHealth, resetServerHealthForTest } from './serverHealth';

/**
 * 连接复用（keep-alive）和证书指纹：起一个本机的 HTTPS 假服务，证书在测试里现做（自签，只给 127.0.0.1 用，不进仓库）。
 *   - 两次请求只握手一次（数服务器的 secureConnection）
 *   - 指纹不对：连接断开，请求头（带密钥的 Authorization）根本没发出去
 *   - 复用的连接已经被服务器关掉：GET 换新连接重发一次并成功；POST 不重发
 *   - 空闲太久（睡过一觉）：不拿旧连接去发
 */

/* DER 编码：类型 + 长度 + 内容（这里的长度都不超过 65535） */
function der(tag: number, ...parts: Array<Buffer>): Buffer {
  const body: Buffer = Buffer.concat(parts);
  const len: number = body.length;
  const head: Array<number> = len < 0x80 ? [len] : (len < 0x100 ? [0x81, len] : [0x82, len >> 8, len & 0xff]);

  return Buffer.concat([Buffer.from([tag, ...head]), body]);
}

/* 现做一张自签证书（X.509 v1，EC P-256，ecdsa-with-SHA256），不依赖 openssl 命令 */
function selfSignedCert(): { key: string; cert: string } {
  const { privateKey, publicKey }: crypto.KeyPairKeyObjectResult = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const ecdsaWithSha256: Buffer = der(0x30, der(0x06, Buffer.from([0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02])));
  const name: Buffer = der(0x30, der(0x31, der(0x30, der(0x06, Buffer.from([0x55, 0x04, 0x03])), der(0x0c, Buffer.from('127.0.0.1')))));
  const utcTime: (ms: number) => Buffer = (ms: number): Buffer => der(0x17, Buffer.from(`${ new Date(ms).toISOString().replace(/[-:T]/g, '').slice(2, 14) }Z`));
  const tbs: Buffer = der(0x30,
    der(0x02, Buffer.from([0x01])),
    ecdsaWithSha256,
    name,
    der(0x30, utcTime(Date.now() - 86_400_000), utcTime(Date.now() + 86_400_000)),
    name,
    publicKey.export({ type: 'spki', format: 'der' }));
  const signature: Buffer = crypto.sign('sha256', tbs, privateKey);
  const certDer: Buffer = der(0x30, tbs, ecdsaWithSha256, der(0x03, Buffer.from([0x00]), signature));
  const body: string = certDer.toString('base64').match(/.{1,64}/g)!.join('\n');

  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
    cert: `-----BEGIN CERTIFICATE-----\n${ body }\n-----END CERTIFICATE-----\n`
  };
}

interface Seen { method: string; url: string; auth?: string }

describe('serverClient：连接复用和证书指纹（本机 HTTPS 假服务）', function(): void {
  let server: https.Server;
  let config: ServerClientConfig;
  let handshakes: number = 0;
  let dropNextReused: boolean = false; // 下一个从复用的连接进来的请求：不回应，直接断开（模拟这条连接服务器那边已经关了）
  const seen: Array<Seen> = [];
  const served: WeakMap<net.Socket, number> = new WeakMap();

  beforeAll(async function(): Promise<void> {
    const { key, cert }: { key: string; cert: string } = selfSignedCert();

    server = https.createServer({ key, cert }, (req: http.IncomingMessage, res: http.ServerResponse): void => {
      const count: number = (served.get(req.socket) ?? 0) + 1;

      served.set(req.socket, count);
      seen.push({ method: req.method ?? '', url: req.url ?? '', auth: req.headers.authorization });

      if (dropNextReused && count > 1) {
        dropNextReused = false;
        req.socket.destroy();

        return;
      }

      req.resume();
      req.on('end', (): void => {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ ok: true, url: req.url }));
      });
    });
    server.on('secureConnection', (): void => {
      handshakes += 1;
    });
    await new Promise<void>((resolve: () => void): void => {
      server.listen(0, '127.0.0.1', resolve);
    });

    const port: number = (server.address() as { port: number }).port;

    config = { baseUrl: `https://127.0.0.1:${ port }`, apiKey: 'test-key', certPin: fingerprintFromPem(cert) };
  });

  afterAll(async function(): Promise<void> {
    resetServerAgentForTest();
    server.closeAllConnections();
    await new Promise<void>((resolve: () => void): void => {
      server.close((): void => resolve());
    });
  });

  beforeEach(function(): void {
    resetServerAgentForTest();
    server.closeAllConnections();
    resetServerHealthForTest();
    handshakes = 0;
    dropNextReused = false;
    seen.length = 0;
  });

  afterEach(function(): void {
    jest.restoreAllMocks();
  });

  test('先后两次请求共用一条 TLS 连接：只握手一次，每次都带密钥', async function(): Promise<void> {
    expect(await requestServerJson('GET', '/presence?userId=u1', { config })).toEqual({ ok: true, url: '/presence?userId=u1' });
    expect(await requestServerJson('GET', '/live/events?since=0', { config })).toEqual({ ok: true, url: '/live/events?since=0' });

    expect(handshakes).toBe(1);
    expect(seen.map((s: Seen): string => s.url)).toEqual(['/presence?userId=u1', '/live/events?since=0']);
    expect(seen.every((s: Seen): boolean => s.auth === 'Bearer test-key')).toBe(true);
  });

  test('证书指纹不对：断开连接，Authorization 根本没发出去，也不重发；换回对的指纹照常连', async function(): Promise<void> {
    const wrong: ServerClientConfig = { ...config, certPin: 'AB'.repeat(32) };

    await expect(requestServerJson('GET', '/presence?userId=u1', { config: wrong })).rejects.toThrow(/证书指纹不匹配/);
    await expect(requestServerJson('GET', '/presence?userId=u1', { config: wrong })).rejects.toThrow(ServerApiError);
    expect(seen).toEqual([]);
    expect(getServerHealth().link).toBe('unreachable');

    expect(await requestServerJson('GET', '/presence?userId=u1', { config })).toEqual({ ok: true, url: '/presence?userId=u1' });
    expect(seen).toEqual([{ method: 'GET', url: '/presence?userId=u1', auth: 'Bearer test-key' }]);
  });

  test('复用的连接已经被服务器关掉：GET 换一条新连接重发一次，成功，状态不记成连不上', async function(): Promise<void> {
    await requestServerJson('GET', '/presence?userId=u1', { config });
    dropNextReused = true;

    expect(await requestServerJson('GET', '/events?since=0', { config })).toEqual({ ok: true, url: '/events?since=0' });
    expect(handshakes).toBe(2); // 第二条是重发时新开的，照样完整握手、核对指纹
    expect(seen.map((s: Seen): string => s.url)).toEqual(['/presence?userId=u1', '/events?since=0', '/events?since=0']);
    expect(getServerHealth().link).toBe('ok');
  });

  test('POST 遇到同样的情况不自动重发（由在线状态那边下一轮再发）', async function(): Promise<void> {
    await requestServerJson('GET', '/presence?userId=u1', { config });
    dropNextReused = true;

    await expect(requestServerJson('POST', '/list', { config, body: { userId: 'u1', members: [] } })).rejects.toThrow(ServerApiError);
    expect(seen.filter((s: Seen): boolean => s.method === 'POST')).toHaveLength(1);

    // 下一次请求新开连接，照常成功
    expect(await requestServerJson('GET', '/presence?userId=u1', { config })).toEqual({ ok: true, url: '/presence?userId=u1' });
  });

  test('空闲超过 30 秒还留着的连接（电脑睡过一觉）：不拿它去发，新开一条', async function(): Promise<void> {
    const start: number = Date.now();

    await requestServerJson('GET', '/presence?userId=u1', { config });
    jest.spyOn(Date, 'now').mockReturnValue(start + (10 * 60_000));
    await requestServerJson('GET', '/presence?userId=u1', { config });

    expect(handshakes).toBe(2);
    expect(seen).toHaveLength(2);
  });
});
