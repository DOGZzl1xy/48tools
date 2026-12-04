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
- 接入点：`utils/utils.ts` 的 `getFFmpeg`（最后的 `'ffmpeg'` 换成 `defaultFfmpeg()`）；另外 `capability/capabilityCore.ts`、`shell/AppShell.tsx`、`home/HomeDashboard.tsx`、`highlight/glossaryFile.ts`、`highlight/showBackup.ts`、`highlight/alignerRun.ts`、`highlight/highlightFfmpeg.ts`、`sync/packSync.ts` 在用
