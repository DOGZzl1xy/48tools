# packages/main/src/custom —— 主进程：托盘、单实例、窗口、代理守护、系统加密

每一节是一项功能：做了什么、为什么这样做（带日期的是当时定下来的事）、代码在哪、接在原版的哪里。
新加功能时在最后加一节，并在 [总表](../../../48tools/src/custom/README.md) 这个模块的那一行补上名字。

## 启动应用时自动拉起 local/xray 代理并守护

启动应用时自动拉起 `local/xray` 代理并守护（每 15 秒检查，没在运行就重启），退出时关闭；认领上次强制结束留下的 xray

- 代码：`packages/main/src/custom/pocket48ProxyLauncher.mts`
- 接入点：`packages/main/src/main.mts`

## 只允许运行一个 48tools

只允许运行一个 48tools，再次双击会把已有窗口调到前面

- 代码：`packages/main/src/custom/singleInstance.mts`
- 接入点：`packages/main/src/main.mts`

## 主窗口：默认宽 1280、画好再显示（不闪白屏）、最小化时定时器不…

主窗口：默认宽 1280、画好再显示（不闪白屏）、最小化时定时器不降频、缓存编译后的脚本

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
