# custom/downloadQueue —— 下载队列：所有下载、录制、切片任务的列表和进度

每一节是一项功能：做了什么、为什么这样做（带日期的是当时定下来的事）、代码在哪、接在原版的哪里。
新加功能时在最后加一节，并在 [总表](../README.md) 这个模块的那一行补上名字。

## 下载队列

下载队列：侧边栏底部的入口（显示进行中的任务数和总进度），任何页面都能看到录播下载、直播录制、转 mp4 的进度

- 代码：`downloadQueue/downloadQueue.ts`、`downloadQueue/DownloadQueuePanel.tsx`、`downloadQueue/recordTasks.ts`
- 接入点：`shell/AppShell.tsx`（面板）、`Pocket48Record.tsx`（开始 / 进度 / 结束）

## 下载队列的记录保留到重启后

下载队列的记录保留到重启后（localStorage 的 `DOWNLOAD_QUEUE_HISTORY`；关闭时没完成的显示成「已停止」），右上角「清除记录」清掉已经结束的记录（不删文件）；录播下载点了停止的显示「已停止」并说明下载到一半的内容留在哪里（视频在保存的文件里，音频在 `.part.aac` 里可以接着下，备用方案在 `.cache` 文件夹里），以前文件已经存在时会误显示成「已完成」；失败或停止的录播下载可以「重试」（这次运行里开始的任务才有）

- 代码：`downloadQueue/downloadQueue.ts`、`downloadQueue/DownloadQueuePanel.tsx`、`downloadQueue/recordTasks.ts`
- 接入点：`Pocket48Record.tsx`（`recordTaskStart` 传入重试函数；`handleStopClick` 调 `recordTaskStopping`）
