# custom/buildInfo —— 窗口标题上的版本和提交号

每一节是一项功能：做了什么、为什么这样做（带日期的是当时定下来的事）、代码在哪、接在原版的哪里。
新加功能时在最后加一节，并在 [总表](../README.md) 这个模块的那一行补上名字。

## 窗口标题加「-custom」

窗口标题加「-custom」（`48tools - 上游版本号-custom`）；打包的提交号记在程序目录的 `resources/app/build-info.json`

- 代码：`buildInfo/buildLabel.ts`
- 接入点：`src/index.tsx`

## 只打包 Windows 64 位

只打包 Windows 64 位：`node --run pack:win`，输出 `build/48tools-win64/48tools.exe`；最后替换程序目录时如果文件夹暂时被占用（比如杀毒软件在扫描），会自动重试

- 代码：`scripts/custom/packWin64.mjs`
- 接入点：根目录 `package.json` 的 `pack:win`
