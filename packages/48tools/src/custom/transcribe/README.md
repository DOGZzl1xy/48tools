# custom/transcribe —— 语音转文字：本机转、服务器转好的拉下来、缓存

每一节是一项功能：做了什么、为什么这样做（带日期的是当时定下来的事）、代码在哪、接在原版的哪里。
新加功能时在最后加一节，并在 [总表](../README.md) 这个模块的那一行补上名字。

## 语音转文字

语音转文字：房间里的语音（语音消息、翻牌的语音回答、语音回复：成员用语音回复粉丝的消息或送的礼物，类型 AUDIO_REPLY / AUDIO_GIFT_REPLY，原版不认，上面引用回复的是什么、下面是语音）后面有「转文字」按钮，点一下把语音发给配置好的接口识别，文字显示在播放条下面。转好的文字和这段语音都存在本机（IndexedDB 的 `custom-transcripts`，和房间消息缓存分开，清除房间缓存不会删掉），同一条语音只转一次；原来的语音地址失效时改用本机存的那份播放。设置页「语音转文字」里选接口类型：Google Gemini（`generateContent`，默认模型 `gemini-3.5-flash-lite`）或 OpenAI 兼容（`/audio/transcriptions`，给用其他服务商的人），填 API key、模型、接口地址，「测试」按钮用 key 取一次模型列表。「参考聊天内容」开关（默认开）：转写时把语音前后的文字一起发给接口，帮模型把粉丝昵称、礼物名写对——取语音前 10 分钟到后 2 分钟里成员自己发的文字（离语音最近的 12 条）、前 15 分钟里粉丝送的礼物（谁送了什么），翻牌语音还带上提问；消息从房间的本地缓存和已加载的消息里读。Gemini 是把它们作为「参考」写进提示，OpenAI 兼容接口是放进 `prompt` 字段（只取最后 400 字）。关掉就只发语音（`sttHints: false`）。两种接口各存各的 key；key 只在请求头里，只发给填写的接口地址，地址必须是 https。key 也可以写在 `local/pocket48.json`（`sttGeminiKey` / `sttOpenaiKey`）

- 代码：`transcribe/transcribeApi.ts`、`transcribe/transcribeStore.ts`、`transcribe/voiceHints.ts`、`transcribe/transcriptCache.ts`、`transcribe/VoiceMessage.tsx`、`transcribe/TranscribeOption.tsx`
- 接入点：`room/MessageBubble.tsx`（语音改用 `VoiceMessage`）、`settings/SettingsPage.tsx`、`settings/settingsStore.ts`（`stt*` 设置项）、`room/roomCache.ts`（`readRoomCacheBetween`：按时间段读缓存）、`room/room.global.sass`

## 语音播放条换成自己画的

语音播放条换成自己画的（跟着主题变色，没播放也显示时长，同一时间只播一条）；转好的文字可以复制；重新转失败时原来的文字不丢；参考内容按语音所在的房间找；导出房间消息时带上转好的文字；转过的语音文件只保留 6 个月（启动后自动清理，文字一直保留，缓存数据库升到版本 2）

- 代码：`transcribe/VoicePlayer.tsx`、`transcribe/VoiceMessage.tsx`、`transcribe/transcribeStore.ts`、`transcribe/transcriptCache.ts`（`purgeOldAudio`、`getAllTranscripts`）、`room/roomExport.ts`
- 接入点：`room/MessageBubble.tsx`、`shell/AppShell.tsx`（启动后清理）、`pages/48/RoomMessage/utils/HTMLComponents.tsx`（导出的 HTML 里显示 `transcript`）

## 服务器转好的语音文字拉到本机

服务器转好的语音文字拉到本机：配置了在线状态服务时，每 30 分钟从舆情服务的 `GET /opinion/voices` 拉一次（第一次全拿，之后带游标只拿新转好的），存进语音转文字的缓存（新表 `serverVoices`，按语音地址存，带房间和时间；缓存数据库升到版本 3）。房间里的语音有服务器的字就直接显示，本机自己转的优先、不会被盖掉；文字后面的图标是 复制、来源（云＝服务器转的，电脑＝本机转的）、重新转（主题色）；搜索能搜到，那段聊天本机没存的语音也列出来（可以直接听）；导出时一起带上；设置页「语音转文字」里显示存了多少条。语音文件不提前下载

- 代码：`transcribe/serverVoiceCore.ts`、`transcribe/serverVoiceWatcher.ts`、`transcribe/transcriptCache.ts`（`putServerVoices`、`searchServerVoices`）、`transcribe/transcribeStore.ts`（`applyServerVoices`）
- 接入点：`shell/AppShell.tsx`（`startServerVoiceWatcher`）、`transcribe/VoiceMessage.tsx`、`transcribe/TranscribeOption.tsx`、`room/RoomSearch.tsx`、`room/ChatView.tsx`、`room/roomExport.ts`
