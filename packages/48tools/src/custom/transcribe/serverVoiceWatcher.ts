import { useSyncExternalStore } from 'react';
import { getServerConfig, requestServerJson, ServerApiError } from '../server/serverClient';
import { taskOk, taskFailed } from '../status/taskRegistry';
import { drainVoices, voicePollDue, voicesEndpoint, type ServerVoiceRecord, type ServerVoicesPage } from './serverVoiceCore';
import { countServerVoices, putServerVoices } from './transcriptCache';
import { applyServerVoices } from './transcribeStore';

/**
 * 把服务器已经转好的语音文字定时拉到本机（程序开着就每 30 分钟一次，和舆情监测一个节奏；不做长连接）。
 *   - 服务器为了判舆情，全团所有房间的语音本来就转了；这里只是把字拿下来，不再花一次转写的钱
 *   - 拉到的存进语音转文字的缓存（./transcriptCache 的 serverVoices 表），房间里的语音直接显示、搜索和导出也用得上
 *   - 第一次把服务器上有的都拿下来，之后带着上次的游标只拿新转好的；游标存在本机（localStorage）
 *   - 没拉成（服务在重启、网络不通）：5 分钟后再试；服务器上没有这个接口（404）就按 30 分钟的节奏再看
 *   - 游标服务器不认了（400）：丢掉游标，从头拿一遍（按地址覆盖，不会重复）
 *   - 语音文件本身不提前下载
 * 连接方式和在线状态服务一样（../room/presenceApi：地址、key、证书指纹都在本机 local/pocket48.json），没配置就不启动。
 * 接口只读，测试窗口也照常拉。接入点：custom/shell/AppShell.tsx 启动时调用 startServerVoiceWatcher。
 */
const CURSOR_KEY: string = 'CUSTOM_SERVER_VOICES_CURSOR';
const FIRST_DELAY_MS: number = 15_000;
const CHECK_EVERY_MS: number = 60_000;

export interface ServerVoiceStatus {
  configured: boolean;
  total?: number;      // 本机存了多少条
  lastOkAt?: number;   // 上一次拉成的时间
  error?: string;      // 上一次没拉成的原因
}

export interface ServerVoiceDeps {
  fetchPage(cursor: string | undefined): Promise<ServerVoicesPage>;
  save(voices: Array<ServerVoiceRecord>): Promise<boolean>;
  count(): Promise<number>;
  apply(voices: Array<ServerVoiceRecord>): void;
  readCursor(): string | undefined;
  writeCursor(cursor: string | undefined): void;
  now(): number;
}

const listeners: Set<() => void> = new Set();
let status: ServerVoiceStatus = { configured: false };
let started: boolean = false;
let running: boolean = false;
let lastAttemptAt: number | undefined;
let lastFailed: boolean = false;

function setStatus(patch: Partial<ServerVoiceStatus>): void {
  status = { ...status, ...patch };

  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);

  return (): void => {
    listeners.delete(listener);
  };
}

/* 设置页面上显示「拉到了多少条、上次什么时候拉的」 */
export function useServerVoiceStatus(): ServerVoiceStatus {
  return useSyncExternalStore(subscribe, (): ServerVoiceStatus => status);
}

function readCursor(): string | undefined {
  try {
    return localStorage.getItem(CURSOR_KEY) || undefined;
  } catch {
    return undefined;
  }
}

function writeCursor(cursor: string | undefined): void {
  try {
    if (cursor === undefined) {
      localStorage.removeItem(CURSOR_KEY);
    } else {
      localStorage.setItem(CURSOR_KEY, cursor);
    }
  } catch { /* 存不下：下次从头拉，按地址覆盖，不会重复 */ }
}

const defaultDeps: ServerVoiceDeps = {
  fetchPage: (cursor: string | undefined): Promise<ServerVoicesPage> => (
    requestServerJson<ServerVoicesPage>('GET', voicesEndpoint(cursor), { auth: true })),
  save: putServerVoices,
  count: countServerVoices,
  apply: applyServerVoices,
  readCursor,
  writeCursor,
  now: (): number => Date.now()
};

function errorText(statusCode: number | undefined, message: string): string {
  if (statusCode === 401) return '服务器不认这把 key（401）';

  if (statusCode === 404) return '服务器上没有这个接口（404）';

  if (statusCode !== undefined) return `服务器返回 ${ statusCode }`;

  if (/指纹/.test(message)) return '服务器的证书和本机记的指纹对不上';

  return message || '连不上服务器';
}

/**
 * 拉一轮：新转好的拉到没有为止，一页页存下来（存成一页，游标往前走一页）。返回拉成了没有。
 * 正在拉的时候再调不会重复拉
 */
export async function pollServerVoices(overrides: Partial<ServerVoiceDeps> = {}): Promise<boolean> {
  if (running) return false;

  const deps: ServerVoiceDeps = { ...defaultDeps, ...overrides };
  let ok: boolean = false;
  let notFound: boolean = false;

  running = true;
  lastAttemptAt = deps.now();

  // 每存成一页就把游标记下来：拉到一半断了，下次从断的地方接着拉
  async function onPage(voices: Array<ServerVoiceRecord>, next: string | undefined): Promise<boolean> {
    if (!(await deps.save(voices))) return false;

    deps.apply(voices);
    next === undefined || deps.writeCursor(next);

    return true;
  }

  async function drain(start: string | undefined): Promise<boolean> {
    return (await drainVoices(deps.fetchPage, start, onPage)).saved;
  }

  try {
    const saved: string | undefined = deps.readCursor();

    try {
      ok = await drain(saved);
    } catch (err) {
      // 游标服务器不认了：丢掉，从头拿一遍
      if (!(err instanceof ServerApiError) || err.statusCode !== 400 || saved === undefined) throw err;

      deps.writeCursor(undefined);
      ok = await drain(undefined);
    }

    if (ok) {
      setStatus({ total: await deps.count(), lastOkAt: deps.now(), error: undefined });
      taskOk('serverVoice', status.total === undefined ? undefined : `本机存了 ${ status.total } 条`);
    } else {
      setStatus({ error: '拉到的内容没能存到本机' });
      taskFailed('serverVoice', '拉到的内容没能存到本机');
    }
  } catch (err) {
    const statusCode: number | undefined = err instanceof ServerApiError ? err.statusCode : undefined;
    const message: string = err instanceof Error ? err.message : String(err);

    notFound = statusCode === 404;
    console.warn('服务器转好的语音文字这一轮没拉成（过一会儿自动再拉）:', statusCode ?? message);
    setStatus({ error: errorText(statusCode, message) });
    taskFailed('serverVoice', errorText(statusCode, message));
  } finally {
    running = false;
  }

  lastFailed = !ok && !notFound; // 服务器上没有这个接口：不用 5 分钟就试一次

  return ok;
}

function tick(): void {
  if (voicePollDue(lastAttemptAt, lastFailed, Date.now())) void pollServerVoices();
}

/* 启动后台定时拉（只启动一次；没配置服务时不启动） */
export function startServerVoiceWatcher(): void {
  if (started) return;

  if (!getServerConfig()) return;

  started = true;
  setStatus({ configured: true });
  void countServerVoices().then((total: number): void => setStatus({ total }));
  window.setTimeout(tick, FIRST_DELAY_MS);
  window.setInterval(tick, CHECK_EVERY_MS);
}

/* 测试用 */
export function resetServerVoiceWatcherForTest(): void {
  status = { configured: false };
  started = false;
  running = false;
  lastAttemptAt = undefined;
  lastFailed = false;
}

export function getServerVoiceStatusForTest(): ServerVoiceStatus {
  return status;
}
