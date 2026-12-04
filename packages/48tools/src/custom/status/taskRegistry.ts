import { useSyncExternalStore } from 'react';

/**
 * 后台任务登记表：程序开着就一直在跑的那些检查（房间新消息、在线状态、舆情、内容包同步……）都在这里登记，
 * 每一轮跑完报一次结果。以前它们各管各的，失败只写进控制台，用户看不到哪个停了。
 * 状态面板（./StatusPanel）和侧边栏底部的状态点读的就是这张表。
 *
 * 用法：任务启动时 defineTask，每一轮结束时 taskOk / taskFailed；这一轮因为没登录、没配置而没跑，用 taskOff 说明原因。
 * 只记在内存里，重启后重新开始记。
 */
export type TaskState = 'waiting' | 'ok' | 'error' | 'off';

export interface TaskInfo {
  key: string;
  title: string;    // 给用户看的名字：房间新消息
  every?: string;   // 多久一次：每 2 分钟
  everyMs?: number; // 同上，毫秒；填了的话，很久没跑会在状态面板上提醒（定时器可能停了）
  group?: 'pocket48' | 'server' | 'local'; // 靠什么：口袋48 的登录 / 自己的服务器 / 只在本机
}

export interface TaskStatus extends TaskInfo {
  state: TaskState;
  lastRunAt?: number;  // 上一次跑完（不管成没成）
  lastOkAt?: number;   // 上一次成功
  lastError?: string;  // 上一次失败的原因（成功以后清掉）
  note?: string;       // 成功时的一句说明（查了 12 个房间），或者没在跑的原因
  failures: number;    // 连着失败了几次
}

const tasks: Map<string, TaskStatus> = new Map();
const listeners: Set<() => void> = new Set();
let snapshot: Array<TaskStatus> = [];

function emit(): void {
  snapshot = [...tasks.values()];

  for (const listener of listeners) listener();
}

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;

  return typeof err === 'string' ? err : String(err);
}

/* 登记一个任务（重复登记只更新名字和说明，不清掉已经记下的结果） */
export function defineTask(info: TaskInfo): void {
  const existing: TaskStatus | undefined = tasks.get(info.key);

  tasks.set(info.key, existing ? { ...existing, ...info } : { ...info, state: 'waiting', failures: 0 });
  emit();
}

function update(key: string, patch: Partial<TaskStatus>): void {
  const existing: TaskStatus = tasks.get(key) ?? { key, title: key, state: 'waiting', failures: 0 };

  tasks.set(key, { ...existing, ...patch });
  emit();
}

/* 这一轮成功了 */
export function taskOk(key: string, note?: string, now: number = Date.now()): void {
  update(key, { state: 'ok', lastRunAt: now, lastOkAt: now, lastError: undefined, note, failures: 0 });
}

/* 这一轮失败了 */
export function taskFailed(key: string, err: unknown, now: number = Date.now()): void {
  update(key, { state: 'error', lastRunAt: now, lastError: errorText(err).slice(0, 200), failures: (tasks.get(key)?.failures ?? 0) + 1 });
}

/* 这一轮没跑：没登录、没配置、设置里关了。不算失败 */
export function taskOff(key: string, reason: string): void {
  const existing: TaskStatus | undefined = tasks.get(key);

  if (existing?.state === 'off' && existing.note === reason) return; // 每一轮都会报，没变化就不通知界面

  update(key, { state: 'off', note: reason, lastError: undefined, failures: 0 });
}

/**
 * 包住一轮检查：跑完按结果记一笔。原来的函数怎么抛错还怎么抛。
 * @param { string } key - 任务
 * @param { () => Promise<T> } run - 这一轮要做的事；返回的字符串当成功时的说明
 */
export async function trackTask<T>(key: string, run: () => Promise<T>): Promise<T> {
  try {
    const result: T = await run();

    taskOk(key, typeof result === 'string' ? result : undefined);

    return result;
  } catch (err) {
    taskFailed(key, err);
    throw err;
  }
}

export function getTasks(): Array<TaskStatus> {
  return snapshot;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);

  return (): void => {
    listeners.delete(listener);
  };
}

export function useTasks(): Array<TaskStatus> {
  return useSyncExternalStore(subscribe, getTasks);
}

export function resetTasksForTest(): void {
  tasks.clear();
  emit();
}
