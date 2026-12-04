# custom/pocket48Api —— 口袋48 接口出错时给用户看的说明

每一节是一项功能：做了什么、为什么这样做（带日期的是当时定下来的事）、代码在哪、接在原版的哪里。
新加功能时在最后加一节，并在 [总表](../README.md) 这个模块的那一行补上名字。

## 首页「口袋48代理」按钮显示代理是否在运行

首页「口袋48代理」按钮显示代理是否在运行；接口出错时的说明（代理没运行 / IP 被拒 / 接口或版本可能过期，需要重新抓包）

- 代码：`pocket48Api/apiErrorText.ts`、`pocket48Proxy/Pocket48ProxyOption.tsx`、`pocket48Record/recordListError.ts`
- 接入点：`Pocket48Record.tsx`、`utils/autoGrab.ts`
