# custom/time —— 时间：整个程序按一个时区显示（默认北京时间）

每一节是一项功能：做了什么、为什么这样做（带日期的是当时定下来的事）、代码在哪、接在原版的哪里。
新加功能时在最后加一节，并在 [总表](../README.md) 这个模块的那一行补上名字。

## 整个程序的时间按北京时间

整个程序的时间按北京时间，和这台电脑的时区无关（用户 2026-11-23 定的；以前列表、文件名、导出按电脑时区，切片、公演按北京时间，混着用），设置页「时间」里可以换时区（设置项 `timeZone`，也可以跟随这台电脑）。按它走的：房间消息、首页、直播 / 录播 / 公演列表的时间，下载、录制、导出的文件名里的时间，导出的房间消息（开头写明是哪里的时间），`pocket48_live_log.txt`，青春时刻的起止时间和选择器，各平台「上次登陆时间」（改成存 ISO；以前存的是电脑时区的文字，按电脑时区换算）。固定北京时间、不跟着设置变的：切片、公演、音频信息里的日期（`beijingDate`，写在画面、发布标题和文件夹名上；文件夹名还用来认出是不是同一场）、公演自动录制查开播的时段、打包写的日期。改之前存下来的文件不改名。新加的代码不要直接 `dayjs().format`、`getHours`（`timeZone.spec.ts` 会扫出来）

- 代码：`time/timeZone.ts`（换算，不读设置）、`time/appTime.ts`（`showTime`、`showNow`、`useTimeZone` 等）、`time/ZonedDatePicker.tsx`（选日期）、`time/TimeZoneOption.tsx`（设置页）
- 接入点：`utils/utils.ts`（`getFileTime`）、`InVideo.tsx`、`Pocket48Live.tsx`、`Pocket48Record.tsx`、`utils/autoGrab.ts`、`RoomMessage/utils/formatData.ts`、`SearchMessage.tsx`、`Qingchunshike/`、`Douyin.tsx`、`WeiboLogin/`、`BilibiliLogin/Qrcode.tsx`、`AcFunLogin/Qrcode.tsx`、`room/roomTime.ts`、`room/roomExport.ts`、`room/RoomSearch.tsx`、`home/HomeDashboard.tsx`、`settings/SettingsPage.tsx`、`scripts/custom/packWin64.mjs`
