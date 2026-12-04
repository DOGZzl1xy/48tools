# custom/common —— 几个模块共用的小工具（IndexedDB、等待、读写 JSON、回收站、按系统区分）

每一节是一项功能：做了什么、为什么这样做（带日期的是当时定下来的事）、代码在哪、接在原版的哪里。
新加功能时在最后加一节，并在 [总表](../README.md) 这个模块的那一行补上名字。

## 几个模块共用的小工具

几个模块共用的小工具：IndexedDB 的打开和 Promise 包装、等一会儿、读写 localStorage 里的 JSON

- 代码：`common/idb.ts`、`common/util.ts`
- 接入点：无

## 按系统区分的几件小事

按系统区分的几件小事：现在是不是 macOS（`isMac`、`isWindows`）、快捷键怎么写（`shortcutLabel('K')` 在 Windows 上是「Ctrl+K」，macOS 上是「⌘K」）、
程序自己的数据放在哪个文件夹（`appDataDir()`、`localAppDataDir()`：Windows 是 `%APPDATA%` / `%LOCALAPPDATA%`，macOS 是 `~/Library/Application Support`）。
设置了 `APPDATA` / `LOCALAPPDATA` 环境变量时任何系统都用它（单元测试靠它把文件放进临时文件夹）。
没在设置里选 ffmpeg 时用哪个（`defaultFfmpeg()`）：Mac 上装了 Homebrew 的 ffmpeg-full 就用 `/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg`（普通的 ffmpeg 没有 libass，切片压不了字幕），否则是 PATH 上的 `ffmpeg`，和以前一样

- 代码：`common/platform.ts`
- 接入点：`utils/utils.ts` 的 `getFFmpeg`（最后的 `'ffmpeg'` 换成 `defaultFfmpeg()`）；另外 `capability/capabilityCore.ts`、`shell/AppShell.tsx`、`home/HomeDashboard.tsx`、`highlight/glossaryFile.ts`、`highlight/showBackup.ts`、`highlight/alignerRun.ts`、`highlight/highlightFfmpeg.ts`、`sync/packSync.ts`、`live/convertRecording.ts` 在用

## 程序退出时结束还在运行的子进程

程序退出时结束还在运行的子进程（2026-12-04）：ffmpeg、本地打轴、agy 是界面进程直接启动的子进程，⌘Q、关掉窗口、刷新时界面进程没了，它们却不会跟着结束，
挂到系统名下接着跑（占显卡、费电、往工作文件夹里写）；Mac 上点程序坞的图标重新打开窗口时，同一件事可能又开始一遍，和留下来的那个一起写同一个文件。
以前只有公演录制在页面关掉时结束自己的 ffmpeg（当时录像在后台接着写，重启后接着录时两个一起写）。
现在启动子进程的地方都用 `trackChild` 登记，结束了自动忘掉；页面要关掉时（`beforeunload` / `pagehide`）给每个还在跑的发 SIGTERM（ffmpeg 收到会把文件收尾），
2 秒后页面还在、还没结束的再发 SIGKILL（页面真的关掉时一般只来得及发出 SIGTERM）。Windows 上 kill 都是直接结束进程。窗口关到后台（托盘）时不会触发，任务照常跑

- 代码：`common/childProcesses.ts`
- 接入点：`highlight/highlightFfmpeg.ts`（`runFfmpeg`：切片、公演录像接起来、速报都走它）、`highlight/alignerRun.ts`（`runTool`）、`highlight/highlightAgy.ts`（`agyJson`）、
  `live/convertRecording.ts`（`runEncoder`）、`bilibili/gongyanRecorder.ts`（`recordPart`，原来自己的那一份换成这个）
