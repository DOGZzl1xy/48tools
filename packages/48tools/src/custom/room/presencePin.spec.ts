import { EventEmitter } from 'node:events';
import type * as https from 'node:https';
import * as tls from 'node:tls';
import { createPinnedAgent, ServerApiError } from '../server/serverClient';

/**
 * 证书指纹校验和 TLS 会话复用：
 *   - 复用的连接不重发证书，getPeerCertificate() 是空的；以前会被当成「指纹不符」
 *   - 现在：agent 不缓存会话、tls.connect 不传 session（每次都完整握手），万一复用了就信任首次握手的校验结果
 * 用假的 tls.connect 模拟握手结果，不连任何真实服务器。
 */
const PIN: string = 'AB'.repeat(32);

class FakeTlsSocket extends EventEmitter {
  public destroyed: boolean = false;

  constructor(private readonly fingerprint: string | undefined, private readonly reused: boolean) {
    super();
  }

  getPeerCertificate(): Partial<tls.PeerCertificate> {
    return this.fingerprint ? { fingerprint256: this.fingerprint } : {};
  }

  isSessionReused(): boolean {
    return this.reused;
  }

  destroy(): void {
    this.destroyed = true;
  }
}

interface Handshake { err: Error | null; socket: FakeTlsSocket; options: tls.ConnectionOptions }

type CreateConnection = (options: https.RequestOptions, cb: (err: Error | null, stream?: unknown) => void) => unknown;

function handshake(fingerprint: string | undefined, reused: boolean): Promise<Handshake> {
  const socket: FakeTlsSocket = new FakeTlsSocket(fingerprint, reused);
  let options: tls.ConnectionOptions = {};
  const spy: jest.SpyInstance = jest.spyOn(tls, 'connect').mockImplementation(((opts: tls.ConnectionOptions): FakeTlsSocket => {
    options = opts;
    setImmediate((): void => {
      socket.emit('secureConnect');
    });

    return socket;
  }) as unknown as typeof tls.connect);
  const agent: https.Agent = createPinnedAgent(undefined, PIN);

  return new Promise((resolve: (value: Handshake) => void): void => {
    (agent as unknown as { createConnection: CreateConnection }).createConnection({ host: 'example.test', port: 8443 }, (err: Error | null): void => {
      spy.mockRestore();
      resolve({ err, socket, options });
    });
  });
}

describe('createPinnedAgent', function(): void {
  test('agent 不缓存 TLS 会话，tls.connect 不带 session（每次都完整握手、每次都能拿到证书）', async function(): Promise<void> {
    const agent: https.Agent = createPinnedAgent(undefined, PIN);

    expect((agent as unknown as { maxCachedSessions: number }).maxCachedSessions).toBe(0);

    const result: Handshake = await handshake(PIN.match(/../g)!.join(':'), false);

    expect(result.err).toBeNull();
    expect(result.options.session).toBeUndefined();
    expect(result.options.rejectUnauthorized).toBe(false);
  });

  test('完整握手：指纹对 → 放行；指纹不对或拿不到证书 → 断开', async function(): Promise<void> {
    const wrong: { err: Error | null; socket: FakeTlsSocket } = await handshake('CD'.repeat(32), false);

    expect(wrong.err).toBeInstanceOf(ServerApiError);
    expect(wrong.socket.destroyed).toBe(true);

    const empty: { err: Error | null; socket: FakeTlsSocket } = await handshake(undefined, false);

    expect(empty.err).toBeInstanceOf(ServerApiError);
    expect(empty.socket.destroyed).toBe(true);
  });

  test('会话复用拿不到证书时不误判成指纹不符；复用但拿到了错的证书照样断开', async function(): Promise<void> {
    const reusedEmpty: { err: Error | null; socket: FakeTlsSocket } = await handshake(undefined, true);

    expect(reusedEmpty.err).toBeNull();
    expect(reusedEmpty.socket.destroyed).toBe(false);

    const reusedWrong: { err: Error | null; socket: FakeTlsSocket } = await handshake('CD'.repeat(32), true);

    expect(reusedWrong.err).toBeInstanceOf(ServerApiError);
  });
});
