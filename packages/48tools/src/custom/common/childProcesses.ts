import type { ChildProcess } from 'node:child_process';

/**
 * 程序退出（⌘Q、关掉窗口、刷新）时把还在运行的子进程（ffmpeg、本地打轴、agy）一起结束。
 * 界面进程没了以后子进程不会跟着结束：它们会挂到系统名下接着跑（占显卡、费电、往工作文件夹里写），
 * Mac 上点程序坞的图标重新打开窗口时，同一件事可能又开始一遍，和留下来的那个一起写同一个文件。
 * 做法：启动子进程的地方调用 trackChild 登记一下，结束了自动忘掉；页面要关掉时（beforeunload / pagehide，两个都听，
 * 先到的那个就结束；再来一次也没关系）给每个还在跑的发 SIGTERM（ffmpeg 收到会把文件收尾），
 * 2 秒后页面还在的话，还没结束的再发 SIGKILL。页面真的关掉时一般只来得及发出 SIGTERM，这样就够了。
 * Windows 上 kill 不管发什么都是直接结束进程。
 * 主进程里把窗口关到后台时（backgroundTray 的 close 里 preventDefault）不会触发 beforeunload，任务照常跑。
 */
const KILL_AFTER_MS: number = 2_000;

const tracked: Map<ChildProcess, string> = new Map(); // 子进程 → 是什么（看日志、测试用）
let hooked: boolean = false;
let killTimer: ReturnType<typeof setTimeout> | null = null;

function forget(child: ChildProcess): void {
  tracked.delete(child);

  if (tracked.size === 0 && killTimer !== null) {
    clearTimeout(killTimer);
    killTimer = null;
  }
}

/* 结束所有登记过、还在运行的子进程：先 SIGTERM，2 秒后还没结束的 SIGKILL。页面关掉时调用 */
export function killTrackedChildren(): void {
  if (tracked.size === 0) return;

  for (const child of tracked.keys()) child.kill('SIGTERM');

  if (killTimer !== null) return;

  killTimer = setTimeout((): void => {
    killTimer = null;

    for (const child of tracked.keys()) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
  }, KILL_AFTER_MS);
}

/* 第一次登记子进程时才挂上页面关掉的监听；没有 window（单元测试、worker）时不挂 */
function hookUnload(): void {
  if (hooked || typeof window === 'undefined') return;

  hooked = true;
  window.addEventListener('beforeunload', killTrackedChildren);
  window.addEventListener('pagehide', killTrackedChildren);
}

/**
 * 登记一个子进程：程序退出时结束它。它自己结束了就忘掉。没启动起来（找不到命令）的不登记
 * @param { ChildProcess } child - spawn 返回的
 * @param { string } label - 是什么，例如「ffmpeg（公演录制）」
 */
export function trackChild<T extends ChildProcess>(child: T, label: string): T {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return child;

  hookUnload();
  tracked.set(child, label);
  child.once('exit', (): void => forget(child));

  return child;
}

/* 还在运行的子进程是什么（登记时的 label） */
export function runningChildren(): Array<string> {
  return Array.from(tracked.values());
}
