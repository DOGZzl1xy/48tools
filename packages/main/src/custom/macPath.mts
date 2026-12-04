import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as process from 'node:process';

/**
 * macOS：从「访达」、程序坞、启动台打开的程序，PATH 只有 /usr/bin:/bin:/usr/sbin:/sbin，
 * 找不到 Homebrew 装的 ffmpeg（/opt/homebrew/bin）和 ~/.local/bin 里的 agy；从终端启动时没有这个问题。
 * 这里在最开始把这几个常见的文件夹补到 PATH 后面（已经有的不重复加，存在的才加），之后启动的界面进程和它运行的
 * ffmpeg、agy 都用补好的 PATH。不去读登录 shell 的 PATH：那样要多跑一次 shell，还会带上 Anaconda 之类自带的旧 ffmpeg。
 * Windows / Linux 不动。
 * 接入点：main.mts 最开始。
 */
const MAC_DIRS: Array<string> = [
  '/opt/homebrew/bin',
  '/opt/homebrew/sbin',
  '/usr/local/bin',
  path.join(os.homedir(), '.local', 'bin')
];

export function fixMacPath(): void {
  if (process.platform !== 'darwin') return;

  const current: Array<string> = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  const missing: Array<string> = MAC_DIRS.filter((dir: string): boolean => !current.includes(dir) && fs.existsSync(dir));

  if (missing.length > 0) process.env.PATH = [...current, ...missing].join(path.delimiter);
}
