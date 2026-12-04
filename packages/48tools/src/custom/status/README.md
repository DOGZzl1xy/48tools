# custom/status —— 状态面板：后台任务登记表、口袋48 登录有没有效、登录失效提示

一处看清「现在什么在跑、什么坏了」。2026-12-04 加的：在这之前后台任务各管各的，失败只写进控制台；
12-03 口袋48 的登录在别处重新登过以后，这里的 token 作废，接口照常返回、只是没有内容，一整天收不到消息，界面上什么都看不出来。

## 后台任务登记表

程序开着就一直在跑的检查（房间新消息、在线状态、舆情、内容包同步、公演开播检查……）都在 `taskRegistry.ts` 登记，每一轮跑完报一次结果：

- `defineTask` 登记（名字、多久一次、靠什么）；`taskOk` / `taskFailed` 报这一轮的结果；`taskOff` 表示这一轮没跑（没登录、没配置、设置里关了），不算失败；
  `trackTask` 包住一轮检查，按有没有抛错自动记。
- 登记和启动都在 `shell/startup.ts` 一个地方。加新的后台任务：在那里的 `TASKS` 加一行、启动它，它自己每轮调 `taskOk` / `taskFailed`。
- 只记在内存里，重启后重新开始记。

- 代码：`status/taskRegistry.ts`
- 接入点：`shell/startup.ts`；各个任务里报结果的地方：`room/unreadWatcher.ts`、`room/presenceWatcher.ts`、`room/liveWatcher.ts`、`opinion/opinionWatcher.ts`、`transcribe/serverVoiceWatcher.ts`、`sync/packSync.ts`、`recap/recapTask.ts`、`bilibili/gongyanWatcher.ts`、`live/autoGrabRunner.ts`

## 口袋48 登录有没有效

所有口袋48 接口的请求都经过 `pocket48Proxy/pocket48Got.ts`。带着 token 的请求回来以后，在那里把返回的内容交给 `loginHealth.ts` 看一眼：
状态码是 401004（token 作废）就记成「已失效」，正常返回就记成「有效」。只看，不改返回的内容，也不另外发请求去探测。

- 结果按 token 记：重新登录以后 token 变了，旧的「已失效」自动不算数；旧请求晚回来也不会把新登录标成失效。
- 目前只认 401004 这一个状态码（服务器那边 token 作废时见过的就是它）。口袋48 以后换了状态码，要改 `EXPIRED_STATUS`。

- 代码：`status/loginHealth.ts`
- 接入点：`pocket48Proxy/pocket48Got.ts` 的 `afterResponse`；`shell/startup.ts` 接上 `utils/snh48` 的 `getPocket48Token`

## 登录失效提示

登录失效时，每个页面顶上有一条红色的提示（带「去登录」），并弹一次系统通知（程序收在托盘里也看得到）。
关掉以后这一次失效不再显示；重新登录后如果又失效，会再出现。测试窗口不弹系统通知。

- 代码：`status/LoginExpiredBanner.tsx`
- 接入点：`shell/AppShell.tsx`（渲染在页面内容的上面）

## 状态面板

侧边栏底部的状态行是所有状态的总结：一个点（绿 / 黄 / 红）加一句话，点开是状态面板。

- 上半：口袋48 登录、口袋48 代理、服务器（连不上 / 密钥不对 / 这把密钥用不了哪几项，分开说）、个性化设置（版本、有没有过期）。
- 中间：本机能力（ffmpeg、切片合成、显卡编码、本地打轴模型、agy，见 [capability/](../capability/README.md)），旁边有「重新检查」。不算进侧边栏那个点的颜色。
- 下半：每个后台任务上一次什么时候成功、连着失败了几次、失败的原因。
- 程度怎么定：偶尔一次没成只是黄色，连着三次才算红色；超过 4 个周期没跑会提醒（定时器可能停了）；
  登录失效时，靠登录的任务也标红（它们自己看不出来）；没配置、设置里关了的是灰色，不算问题。
- 怎么算出每一行的是纯函数（`statusSummary.ts`），有测试；面板只负责把各个 store 的数据读出来传进去。

- 代码：`status/StatusPanel.tsx`（`CapabilitySection`）、`status/statusSummary.ts`、`status/status.global.sass`；测试 `status/status.spec.ts`
- 接入点：`shell/AppShell.tsx`（状态行、渲染面板）、`shell/shellStore.ts`（`statusOpen`）
