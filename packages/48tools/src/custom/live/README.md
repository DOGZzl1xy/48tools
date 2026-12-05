# custom/live —— 直播：自动抓取、直播结束后下录播、录制格式

每一节是一项功能：做了什么、为什么这样做（带日期的是当时定下来的事）、代码在哪、接在原版的哪里。
新加功能时在最后加一节，并在 [总表](../README.md) 这个模块的那一行补上名字。

## 直播录制断线重连

直播录制断线重连（3 秒后重连，查询失败会重试，连续 3 次秒断才结束）、ffmpeg 日志只留最近 300 条

- 代码：`live/liveReconnect.ts`
- 接入点：`Pocket48LiveDownload.worker.ts`、`DownloadAndTranscoding.worker.ts` 的 ffmpeg 结束回调

## 自动抓取

自动抓取：按成员 ID 匹配（原版写错不生效）、昵称不再当正则、出错有提示、一个成员出错不影响其他成员

- 代码：`live/autoGrabHelpers.ts`
- 接入点：`utils/autoGrab.ts`

## 自动录制保存到 local/pocket48.json 的 liv…

自动录制保存到 `local/pocket48.json` 的 `liveRecordDir`（没有就用 `downloadDir`）；录完按 `liveRecordFormat` 转成 mp4（无损封装或压缩）

- 代码：`live/liveRecording.ts`、`live/convertRecording.ts`、`live/LiveRecordDirHint.tsx`
- 接入点：`utils/autoGrab.ts`、`Pocket48Live.tsx`（录制开始 / 结束）、`LiveOptions.tsx`（提示）

## 自动抓取改成直播结束后下载录播、切片

自动抓取改成直播结束后下载录播、切片（用户 2026-11-23 定的）：盯着的成员开播时只记下来（写进 pocket48_live_log.txt，下载队列里挂一项「直播中，结束后…」），不录直播流（录下来的没有弹幕）；点「开始自动抓取」时勾选要什么：完整直播（下载整场录播和弹幕 .lrc）、切片（找完爆点等你挑好再切，等的时候录播留着），或者两个都要（至少勾一个，记住这次的选择）。之后每 3 分钟查一次录播出来没有（直播地址变成录播的 m3u8），从开播算起最多等 12 小时；出来了就下载完整录播（和切片下载录播是同一套：同时下几个分片、卡住重试、下完合成 mp4；电台只存 m4a 录音（`-vn`，画面只是口袋48的占位图「成员暂时离开」，曾昕妍 44 分钟的电台存进去是 521 MB，只存录音 19 MB），电台封面存成同名的 .jpg（用户 2026-11-23 定的：用这场直播的封面图，也就是播放页上看到的那张，getLiveOne 的 coverPath；下载时先存录播开头那一帧兜底，封面图取得到就换上，不是图片时不换）；文件名和「录播下载」手动下的一样，弹幕是同名的 .lrc，保存到自动抓取设置的文件夹），勾了切片就用下好的录播和弹幕做切片（数量「自动」，不再下载一遍；电台也切）；只勾切片的，切完删掉录播、弹幕和电台的封面，只留切片。切片失败、停止、没设置好 Gemini 时录播照样留着；在下载队列里重试切片成功后照样按勾选处理。还没做完的存在本机（`AUTO_GRAB_PENDING`），重启程序后接着等、接着下（下到一半的分片不用重下）、接着切。旧版「录制并自动切片」没做完的待办自动转过来：下载录播来切，切完连当时录的录像一起删。页面上手动点「录制」照常录直播流

- 代码：`live/replayGrab.ts`、`live/replayGrabCore.ts`（流程，不碰界面和网络）、`live/AutoGrabActionsForm.tsx`（勾选）
- 接入点：`utils/autoGrab.ts`（发现开播时 `trackLive`，原版的录制去掉了）、`Pocket48Live.tsx`（开始时的对话框）、`live/autoGrabRunner.ts` 和 `settings/settingsStore.ts`（`autoGrabActions`；没有时按旧的 `autoGrabMode` 换算：录制并切片 → 只切片，别的 → 只要完整直播）、`highlight/highlightTask.ts`（`downloadFullReplay`、`startHighlightFromFile`）、`live/liveRecording.ts`（只剩手动录制用）、`live/AutoGrabOptionsPage.tsx`（说明文字）、`shell/AppShell.tsx`（启动后 `resumeReplayGrabs`）

## 自动抓取留着的录播

自动抓取留着的录播（切片失败、停止时录播保留着），在「录播下载」里再点「更多 → 自动切片」时直接用，不把整场重新下一遍：在直播录制文件夹里找「[口袋48录播]_…_liveId__….mp4」，电台找「[口袋48录播音频]_…_liveId__….m4a」（视频直播不找 m4a：那是手动「下载音频」下的，没有画面）（旁边还有 .parts 文件夹的是没下完的，不算；同名 .lrc 是弹幕，电台同名的 .jpg 是封面）。切片开始前一律先建工作文件夹：用已经下好的录播切片时前面没有下载这一步，以前文件夹不存在，ffmpeg 报「Error opening output files」（2026-11-23 曾昕妍、刘诗彤两场实际遇到）

- 代码：`live/replayGrabCore.ts`（`keptReplayOf`）
- 接入点：`highlight/highlightTask.ts`（`startHighlight` 的准备步骤）、`highlight/highlightPipeline.ts`（`processHighlight` 先建工作文件夹）

## 自动抓取随程序启动

自动抓取随程序启动：启动几秒后自动开始监听（设置里可以关：`autoGrabAutoStart`），要什么（完整直播、切片）用上次手动开始时勾的（`autoGrabActions`）；运行时侧边栏「直播抓取」上有绿点，首页也显示状态

- 代码：`live/autoGrabRunner.ts`
- 接入点：`shell/AppShell.tsx`（启动）、`Pocket48Live.tsx`（手动开始时记住勾选）

## 新的自动抓取配置页

新的自动抓取配置页：成员从名单里选（按名字、拼音、队伍搜，可以一键加入关注的成员），名单里没有的另外输入；设置页指定了录制文件夹时这里不用再填目录。保存的格式和原版一样（原版页面 `pages/48/Pocket48/LiveOptions` 保留不动）

- 代码：`live/AutoGrabOptionsPage.tsx`
- 接入点：`pages/48/Index.tsx` 的 `LiveOptions` 路由

## Mac 上压缩录像的备用编码器

Mac 上压缩录像的备用编码器（2026-12-04）：录完压缩成 mp4（`mp4-compress`）时，libx264 都用不了（配置的 ffmpeg 和 PATH 上的都没有）就用系统自带的编码器。以前不分系统都试 Windows 的 `h264_mf`，Mac 上没有它，直接退回无损封装、不压缩；现在 Mac 上用 `h264_videotoolbox`：码率和 h264_mf 一样按分辨率 × 帧率估算（540×960@20 约 0.9 Mbps），`-g 250`、`-profile:v high`、`yuv420p` 和切片合成时一样（`highlight/highlightEncoder.ts`）。Windows 不变

- 代码：`live/convertRecording.ts`（`encoderCandidates`）
- 接入点：无（`live/liveRecording.ts` 录完调用，和以前一样）

## 成员把直播删了：不再傻等；成员名单改了下一轮就生效

用户 2026-12-06 问的：两个成员的直播「明明有回放，软件里抓不到」。查下来是两件不同的事：

- 一场直播被成员自己删掉了，口袋48 对它的回答是状态码 10049「该成员直播已被删除」，不会有录播。以前程序认不出来，在下载队列里挂着「直播中」一直等满 12 小时，看不出为什么。
  现在连着两次（隔 3 分钟）都是这个回答就不等了，记成「已停止」，写明「这场直播被成员删掉了，没有录播」；只说了一次不算（免得接口偶尔说错）。
- 另一个成员根本不在自动抓取的名单里（房间消息里关注了她，但那是另一份名单），所以从来没记过她的直播。
  自动抓取的成员名单以前只在「开始」时读一次，改了要停了再开；现在每一轮都重新读，在「自动抓取配置」里加人、删人，下一轮就生效。
  状态面板「自动抓取」那一行会写出现在盯着哪几个人。间隔和要什么（完整直播、切片）还是开始时定的。

- 代码：`live/replayGrabCore.ts`（`isLiveDeleted`、`DELETED_CHECKS`）、`live/replayGrab.ts`（`isReplayReady`）、`live/autoGrabRunner.ts`（`currentUsers`）；测试 `live/replayGrabCore.spec.ts`
