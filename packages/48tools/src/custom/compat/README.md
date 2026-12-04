# custom/compat —— 跟着 Electron、依赖升级要做的兼容

每一节是一项功能：做了什么、为什么这样做（带日期的是当时定下来的事）、代码在哪、接在原版的哪里。
新加功能时在最后加一节，并在 [总表](../README.md) 这个模块的那一行补上名字。

## Electron 从 35 升到 45

Electron 从 35 升到 45（35 在 2025 年 9 月已停止维护；上游仍停在 35）。界面里不能再用 electron 的 `clipboard`，换成同名的替代（浏览器自带的剪贴板接口）；打包时如果 `node_modules/electron/dist` 不存在会先下载（42 起安装依赖不再自动下载 Electron）；安装后脚本改成可以重复执行（原来每装一次就给 `@reduxjs/toolkit` 的源码多加一行 `@ts-expect-error`，第二次安装后构建会报错）。回退：切回升级前的提交，重新 `yarn install` 再打包

- 代码：`compat/clipboard.ts`、`scripts/custom/packWin64.mjs`（`ensureElectronDist`）
- 接入点：根目录和 `packages/48tools` 的 `package.json`（electron 版本）、`yarn.lock`；`Pocket48Login.tsx`、`GetLiveUrl.tsx`、`Pocket48Live.tsx`、`Pocket48Record.tsx` 的 `clipboard` import；`scripts/postInstall.mts` 的 `fixReduxjsToolkitTypeError`
