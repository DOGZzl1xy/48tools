import { useSyncExternalStore } from 'react';

/**
 * 服务器现在连得怎么样。./serverClient 每发完一次请求在这里记一笔，状态面板（../status/StatusPanel）读它。
 * 分开记三种情况，因为处理办法不一样：
 *   - 连不上（网络、服务器没开、证书指纹不对）：等它恢复，或者检查网络
 *   - 密钥不对（401）或者过期、被收回（403 expired / revoked）：这台设备的密钥要换
 *   - 这把密钥没有这项权限（403 forbidden）：只有那一项功能用不了，别的不受影响
 */
export type ServerLink = 'unknown' | 'ok' | 'unreachable' | 'unauthorized';

export interface ServerHealth {
  link: ServerLink;
  lastOkAt?: number;
  lastErrorAt?: number;
  lastError?: string;
  denied: Array<string>; // 这把密钥用不了的功能（接口路径的第一段：opinion、live、pack……）
}

let state: ServerHealth = { link: 'unknown', denied: [] };
const listeners: Set<() => void> = new Set();

function setState(next: ServerHealth): void {
  state = next;

  for (const listener of listeners) listener();
}

/* 接口属于哪一项功能：/opinion/voices?x=1 → opinion */
export function serverArea(endpoint: string): string {
  return endpoint.replace(/^\/+/, '').split(/[/?#]/)[0] || 'root';
}

/**
 * 记一次请求的结果
 * @param { string } endpoint - 接口路径
 * @param { number | undefined } status - HTTP 状态码；没连上时是 undefined
 * @param { string } [text] - 出错时服务器返回的内容，或者网络错误的说明
 */
export function noteServerResult(endpoint: string, status: number | undefined, text?: string, now: number = Date.now()): void {
  const area: string = serverArea(endpoint);

  if (status !== undefined && status >= 200 && status < 300) {
    const denied: Array<string> = state.denied.includes(area) ? state.denied.filter((item: string): boolean => item !== area) : state.denied;

    // 一分钟里只通知一次界面：在线状态每 25 秒问一次，没必要每次都重画
    if (state.link === 'ok' && denied === state.denied && now - (state.lastOkAt ?? 0) < 60_000) return;

    setState({ ...state, link: 'ok', lastOkAt: now, denied });

    return;
  }

  const error: string = (text ?? '').slice(0, 160);

  if (status === 403 && !/expired|revoked/.test(error)) {
    // 密钥是对的，只是没有这一项的权限
    setState({ ...state, link: 'ok', lastOkAt: now, denied: state.denied.includes(area) ? state.denied : [...state.denied, area] });

    return;
  }

  if (status === 401 || status === 403) {
    setState({ ...state, link: 'unauthorized', lastErrorAt: now, lastError: /expired/.test(error) ? '这台设备的密钥过期了' : (/revoked/.test(error) ? '这台设备的密钥被收回了' : '密钥不对') });

    return;
  }

  // 502、504：nginx 在，后面的服务没起来；也算连不上
  setState({ ...state, link: 'unreachable', lastErrorAt: now, lastError: status ? `服务器返回 ${ status }` : (error || '连不上') });
}

export function getServerHealth(): ServerHealth {
  return state;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);

  return (): void => {
    listeners.delete(listener);
  };
}

export function useServerHealth(): ServerHealth {
  return useSyncExternalStore(subscribe, getServerHealth);
}

export function resetServerHealthForTest(): void {
  state = { link: 'unknown', denied: [] };
}
