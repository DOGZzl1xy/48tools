# custom/pocket48Headers —— 模拟的口袋48 客户端版本和请求头

每一节是一项功能：做了什么、为什么这样做（带日期的是当时定下来的事）、代码在哪、接在原版的哪里。
新加功能时在最后加一节，并在 [总表](../README.md) 这个模块的那一行补上名字。

## 请求头模拟 iOS 口袋48 7.1.48

请求头模拟 iOS 口袋48 7.1.48，设备 ID 本机固定

- 代码：`pocket48Headers/pocket48ClientInfo.ts`
- 接入点：`utils/snh48.ts` 的 `createHeaders`
