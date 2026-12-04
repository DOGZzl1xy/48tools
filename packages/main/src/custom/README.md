# packages/main/src/custom —— 主进程：托盘、单实例、窗口、代理守护、系统加密

每一节是一项功能：做了什么、为什么这样做（带日期的是当时定下来的事）、代码在哪、接在原版的哪里。
新加功能时在最后加一节，并在 [总表](../../../48tools/src/custom/README.md) 这个模块的那一行补上名字。

## 启动应用时自动拉起 local/xray 代理并守护

启动应用时自动拉起 `local/xray` 代理并守护（每 15 秒检查，没在运行就重启），退出时关闭；认领上次强制结束留下的 xray

macOS 上（2026-12-04）：`local/xray/` 里可以只放 `config.json`，程序用 Homebrew 装的 xray（`brew install xray`，`/opt/homebrew/bin/xray`）；`local/xray/xray` 存在时优先用它。这样不依赖 ClashX 之类有没有开着，48tools 自己走阿里云北京的节点（口袋48 的接口对海外 IP 返回 403）。`local/pocket48.json` 的 `proxy` 指向这个 xray 的 http 入口

- 代码：`packages/main/src/custom/pocket48ProxyLauncher.mts`
- 接入点：`packages/main/src/main.mts`

## 只允许运行一个 48tools

只允许运行一个 48tools，再次双击会把已有窗口调到前面

- 代码：`packages/main/src/custom/singleInstance.mts`
- 接入点：`packages/main/src/main.mts`

## 主窗口：默认宽 1280、画好再显示（不闪白屏）、最小化时定时器不…

主窗口：默认宽 1280、画好再显示（不闪白屏）、最小化时定时器不降频、缓存编译后的脚本；Windows 和 macOS 都隐藏系统标题栏，由界面画（macOS 的红黄绿按钮挪到和标题栏一样高的正中间）；切换明暗时窗口底色跟着变（2026-12-04 起 macOS 也跟，以前只有 Windows 跟，Mac 上晚上系统变深色后拖动窗口边上会露白）

- 代码：`packages/main/src/custom/windowTuning.mts`
- 接入点：`packages/main/src/ProcessWindow.mts`

## 主窗口、播放器窗口禁止跳到外部网页 / 打开新窗口

主窗口、播放器窗口禁止跳到外部网页 / 打开新窗口

- 代码：`packages/main/src/custom/windowGuards.mts`
- 接入点：`ProcessWindow.mts`、`ipcListener/openPlayerHtml.mts`

## 开发模式 F5 / Ctrl+R 刷新、F12 开发者工具

开发模式 F5 / Ctrl+R 刷新、F12 开发者工具

- 代码：`packages/main/src/custom/devShortcuts.mts`
- 接入点：同上

## macOS 顶部菜单

Windows 上照旧去掉顶部菜单；macOS 上留一个只有系统操作的菜单（48tools / 编辑 / 窗口）：
macOS 的 ⌘C / ⌘V / ⌘X / ⌘A / ⌘Z 挂在「编辑」菜单上，整个去掉的话输入框里不能复制粘贴；⌘Q、⌘H、⌘W、⌘M 也一样。
⌘W 关窗口和点红色按钮一样，开着「关闭窗口后留在后台」时只是把窗口藏起来

- 代码：`packages/main/src/custom/appMenu.mts`
- 接入点：`packages/main/src/ProcessWindow.mts`（原来的 `Menu.setApplicationMenu(null)` 换成 `setupAppMenu()`）

## macOS 从「访达」打开时补 PATH

macOS 上从「访达」、程序坞、启动台打开的程序，PATH 只有 `/usr/bin:/bin:/usr/sbin:/sbin`，找不到 Homebrew 装的 ffmpeg 和 `~/.local/bin` 里的 agy（从终端启动时没这个问题，所以开发时看不出来）。
主进程最开始把 `/opt/homebrew/bin`、`/opt/homebrew/sbin`、`/usr/local/bin`、`~/.local/bin` 里存在、PATH 里又没有的补到后面；之后启动的界面进程和它运行的命令都用补好的 PATH。
不去读登录 shell 的 PATH：要多跑一次 shell，还会带上 Anaconda 之类排在前面的旧 ffmpeg。Windows、Linux 不动

- 代码：`packages/main/src/custom/macPath.mts`
- 接入点：`packages/main/src/main.mts` 最开始（`fixMacPath()`）
