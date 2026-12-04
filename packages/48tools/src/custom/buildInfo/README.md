# custom/buildInfo —— 窗口标题上的版本和提交号

每一节是一项功能：做了什么、为什么这样做（带日期的是当时定下来的事）、代码在哪、接在原版的哪里。
新加功能时在最后加一节，并在 [总表](../README.md) 这个模块的那一行补上名字。

## 窗口标题加「-custom」

窗口标题加「-custom」（`48tools - 上游版本号-custom`）；打包的提交号记在程序目录的 `resources/app/build-info.json`

- 代码：`buildInfo/buildLabel.ts`
- 接入点：`src/index.tsx`

## 打包这台电脑能用的版本（Windows 64 位 / macOS Apple 芯片）

只打包当前系统的一个版本：`node --run pack`（`pack:win`、`pack:mac` 会先核对是不是在对应的系统上）。
Windows 输出 `build/48tools-win64/48tools.exe`；最后替换程序目录时如果文件夹暂时被占用（比如杀毒软件在扫描），会自动重试。
macOS 输出 `build/48tools-mac-arm64/48tools.app`（只打 Apple 芯片，2026-11-23 定的：这台 Mac 是 M4，不考虑 Intel）：
图标是原画收进 macOS 的圆角方块（`statics/titleBarIconMac.icns`，换原画后跑 `python3 scripts/custom/macIcon.py` 重新生成）；只留中文语言包，打好后用本机临时签名（`codesign --sign -`）重新签一次，否则改过程序名的 Electron 在 Apple 芯片上可能打不开；
不用开发者证书、不公证，只给自己这台 Mac 用。每次重新打包签名都会变，第一次读取保存的 API key 时系统可能问要不要让 48tools 使用钥匙串，选「始终允许」。
打好的程序要留在仓库的 `build/` 里（启动时从程序所在目录往上找 `local/`），macOS 上也别拖进「应用程序」文件夹。
打包后两个系统都会启动一次程序（约 10 秒）确认没有报错，再用 `--quit` 关掉。2026-12-04 从 `packWin64.mjs` 改名为 `pack.mjs`，Windows 的步骤没变

- 代码：`scripts/custom/pack.mjs`、`scripts/custom/macIcon.py`
- 接入点：根目录 `package.json` 的 `pack`、`pack:win`、`pack:mac`
