# custom/player —— 回放窗口：弹幕跟着播放进度出现

每一节是一项功能：做了什么、为什么这样做（带日期的是当时定下来的事）、代码在哪、接在原版的哪里。
新加功能时在最后加一节，并在 [总表](../README.md) 这个模块的那一行补上名字。

## 回放窗口的弹幕跟着播放进度出现

回放窗口的弹幕跟着播放进度出现：右边的弹幕栏默认「跟随播放」，视频播到哪里弹幕出到哪里，新的从下面冒出来并自动滚到最新；往上翻时停止自动滚动，出现「N 条新弹幕」按钮；拖动进度条时弹幕跟着变；点弹幕前面的时间，视频跳到那一刻。「全部」是整份弹幕（原版的看法），标出当前播到的那一条。跟随播放只画最近 200 条（原版 `pages/PlayerWindow/Danmu/RecordDanmu.tsx` 保留不动）

- 代码：`player/ReplayDanmu.tsx`、`player/danmuTimeline.ts`、`player/replayDanmu.global.sass`
- 接入点：`pages/PlayerWindow/PlayerWindow.tsx` 的 `danmuRender`（回放时用 `ReplayDanmu`）
