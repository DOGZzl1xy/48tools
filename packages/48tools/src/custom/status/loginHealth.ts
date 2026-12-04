import { useSyncExternalStore } from 'react';

/**
 * 口袋48 的登录还有没有效。
 * 登录在别的设备上重新登过以后，这里存的 token 就作废了：接口照常返回 200，只是内容是空的，
 * 房间消息、未读数、录播列表都悄悄停掉，界面上什么都看不出来（2026-12-03 遇到过：一整天收不到消息）。
 *
 * 判断办法：所有口袋48 接口的请求都经过 ../pocket48Proxy/pocket48Got，带着 token 的请求回来以后在那里看一眼返回的状态码，
 * 是「登录失效」的就记到这里（notePocket48Response）。不另外发请求去探测。
 * 结果按 token 记：重新登录以后 token 变了，旧的「已失效」自动不算数。
 * 用的地方：./StatusPanel（状态面板）、./LoginExpiredBanner（页面顶上的提示）。
 */
export type LoginState = 'none' | 'unknown' | 'ok' | 'expired';

export interface LoginHealth {
  state: LoginState;
  okAt?: number;       // 上一次确认有效
  expiredAt?: number;  // 什么时候发现失效的
  message?: string;    // 接口当时说的话
}

/* 口袋48 说「登录失效」时的状态码：401004 是 token 作废（在别处登录过、退出过） */
const EXPIRED_STATUS: Set<number> = new Set([401004]);

interface TokenMark {
  token: string;
  at: number;
  message?: string;
}

let ok: TokenMark | undefined;
let expired: TokenMark | undefined;
let readToken: () => string | undefined = (): string | undefined => undefined;
let snapshot: LoginHealth = { state: 'unknown' };
const listeners: Set<() => void> = new Set();

function compute(): LoginHealth {
  let token: string | undefined;

  try {
    token = readToken();
  } catch { /* 存的登录信息坏了：当没登录 */ }

  if (!token) return { state: 'none' };

  if (expired?.token === token) return { state: 'expired', expiredAt: expired.at, message: expired.message, okAt: ok?.token === token ? ok.at : undefined };

  if (ok?.token === token) return { state: 'ok', okAt: ok.at };

  return { state: 'unknown' };
}

function refresh(): void {
  const next: LoginHealth = compute();

  if (next.state === snapshot.state && next.okAt === snapshot.okAt && next.expiredAt === snapshot.expiredAt) return;

  snapshot = next;

  for (const listener of listeners) listener();
}

/* 从哪里读现在的 token（程序启动时接上 utils/snh48 的 getPocket48Token） */
export function setLoginTokenReader(reader: () => string | undefined): void {
  readToken = reader;
  refresh();
}

/* 返回的内容是不是在说「登录失效」 */
export function isLoginExpiredBody(body: unknown): boolean {
  if (!body || typeof body !== 'object') return false;

  const { status, success }: { status?: unknown; success?: unknown } = body as { status?: unknown; success?: unknown };

  return success !== true && typeof status === 'number' && EXPIRED_STATUS.has(status);
}

/**
 * 一个带 token 的口袋48 请求回来了
 * @param { string } token - 这个请求用的 token
 * @param { unknown } body - 返回的内容（已经解析成对象的）
 */
export function notePocket48Response(token: string, body: unknown, now: number = Date.now()): void {
  if (!token || !body || typeof body !== 'object') return;

  const { status, success, message }: { status?: unknown; success?: unknown; message?: unknown } = body as Record<string, unknown>;

  if (isLoginExpiredBody(body)) {
    if (expired?.token !== token) expired = { token, at: now, message: typeof message === 'string' ? message : undefined };
  } else if (success === true && status === 200) {
    ok = { token, at: now };

    if (expired?.token === token) expired = undefined; // 同一个 token 又成功了：之前那次不算
  } else {
    return; // 别的错误（参数不对、接口变了）说明不了登录的状态
  }

  refresh();
}

export function getLoginHealth(): LoginHealth {
  return snapshot;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);

  // 登录、退出改的是 localStorage，这里不知道：每次有人开始看、以及之后每 15 秒，重新算一次
  refresh();

  const timer: ReturnType<typeof setInterval> = setInterval(refresh, 15_000);

  return (): void => {
    listeners.delete(listener);
    clearInterval(timer);
  };
}

export function useLoginHealth(): LoginHealth {
  return useSyncExternalStore(subscribe, getLoginHealth);
}

export function resetLoginHealthForTest(): void {
  ok = undefined;
  expired = undefined;
  snapshot = { state: 'unknown' };
  refresh();
}
