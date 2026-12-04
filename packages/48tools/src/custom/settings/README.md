# custom/settings —— 设置页和设置项的存取（API key 加密保存）

每一节是一项功能：做了什么、为什么这样做（带日期的是当时定下来的事）、代码在哪、接在原版的哪里。
新加功能时在最后加一节，并在 [总表](../README.md) 这个模块的那一行补上名字。

## 设置页面

设置页面：账号、保存位置、直播录制格式、代理、明暗主题、主题色、工具路径（界面上的设置 > `local/pocket48.json` > 默认值）

- 代码：`settings/SettingsPage.tsx`、`settings/settingsStore.ts`、`settings/settings.global.sass`
- 接入点：`router/Routers.tsx`（`Settings` 路由）、`components/basic/AntdConfig/AntdConfig.tsx`（主题色）

## 关闭窗口后留在后台运行

关闭窗口后留在后台运行（Windows 的系统托盘；macOS 的菜单栏，点程序坞图标把窗口叫回来，⌘Q 真正退出，2026-12-04 加的。macOS 菜单栏上的图标不用彩色原画，和别的程序一样是单色的：圆角方块里镂空「48」，做成系统的模板图片，跟着菜单栏的明暗自动变黑 / 白，2026-12-04 用户要的；`app/trayTemplate.png`、`@2x`，由 `scripts/custom/macIcon.py` 生成；Windows 托盘照旧用彩色图标）：点 × 只是收起窗口，直播抓取、下载、房间新消息检查继续；托盘图标单击打开窗口，右键可以关掉这个功能或退出。设置页面有开关和「退出程序」按钮。`48tools.exe --quit` 可以让正在运行的程序正常退出（打包脚本的启动检查用它）

- 代码：`main/src/custom/backgroundTray.mts`、`main/src/custom/backgroundChannel.ts`、`settings/BackgroundOption.tsx`
- 接入点：`main/src/ProcessWindow.mts`（`keepInBackground`）、`main/src/custom/singleInstance.mts`（`--quit`）、`main/src/commend.mts`（`partial: true`，否则 `--quit` 会被当成未知参数报错）、`settings/SettingsPage.tsx`、`scripts/custom/pack.mjs`（启动检查）

## API key 加密保存

API key 加密保存：存进 localStorage 之前用系统的加密功能（Windows 的 DPAPI，绑定当前 Windows 用户；macOS 的钥匙串）加密，以前明文保存的会在下次启动时自动换成加密的；换电脑或换用户后解不开，需要重新填。解不开的那份不删（2026-12-04 起）：Mac 上钥匙串问的时候点了「拒绝」也是解不开，以前接着改任何一项设置都会把它删掉，重启后点「始终允许」也找不回来；现在原样存回去，直到重新填或自己清空，设置页 key 那一栏会写「解不开，原来的还在」（`isSecretUnreadable`）

- 代码：`settings/secretBox.ts`、`settings/settingsStore.ts`（测试：`settings/settingsStore.spec.ts`）、`packages/main/src/custom/secretStore.mts`、`packages/main/src/custom/secretChannel.ts`
- 接入点：`packages/main/src/main.mts`（`registerSecretStore`）

## 设置页：顶部有分区导航；明暗主题直接三选一（不用再点开弹窗）；加了…

设置页：顶部有分区导航；明暗主题直接三选一（不用再点开弹窗）；加了「直播抓取」一节；FFmpeg 那一行不再显示原版的红色提示

- 代码：`settings/SettingsPage.tsx`、`settings/SettingsRow.tsx`、`settings/settings.global.sass`
- 接入点：`components/basic/Theme/ThemeProvider.tsx`、`ThemeContext.ts`（多给出 `theme`、`changeTheme`）
