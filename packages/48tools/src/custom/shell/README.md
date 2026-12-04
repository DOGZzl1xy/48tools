# custom/shell —— 应用外壳：侧边栏、标题栏、Ctrl+K 搜索、后台任务的统一启动

每一节是一项功能：做了什么、为什么这样做（带日期的是当时定下来的事）、代码在哪、接在原版的哪里。
新加功能时在最后加一节，并在 [总表](../README.md) 这个模块的那一行补上名字。

## 窗口最上面的按钮

窗口最上面的按钮，提示往下弹：往上弹会被窗口右上角的最小化 / 最大化 / 关闭按钮挡住（2026-11-23 用户报的，逐页查过：切片、房间消息的标题栏，直播抓取、公演直播、房间电台、小红书、SHOWROOM 的「查看帮助」）

- 代码：—
- 接入点：`components/HelpButtonGroup/HelpButtonGroup.tsx`、`room/ChatView.tsx`、`highlight/HighlightsPage.tsx`（`placement`）

## 应用外壳

应用外壳：常驻侧边栏（功能列表、下载队列、代理状态）、页面切换动效、Ctrl+K 搜索功能、Ctrl+B 收起侧边栏（macOS 上是 ⌘K、⌘B，提示文字也跟着变）

- 代码：`shell/AppShell.tsx`、`shell/navConfig.tsx`、`shell/shellStore.ts`、`shell/CommandPalette.tsx`、`shell/shell.global.sass`
- 接入点：`src/index.tsx`（包住 `<Routers />`）

## 自绘标题栏

自绘标题栏（Windows、macOS）：系统标题栏隐藏，标题由界面显示，右上角仍是系统的最小化 / 最大化 / 关闭按钮（macOS 是左上角的红黄绿按钮，标题栏左边让出它们的宽度）。从左右滑出的面板（下载队列等）从标题栏下面开始，否则它的关闭按钮落在拖动窗口的区域里点不动

- 代码：`shell/AppShell.tsx`、`packages/main/src/custom/windowTuning.mts`
- 接入点：`packages/main/src/ProcessWindow.mts`

## 顶层页面的「返回」换成页面标题

顶层页面的「返回」换成页面标题（子页面仍然显示返回）

- 代码：`shell/PageTitle.tsx`
- 接入点：`components/Header/Header.tsx`

## Ctrl+K 还能搜到设置、下载队列、自动抓取配置

Ctrl+K 还能搜到设置、下载队列、自动抓取配置；方向键选到看不见的项时列表跟着滚。侧边栏：窗口拖窄时自动收起、拖宽时恢复；同一平台的「视频」和「直播」图标用线条 / 实心区分

- 代码：`shell/CommandPalette.tsx`、`shell/shellStore.ts`、`shell/navConfig.tsx`
- 接入点：无

## 侧边栏按「做什么」分组

2026-12-04 重排的（以前按平台分，「口袋48」一组里有 9 项，看的、下的、做片的混在一起）：
「看消息」（房间消息、舆情监测、房间电台）、「录制和下载」（直播抓取、录播下载、公演直播、公演录播）、「做切片」（切片、公演排期）这三组每天用，默认展开；
原版带的其他平台（B 站、A 站、抖音、快手、小红书、微博、SHOWROOM）合成一组「其他平台」，和「视频工具」一样默认收着（当前页面所在的组会自动展开）。
每一项的 key 没有变（首页的常用功能、搜索是按 key 找的）。展开、收起的记录换了一个键（`SHELL_CLOSED_GROUPS_V2`），以前存的不用了。

- 代码：`shell/navConfig.tsx`（`shellNavGroups`、`defaultClosedGroups`）、`shell/AppShell.tsx`

## 后台任务统一启动；底部的状态行

以前后台的检查是 AppShell 里十来个 `useEffect` 各启动各的。现在都在 `shell/startup.ts` 的 `startBackgroundWork` 里：先登记（名字、多久一次、靠什么），再启动，AppShell 只调一次。
侧边栏底部原来的「口袋48代理运行中」换成了状态行：登录、代理、服务器、每个后台任务合成一个点和一句话，点开是状态面板（见 [status/README](../status/README.md)）。
口袋48 的登录失效时页面顶上有提示。

- 代码：`shell/startup.ts`、`shell/AppShell.tsx`、`shell/shellStore.ts`（`statusOpen`）
- 接入点：`src/index.tsx`（AppShell 包住路由，没有变）
