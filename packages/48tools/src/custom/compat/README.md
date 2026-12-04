# custom/compat —— 跟着 Electron、依赖升级要做的兼容

每一节是一项功能：做了什么、为什么这样做（带日期的是当时定下来的事）、代码在哪、接在原版的哪里。
新加功能时在最后加一节，并在 [总表](../README.md) 这个模块的那一行补上名字。

## Electron 从 35 升到 45

Electron 从 35 升到 45（35 在 2025 年 9 月已停止维护；上游仍停在 35）。界面里不能再用 electron 的 `clipboard`，换成同名的替代（浏览器自带的剪贴板接口）；打包时如果 `node_modules/electron/dist` 不存在会先下载（42 起安装依赖不再自动下载 Electron）；安装后脚本改成可以重复执行（原来每装一次就给 `@reduxjs/toolkit` 的源码多加一行 `@ts-expect-error`，第二次安装后构建会报错）。回退：切回升级前的提交，重新 `yarn install` 再打包

- 代码：`compat/clipboard.ts`、`scripts/custom/pack.mjs`（`ensureElectronDist`）
- 接入点：根目录和 `packages/48tools` 的 `package.json`（electron 版本）、`yarn.lock`；`Pocket48Login.tsx`、`GetLiveUrl.tsx`、`Pocket48Live.tsx`、`Pocket48Record.tsx` 的 `clipboard` import；`scripts/postInstall.mts` 的 `fixReduxjsToolkitTypeError`

## macOS 适配

2026-12-04 开始在 Mac（Apple 芯片）上用：同一套代码、按系统自动判断，不另开一份 Mac 的代码。适配先在短期分支上做，做完合回 `pocket48-custom`。
Windows 上的行为不变（按系统分开的地方都是「macOS 时另外怎样」，Windows 那一支照旧）。

Mac 上要准备的：

- Node 25 起不再自带 corepack：`npm install -g corepack && corepack enable`，之后 `yarn install` 用的就是 `package.json` 里写的 yarn 4.5.3
- Electron 本体第一次要单独下载：`ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ node node_modules/electron/install.js`（打包脚本发现没有时也会下载）
- ffmpeg：录制、下载用 Homebrew 的 `ffmpeg` 就够（设置里填 `/opt/homebrew/bin/ffmpeg`）。切片、做封面要字幕和文字滤镜，要 `brew install ffmpeg-full`
  （装在 `/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg`）。anaconda 自带的 ffmpeg 没有 libx264，不要用
- `local/`（代理节点、token）每台电脑自己放一份，不提交；Mac 上的 xray 放 `local/xray/xray`（没有 .exe），国内口袋48 接口能直连的话可以不放

跟着系统变的地方：

- 标题栏：Mac 上也由界面画，左上角是系统的红黄绿按钮，标题栏左边让出它们的宽度（`windowTuning.mts`、`shell/AppShell.tsx` 的 `is-mac`）
- 顶部菜单：Windows 去掉；Mac 留一个只有系统操作的菜单，否则输入框里 ⌘C / ⌘V 都不能用（`packages/main/src/custom/appMenu.mts`）
- 关闭窗口后留在后台：Mac 上图标在屏幕顶上的菜单栏，点程序坞图标把窗口叫回来，⌘Q 真正退出（`backgroundTray.mts`）
- 快捷键提示：Mac 上显示 ⌘K / ⌘B（按键本来就同时认 Ctrl 和 ⌘）
- 程序自己的数据：Windows 在 `%APPDATA%`，Mac 在 `~/Library/Application Support`（`common/platform.ts`）；有 `local/` 时照旧放 `local/`
- API key 加密：Windows 用 DPAPI，Mac 用钥匙串（Electron 的 safeStorage 自己会选）
- 成片字体：没装思源黑体时 Windows 用微软雅黑，Mac 用苹方
- 安装依赖：`node-nim` 不再跑它的安装脚本（`package.json` 的 `dependenciesMeta`）。它要从网易云信的发布列表下载 SDK，
  列表里已经没有 IM 的 SDK 了，任何系统上都装不上，以前每次 `yarn install` 都报这一个错；程序打包时本来也不带它

Mac 上目前没有的（以后要用再做）：

- 本地打轴模型：下载的是 Windows 版的 sherpa-onnx，Mac 上设置页只显示「目前只有 Windows 版」，切片时由 Gemini 给字幕时间
- 切片整体先不在 Mac 上用（2026-11-23 定的：回国时远程操控家里的 Windows 切片；Mac 本地切片等以后买 Mac mini 再说）

- 代码：`common/platform.ts`、`packages/main/src/custom/appMenu.mts`、`packages/main/src/custom/windowTuning.mts`、`packages/main/src/custom/backgroundTray.mts`、`scripts/custom/pack.mjs`
- 接入点：见各项后面括号里的文件
