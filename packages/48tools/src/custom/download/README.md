# custom/download —— 下载：默认保存位置、文件名、保存对话框

每一节是一项功能：做了什么、为什么这样做（带日期的是当时定下来的事）、代码在哪、接在原版的哪里。
新加功能时在最后加一节，并在 [总表](../README.md) 这个模块的那一行补上名字。

## 音频断点续传

音频断点续传（每 40 个分片记录一次进度到「文件名.part.json」）、m4a 写入标题 / 成员 / 日期

- 代码：`download/audioExtract.ts`、`download/audioResumeState.ts`、`download/audioResume.tsx`
- 接入点：`Pocket48Record.tsx`（下载音频前询问是否接着下）、`Pocket48M3u8Download.worker.ts`（`resume`、`audioMeta`）

## 下载速度、剩余时间、进度条

下载速度、剩余时间、进度条

- 代码：`download/downloadMeter.ts`、`download/formatProgress.ts`、`download/ffmpegStats.ts`、`download/ProgressDetailSet.ts`、`download/ProgressDetail.tsx`
- 接入点：`Pocket48M3u8Download.worker.ts`、`FFmpegDownload.worker.ts`、`reducers/pocket48.ts`、`Pocket48Record.tsx`

## 分片下载失败自动重试

分片下载失败自动重试：失败后等 2、5、10、20、30、60、60、60 秒再试（一共 8 次、4 分多钟；原来 5 次一共只等半分钟，服务器断开「The server aborted pending request」时很快用完、整场失败，2026-11-23 拉长）；连接 20 秒、首字节 60 秒、60 秒没有数据就断开重试

- 代码：`download/segmentRetry.ts`
- 接入点：`Pocket48M3u8Download.worker.ts` 的 `downloadSegment`（超时）和 `downloadSegmentWithRetry`、`highlight/highlightDownload.ts`

## 停住的分片从断点走代理补完

停住的分片从断点走代理补完（用户 2026-11-24 定的）：直连的分片 10 秒没有新数据（没等到响应也算），或者半路断开、少了一截，就从断点改走口袋48代理（北京节点）把剩下的补完，补完核对大小；直连和代理都没下来的照旧过一会儿重试。没有配置代理时照旧等（重新直连也没用）。起因：用户反映下载很慢、卡住不动。实测（没缓存的录播）：约 1% 的分片会停在 1 MB 的整数倍处，60 秒后服务器才断开，停住时重新直连、续传、换别的美国节点全要等满那一分钟，从断点走北京代理 2.5～11.5 秒补完；以前只按顺序提前下 4 个，一个停住整场跟着停。改完用真录播试：250 个分片里停住 10 个，全部自动补完，进度最长 3.4 秒没动，重新下一遍逐个比对内容一致。下载队列里不显示这件事（用户说不用）

- 代码：`download/segmentFetch.ts`
- 接入点：`highlight/highlightTask.ts`（`fetchSegment`）、`Pocket48M3u8Download.worker.ts`（`downloadSegment`）

## 直连下不来的分片改走口袋48代理

直连下不来的分片改走口袋48代理（用户 2026-11-23 要的解决办法）：同一个分片直连失败两次，第 3 次起整个走口袋48代理（北京节点）。实测：成员录播（idol-vod.48.cn）走字节火山 CDN 的美国节点，没缓存的分片要现从国内取；个别分片每次都在同一处断开（沈馨那场第 59 个、徐佳琳那场第 142 个，重试多少次、从断点续传都一样，「The server aborted pending request」），走北京代理从国内节点取 6 秒左右就完整下到、校验码一致。代理整场只有 0.4 MB/s 左右，所以只给下不来的分片用；下载队列里显示「这个分片直连下不来，改走代理下」。手动录播下载的 worker 读不到 localStorage，代理地址随 start 消息传进去

- 代码：`download/segmentRetry.ts`（`segmentViaProxy`、`withRetry` 把第几次传给下载函数）
- 接入点：`highlight/highlightTask.ts`（`fetchSegment`）、`highlight/highlightDownload.ts`、`Pocket48M3u8Download.worker.ts`（`downloadSegment`、start 消息的 `pocket48Proxy`）、`Pocket48Record.tsx`、`download/formatProgress.ts`

## 所有录播下载排队

所有录播下载排队，同一时间只下一场（用户 2026-11-23 定的）：录播切片、自动抓取、录播下载（视频、音频）、公演录播下载、公演录播切片共用一个下载位，后来的在下载队列里显示「排队中：等前面的下载完再下」，先来先下；排队时点停止就直接不排了。每场自己同时下 8 个分片，只是场和场之间不并行（起因是三场一起下时都中途失败「The server aborted pending request」；用户说明这是口袋48 服务器那边的问题，最近经常这样，界面上显示成「网络波动」，和同时下几场关系不大）。切片下完分片就让给下一场（合并在本机做）。直播录制、B 站公演直播录制不排队（错过就没了）

- 代码：`download/downloadSlot.ts`（排队）、`downloadQueue/slotTasks.ts`（用 worker 下载的地方：轮到了才开始、排队时显示和取消）
- 接入点：`highlight/highlightDownload.ts`（`downloadReplay`）、`downloadQueue/recordTasks.ts`（`recordTaskQueue`）、`Pocket48Record.tsx`、`Live48/InVideo/InVideo.tsx`（公演录播下载也登记到下载队列）

## 分片并行下载

分片并行下载：同时 8 个（2026-11-24 从 4 个加上来的，实测没缓存的录播 4 个 2.0～2.7 MB/s、8 个 3.9～5.8 MB/s），一个停住时后面的照常往前下。录播切片哪个先下完先放好，停止后再来只下缺的；录播下载（视频、音频）按顺序处理，下好了还没轮到的不占名额，最多提前 100 个。停止时取消所有请求，正在等着重试的也马上结束。速度按最近 30 秒算

- 代码：`download/segmentPrefetcher.ts`、`download/downloadMeter.ts`
- 接入点：`highlight/highlightDownload.ts`（`downloadSegments`）、 `Pocket48M3u8Download.worker.ts` 的 `downloadParts`、`downloadSegment`（登记请求）、`run`、`stop`；`download/audioExtract.ts`

## 保存对话框默认打开 local/pocket48.json 里 d…

保存对话框默认打开 `local/pocket48.json` 里 `downloadDir` 指定的文件夹

- 代码：`download/defaultSaveDir.ts`
- 接入点：`utils/remote/dialog.ts` 的 `showSaveDialog`

## 只下载音频

只下载音频（边下载边提取 AAC，保存为 m4a）

- 代码：`download/audioExtract.ts`
- 接入点：`Pocket48M3u8Download.worker.ts`（`audioOnly`）、`FFmpegDownload.worker.ts`（`audioOnly`）、`Pocket48Record.tsx`（按钮）
