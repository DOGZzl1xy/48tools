# custom/home —— 首页：常用功能、关注的成员、最近的任务

每一节是一项功能：做了什么、为什么这样做（带日期的是当时定下来的事）、代码在哪、接在原版的哪里。
新加功能时在最后加一节，并在 [总表](../README.md) 这个模块的那一行补上名字。

## 新首页：常用功能卡片、当前任务、全部功能、设置、关于（原版首页 p…

新首页：常用功能卡片、当前任务、全部功能、设置、关于（原版首页 `pages/Index/Index.tsx` 保留不动）

- 代码：`home/HomeDashboard.tsx`、`home/home.global.sass`
- 接入点：`router/Routers.tsx` 的首页路由

## 原版首页按平台分组

原版首页按平台分组（原版首页现在不再作为首页显示，改动保留）

- 代码：`home/navGroups.tsx`
- 接入点：`pages/Index/Index.tsx` 的 `nativeRender`

## 首页改成看得到东西的

首页改成看得到东西的：常用功能、关注的成员（未读数、最新一条消息）、正在直播（和自动抓取的状态）、最近的下载。原来的「全部功能」和侧边栏重复，去掉了

- 代码：`home/HomeDashboard.tsx`、`home/home.global.sass`
- 接入点：无（仍是首页路由）
