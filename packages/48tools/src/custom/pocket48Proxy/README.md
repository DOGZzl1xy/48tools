# custom/pocket48Proxy —— 口袋48 专用代理、本机私有配置（local/pocket48.json）、请求那一层

每一节是一项功能：做了什么、为什么这样做（带日期的是当时定下来的事）、代码在哪、接在原版的哪里。
新加功能时在最后加一节，并在 [总表](../README.md) 这个模块的那一行补上名字。

## 口袋48接口走代理、接口默认 20 秒超时

口袋48接口走代理、接口默认 20 秒超时

- 代码：`pocket48Proxy/pocket48Got.ts`、`pocket48Proxy/pocket48Proxy.ts`
- 接入点：`services/48/index.ts`、`services/48/login/index.ts`：`got` 换成 `pocket48Got`

## 打包后的程序也能找到 local/

打包后的程序也能找到 `local/`（从启动目录、exe 所在目录往上找，各找 8 层）

macOS 上另外从最外层 `.app` 所在的目录往上找（2026-12-04 修的）。Mac 的界面进程是
`48tools.app/Contents/Frameworks/48tools Helper (Renderer).app/Contents/MacOS` 里的程序，从那里往上 8 层到不了仓库根目录；
从「访达」、程序坞打开时启动目录又是 `/`。结果打包后的 Mac 版界面找不到 `local/pocket48.json`：口袋48 接口不走代理（海外 403）、
不连自己的服务器（没有在线状态），关注列表换公式照时搜索也失败。打包脚本的启动检查以前从程序所在目录启动，所以没发现；
现在启动检查和界面检查（`scripts/custom/uiCheck.mjs`）在 Mac 上都从 `/` 启动，界面检查还会看状态面板里代理、服务器是不是用上了 `local/` 的配置

- 代码：`pocket48Proxy/pocket48Proxy.ts`（`localSearchStarts`）；测试 `pocket48Proxy/pocket48Proxy.spec.ts`
- 接入点：无

## 直播录制断线重连也走代理

直播录制断线重连也走代理

- 代码：`pocket48Proxy/pocket48Proxy.ts`
- 接入点：`Pocket48Live.tsx`、`utils/autoGrab.ts` 传 `pocket48Proxy`；两个直播下载 worker 调 `setPocket48ProxyForWorker`

## 首页「口袋48代理」设置

首页「口袋48代理」设置

- 代码：`pocket48Proxy/Pocket48ProxyOption.tsx`
- 接入点：`pages/Index/Index.tsx`

## 登录弹窗自动填入 local/pocket48.json 的 to…

登录弹窗自动填入 `local/pocket48.json` 的 token

- 代码：`pocket48Proxy/pocket48Proxy.ts`
- 接入点：`Pocket48Login.tsx`、`TokenForm.tsx`
