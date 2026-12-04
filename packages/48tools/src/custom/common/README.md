# custom/common —— 几个模块共用的小工具（IndexedDB、等待、读写 JSON、回收站）

每一节是一项功能：做了什么、为什么这样做（带日期的是当时定下来的事）、代码在哪、接在原版的哪里。
新加功能时在最后加一节，并在 [总表](../README.md) 这个模块的那一行补上名字。

## 几个模块共用的小工具

几个模块共用的小工具：IndexedDB 的打开和 Promise 包装、等一会儿、读写 localStorage 里的 JSON

- 代码：`common/idb.ts`、`common/util.ts`
- 接入点：无
