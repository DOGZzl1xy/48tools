/**
 * 程序退出时结束子进程：页面关掉（pagehide / beforeunload）时登记过的子进程都要结束，结束了的不再记着。
 * 测试环境里没有 window，用一个 EventTarget 代替。
 */
import { spawn, type ChildProcess } from 'node:child_process';
import * as process from 'node:process';
import { isWindows } from './platform';
import { trackChild, runningChildren } from './childProcesses';

const globals: { window?: unknown } = globalThis as { window?: unknown };
let fakeWindow: EventTarget;

/* 一直跑着的 node 子进程；ignoreTerm：不理 SIGTERM（装好以后打印 ready） */
function spawnIdle(ignoreTerm: boolean = false): ChildProcess {
  const script: string = ignoreTerm
    ? 'process.on("SIGTERM",()=>{});console.log("ready");setInterval(()=>{},1000)'
    : 'console.log("ready");setInterval(()=>{},1000)';

  return spawn(process.execPath, ['-e', script], { windowsHide: true });
}

function ready(child: ChildProcess): Promise<void> {
  return new Promise((resolve: () => void): void => {
    child.stdout?.once('data', (): void => resolve());
  });
}

function exited(child: ChildProcess): Promise<NodeJS.Signals | null> {
  return new Promise((resolve: (signal: NodeJS.Signals | null) => void): void => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve(child.signalCode);

      return;
    }

    child.once('exit', (code: number | null, signal: NodeJS.Signals | null): void => resolve(signal));
  });
}

beforeAll((): void => {
  fakeWindow = new EventTarget();
  globals.window = fakeWindow;
});

afterAll((): void => {
  delete globals.window;
});

describe('childProcesses', (): void => {
  test('页面关掉（pagehide）时结束登记过的子进程，结束了就不再记着', async (): Promise<void> => {
    const child: ChildProcess = trackChild(spawnIdle(), 'idle-1');

    await ready(child);
    expect(runningChildren()).toContain('idle-1');

    fakeWindow.dispatchEvent(new Event('pagehide'));

    const signal: NodeJS.Signals | null = await exited(child);

    if (!isWindows) expect(signal).toBe('SIGTERM');

    expect(runningChildren()).not.toContain('idle-1');
  });

  test('beforeunload 也一样', async (): Promise<void> => {
    const child: ChildProcess = trackChild(spawnIdle(), 'idle-2');

    await ready(child);
    fakeWindow.dispatchEvent(new Event('beforeunload'));
    await exited(child);
    expect(runningChildren()).not.toContain('idle-2');
  });

  test('不理 SIGTERM 的，2 秒后 SIGKILL', async (): Promise<void> => {
    const child: ChildProcess = trackChild(spawnIdle(true), 'stubborn');

    await ready(child);
    fakeWindow.dispatchEvent(new Event('pagehide'));

    const started: number = Date.now();
    const signal: NodeJS.Signals | null = await exited(child);

    // Windows 上 SIGTERM 就是直接结束进程
    if (!isWindows) {
      expect(signal).toBe('SIGKILL');
      expect(Date.now() - started).toBeGreaterThanOrEqual(1_500);
    }

    expect(runningChildren()).not.toContain('stubborn');
  }, 10_000);

  test('自己结束的子进程不再记着；页面关掉时也不会去动它', async (): Promise<void> => {
    const child: ChildProcess = trackChild(spawn(process.execPath, ['-e', 'setTimeout(()=>{},100)'], { windowsHide: true }), 'short');

    expect(runningChildren()).toContain('short');
    await exited(child);
    expect(child.exitCode).toBe(0);
    expect(runningChildren()).not.toContain('short');
    expect((): void => {
      fakeWindow.dispatchEvent(new Event('pagehide'));
    }).not.toThrow();
  });

  test('没启动起来（找不到命令）的不登记', async (): Promise<void> => {
    const child: ChildProcess = spawn('48tools-no-such-command', [], { windowsHide: true });
    const failed: Promise<Error> = new Promise((resolve: (err: Error) => void): void => {
      child.once('error', resolve);
    });

    trackChild(child, 'missing');
    expect(runningChildren()).not.toContain('missing');
    expect((await failed).message).toMatch(/ENOENT/);
  });
});
