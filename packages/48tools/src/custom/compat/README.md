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
- ffmpeg：`brew install ffmpeg-full`（装在 `/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg`，设置里不选 ffmpeg 时 Mac 上默认就用它）。
  普通的 `brew install ffmpeg` 录制、下载够用，但没有 libass，切片压不了字幕；anaconda 自带的 ffmpeg 没有 libx264。
  缺什么在状态面板的「本机能力」里看得到（见 [capability/](../capability/README.md)）
- `local/`（代理节点、token、服务器密钥）每台电脑自己放一份，不提交。代理：`brew install xray`，`local/xray/` 里只放 `config.json` 就行（也可以自己放一个 `local/xray/xray`，没有 .exe），`local/pocket48.json` 的 `proxy` 写 xray 的 http 入口；在国内能直连口袋48 接口的话可以不配。自己那台服务器：`serverUrl`、`serverCertPin` 和这台设备自己的 `serverKey`（在服务器上发一把，不和别的设备共用）；内容包验签用的 `packPublicKey` 从已经配好的那台电脑抄过来（是公钥，不是秘密）

跟着系统变的地方：

- 标题栏：Mac 上也由界面画，左上角是系统的红黄绿按钮，标题栏左边让出它们的宽度（`windowTuning.mts`、`shell/AppShell.tsx` 的 `is-mac`）
- 顶部菜单：Windows 去掉；Mac 留一个只有系统操作的菜单，否则输入框里 ⌘C / ⌘V 都不能用（`packages/main/src/custom/appMenu.mts`）
- 关闭窗口后留在后台：Mac 上图标在屏幕顶上的菜单栏（单色的模板图片，跟着菜单栏变黑 / 白），点程序坞图标把窗口叫回来，⌘Q 真正退出（`backgroundTray.mts`）
- 快捷键提示：Mac 上显示 ⌘K / ⌘B（按键本来就同时认 Ctrl 和 ⌘）
- 界面文字：删掉的切片去「废纸篓」（Windows「回收站」），主题「跟随 macOS 的设置」，后台运行的说明写菜单栏图标和 ⌘Q（`common/platform.ts` 的 `TRASH_NAME`、`SYSTEM_NAME`）
- 明暗切换时窗口底色跟着变：以前只有 Windows 跟，Mac 上「跟随系统」晚上变深色后拖窗口边上露白（`windowTuning.mts`）
- 程序自己的数据：Windows 在 `%APPDATA%`，Mac 在 `~/Library/Application Support`（`common/platform.ts`）；有 `local/` 时照旧放 `local/`
- API key 加密：Windows 用 DPAPI，Mac 用钥匙串（Electron 的 safeStorage 自己会选）。Mac 上每次重新打包签名都会变，钥匙串会再问一次；点了「拒绝」时这次解不开，以前接着改任何一项设置都会把保存的 key 删掉。2026-12-04 起解不开的那份原样留着（重新填或者自己清空才换掉），设置页 key 那一栏写明「解不开，原来的还在」和怎么办（`settings/settingsStore.ts` 的 `unopened`、`transcribe/TranscribeOption.tsx`）
- 成片字体：没装思源黑体时 Windows 用微软雅黑，Mac 用苹方
- 切片的显卡编码：Windows 是 NVIDIA 的 h264_nvenc，Mac 是 Apple 的 h264_videotoolbox（`highlight/highlightEncoder.ts`）
- 本地打轴模型：Windows 下 sherpa-onnx 的 Windows 版，Mac（Apple 芯片）下 macOS arm64 版，装在 `~/Library/Application Support/48tools-plugins/aligner`（`highlight/alignerPlugin.ts`）
- PATH：从「访达」打开的程序 PATH 里没有 Homebrew 和 `~/.local/bin`（找不到 ffmpeg、agy），主进程一开始补上（`packages/main/src/custom/macPath.mts`）
- 找 `local/`：界面进程在 .app 里很深、从「访达」打开时启动目录是 `/`，所以另外从 .app 所在的目录往上找（`pocket48Proxy/pocket48Proxy.ts`，见 [pocket48Proxy/](../pocket48Proxy/README.md)）。
  打包后的启动检查、界面检查在 Mac 上都从 `/` 启动，和真的打开时一样
- 程序图标：Mac 上是原画收进圆角方块（2026-11-23 定的方案 A，`statics/titleBarIconMac.icns`，由 `scripts/custom/macIcon.py` 生成）；Windows 照旧。菜单栏图标也由这个脚本生成（`app/trayTemplate.png`、`@2x`）
- 明暗主题的过渡动画：窗口先藏着、页面画好才显示，Mac 上显示的那一刻页面大小会变，启动时那次过渡被浏览器取消，控制台报「Viewport size changed」（主题照样切过去，看不出问题）。接住这个报错，不让它算成界面出错（`components/basic/Theme/ThemeProvider.tsx`，原版文件，只加了一个 `.ready.catch`）
- 口袋48 直播录制：原版在 macOS 上经过 shell 启动 ffmpeg（参数加一层双引号），直播标题里的 `$`、反引号会被 shell 展开、甚至当命令执行，录下来的文件名就和程序记的对不上。2026-12-04 改成两个系统都直接启动 ffmpeg，参数原样传（原版文件 `pages/48/Pocket48/utils/Pocket48LiveDownload.worker/Pocket48LiveDownload.worker.ts`）
- 输入法回车：打拼音时按回车上屏英文字母，Chrome 也报成回车，以前会被当成「确定」（命令面板直接跳到第一项、自动抓取的「加入」把拼音字母加成成员、切片标题直接保存）。现在先看是不是输入法在用（`common/util.ts` 的 `isImeEnter`）。Windows 的微软拼音也一样
- 安装依赖：`node-nim` 不再跑它的安装脚本（`package.json` 的 `dependenciesMeta`）。它要从网易云信的发布列表下载 SDK，
  列表里已经没有 IM 的 SDK 了，任何系统上都装不上，以前每次 `yarn install` 都报这一个错；程序打包时本来也不带它

切片：2026-11-23 原定 Mac 上先不切（回国时远程操控家里的 Windows）；2026-12-04 用户改成 Mac 上也要能切，并要显卡编码。
在这台 M4 上全部测试（包括真的用 ffmpeg 合成成片的那几个）都过了。测试直接用 PATH 里的 `ffmpeg`，Anaconda 的排在前面时没有 libx264，真的合成的那二十来个会报「Option not found」；2026-12-04 起 `jest.config.cjs` 在 Mac 上自己把 `/opt/homebrew/opt/ffmpeg-full/bin` 放到 PATH 最前面，直接跑就行。切片的 VideoToolbox 编码加了 `-g 250`（不加时 12 帧一个关键帧，文件大六七倍，见 [highlight/](../highlight/README.md)）；本地打轴模型在 Mac 上装好了，真的识别一段还没在 Mac 上跑过。
要靠本机装的东西的功能（ffmpeg 的字幕滤镜、显卡编码、agy、打轴模型）先探测再开，缺了不开始，并说清楚缺什么（[capability/](../capability/README.md)）。

- 代码：`common/platform.ts`、`common/util.ts`（`isImeEnter`）、`packages/main/src/custom/appMenu.mts`、`packages/main/src/custom/windowTuning.mts`、`packages/main/src/custom/backgroundTray.mts`、`packages/main/src/custom/macPath.mts`、`scripts/custom/pack.mjs`（中途失败也恢复开发模式的主进程代码、删掉打了一半的目录；替换程序目录时 48tools 开着就等它退出）、`scripts/custom/macIcon.py`、`packages/48tools/jest.config.cjs`
- 接入点：见各项后面括号里的文件；原版文件里改的只有 `components/basic/Theme/ThemeProvider.tsx`（主题过渡的报错）和 `Pocket48LiveDownload.worker.ts`（不经过 shell 启动 ffmpeg）
