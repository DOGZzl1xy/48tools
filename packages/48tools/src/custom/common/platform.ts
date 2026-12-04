import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as process from 'node:process';

/**
 * 按系统区分的几件小事：现在是不是 macOS、快捷键怎么写、程序自己的数据放在哪个文件夹、默认用哪个 ffmpeg。
 * 一套代码同时跑在 Windows 和 macOS 上，界面代码里要按系统分开的地方都从这里取，不要各自去判断 process.platform。
 */
export const isMac: boolean = process.platform === 'darwin';
export const isWindows: boolean = process.platform === 'win32';

/* 界面文字里的系统名字：删掉的文件去哪里、跟随谁的设置 */
export const TRASH_NAME: string = isMac ? '废纸篓' : '回收站';
export const SYSTEM_NAME: string = isMac ? 'macOS' : 'Windows';

/**
 * 快捷键的写法：Windows 上是「Ctrl+K」，macOS 上是「⌘K」。
 * 按键的判断本来就同时认 Ctrl 和 ⌘（event.ctrlKey || event.metaKey），这里只管显示。
 * @param { string } key - 字母键，例如 'K'
 * @param { string } [joiner] - Ctrl 和字母之间的连接符，按钮上的 <kbd> 用空格
 */
export function shortcutLabel(key: string, joiner: string = '+'): string {
  return isMac ? `⌘${ key }` : `Ctrl${ joiner }${ key }`;
}

/**
 * 程序自己的数据放在哪（会跟着用户走的那种）。
 * Windows：%APPDATA%（没有这个环境变量时退回用户文件夹，和以前一样）
 * macOS：~/Library/Application Support；Linux：~/.config
 * 设置了 APPDATA 环境变量时任何系统都用它（单元测试靠它把文件放进临时文件夹）。
 */
export function appDataDir(): string {
  if (process.env.APPDATA) return process.env.APPDATA;

  if (isMac) return path.join(os.homedir(), 'Library', 'Application Support');

  if (isWindows) return os.homedir();

  return process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
}

/**
 * 只放在这台电脑上的数据（插件、模型这种大文件）。
 * Windows：%LOCALAPPDATA%（没有这个环境变量时用它的默认位置 ~/AppData/Local）
 * macOS：~/Library/Application Support；Linux：~/.local/share
 * 设置了 LOCALAPPDATA 环境变量时任何系统都用它（单元测试靠它把文件放进临时文件夹）。
 */
export function localAppDataDir(): string {
  if (process.env.LOCALAPPDATA) return process.env.LOCALAPPDATA;

  if (isMac) return path.join(os.homedir(), 'Library', 'Application Support');

  if (isWindows) return path.join(os.homedir(), 'AppData', 'Local');

  return process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
}

/* Mac 上切片要用的 ffmpeg：Homebrew 的 ffmpeg-full。普通的 ffmpeg（brew install ffmpeg）没有 libass，压不了字幕 */
export const MAC_FULL_FFMPEG: string = '/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg';

/**
 * 设置里没有选 ffmpeg 时用哪个：Mac 上装了 ffmpeg-full 就用它，否则是 PATH 上的 ffmpeg（和以前一样）。
 * 每次都看一下文件在不在（很快）：程序开着时装好 ffmpeg-full 也不用重启。
 * 接入点：utils/utils.ts 的 getFFmpeg。
 */
export function defaultFfmpeg(): string {
  return isMac && fs.existsSync(MAC_FULL_FFMPEG) ? MAC_FULL_FFMPEG : 'ffmpeg';
}
