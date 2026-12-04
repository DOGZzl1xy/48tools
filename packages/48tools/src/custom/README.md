# custom/ —— 本仓库在原版 48tools 之上的改动

自定义逻辑都放在这里（主进程的在 `packages/main/src/custom/`），原版文件里只留很少的「接入点」，
方便以后合并原作者的更新。合并冲突时，到对应模块的 README 里找「接入点」，照着加回去。

本机私有配置（代理节点、登录 token）在仓库根目录的 `local/`，已被 `.gitignore` 忽略。

录播切片的提示词、排版、配色和几项配置可以做成「内容包」放在自己的服务器上，各台设备启动时同步下来；
程序自带一份默认的。见 [basic/README.md](basic/README.md)。各模块 README 里讲提示词怎么写、封面怎么画的地方，说的是作者自己那一份内容：它们的代码在内容包的源文件里，不在仓库里；
对应的 `highlight/highlightGemini.ts`、`highlightStage.ts`、`highlightAss.ts`、`highlightStageAss.ts` 是拼请求、读结果、合成画面的那一半，
提示的文字和具体的排版从 `sync/packRegistry.ts` 的 `pack()` 取。

## 整体结构

三层，各管各的：

- **界面和功能**（这个文件夹）：每个模块一个文件夹，纯逻辑和界面分开写，纯逻辑旁边有 `*.spec.ts` 测试。
- **主进程**（`packages/main/src/custom/`）：托盘、单实例、窗口、代理守护、系统加密。
- **自己的服务器**（可选，多端同步）：在线状态、成员名单、个性化设置、舆情。怎么连在 [server/](server/README.md)；没配置时这些功能静默不启用。

几条贯穿各模块的线：

- **原版文件只留接入点**：改动都在 `custom/` 里，原版文件里只加一两行把它接进去。每个模块的 README 里写了接在哪。
- **后台任务统一启动、统一登记**：程序开着就一直跑的检查都在 [shell/startup.ts](shell/startup.ts) 启动，每一轮的结果报给 [status/](status/README.md) 的登记表，状态面板上看得到。
- **连服务器只走一个口子**：[server/serverClient.ts](server/serverClient.ts)（核对证书指纹、带这台设备的密钥），连接状态记在 `server/serverHealth.ts`。
- **提示词、画面、配色从内容包取**：`sync/packRegistry.ts` 的 `pack()`；程序自带一份默认的（[basic/](basic/README.md)），同步到服务器上的那份以后换成那份。
- **时间只走一个口子**：[time/](time/README.md)，整个程序按一个时区显示（默认北京时间），界面代码里不直接按电脑时区写时间（有测试盯着）。
- **状态存在哪**：设置、游标、界面开关在 localStorage；房间消息、上下线、语音文字在 IndexedDB；每一场录播的清单在它自己的文件夹里；本机私有配置在 `local/`。

## 模块一览

每个模块自己的 README 里是详细的功能记录（做了什么、为什么、代码在哪、接在原版的哪里）。
合并原作者的更新有冲突时，到对应模块的 README 里找「接入点」，照着加回去。

| 模块 | 干什么 | 里面的功能 | 详细说明 |
| --- | --- | --- | --- |
| `shell/` | 应用外壳：侧边栏、标题栏、Ctrl+K 搜索、后台任务的统一启动 | 窗口最上面的按钮；应用外壳；自绘标题栏；顶层页面的「返回」换成页面标题；Ctrl+K 还能搜到设置、下载队列、自动抓取配置 | [shell/README](shell/README.md) |
| `status/` | 状态面板：后台任务登记表、口袋48 登录有没有效、登录失效提示 | 后台任务登记表；口袋48 登录有没有效；登录失效提示；状态面板 | [status/README](status/README.md) |
| `capability/` | 本机能力：探测这台电脑上的 ffmpeg、显卡编码、打轴模型、agy，按功能开关（Feature Flag） | 本机能力探测 | [capability/README](capability/README.md) |
| `server/` | 连自己那台服务器：地址、密钥、证书指纹、连接状态 | 怎么连；每台设备一把密钥，各有各的权限 | [server/README](server/README.md) |
| `sync/` | 多端同步：内容包的校验和安装、成员名单从服务器取 | 个性化设置的多端同步 | [sync/README](sync/README.md) |
| `room/` | 房间消息：聊天记录、未读数、成员名单、在线状态和直播间进出的显示 | 口袋房间消息改成聊天界面；房间的「全部消息」；房间的地址以口袋的聊天频道表为准；关注成员的新消息提示；房间页面拆成几块；房间消息只画一段……共 12 项 | [room/README](room/README.md) |
| `opinion/` | 舆情监测：从服务器拉成员房间里判出来的事，到提醒线弹提醒 | 舆情监测 | [opinion/README](opinion/README.md) |
| `transcribe/` | 语音转文字：本机转、服务器转好的拉下来、缓存 | 语音转文字；语音播放条换成自己画的；服务器转好的语音文字拉到本机 | [transcribe/README](transcribe/README.md) |
| `live/` | 直播：自动抓取、直播结束后下录播、录制格式 | 直播录制断线重连；自动抓取；自动录制保存到 local/pocket48.json 的 liv…；自动抓取改成直播结束后下载录播、切片；自动抓取留着的录播；自动抓取随程序启动……共 8 项 | [live/README](live/README.md) |
| `pocket48Record/` | 录播下载页：列表、筛选、出错提示 | 录播列表加载失败提示 | [pocket48Record/README](pocket48Record/README.md) |
| `download/` | 下载：默认保存位置、文件名、保存对话框 | 音频断点续传；下载速度、剩余时间、进度条；分片下载失败自动重试；停住的分片从断点走代理补完；直连下不来的分片改走口袋48代理；所有录播下载排队……共 9 项 | [download/README](download/README.md) |
| `downloadQueue/` | 下载队列：所有下载、录制、切片任务的列表和进度 | 下载队列；下载队列的记录保留到重启后 | [downloadQueue/README](downloadQueue/README.md) |
| `highlight/` | 切片：找爆点、写标题、对字幕、剪、合成、封面 | 切片时给 Gemini 的常识；切片时给 Gemini 的称呼规则；写字幕的提示要求忠于原话；挑爆点再切；先定标题和亮点；封面用哪张图……共 14 项 | [highlight/README](highlight/README.md) |
| `bilibili/` | B 站公演：排期、自动录制、弹幕、把录像接起来 | B 站公演自动录制并切片；公演排期；用口袋48 的公演录播做公演切片 | [bilibili/README](bilibili/README.md) |
| `recap/` | 公演日速报：公演切片做完后做当天的速报 | — | — |
| `basic/` | 程序自带的那一份提示词、排版、配色和配置（没同步到内容包时用它） | — | [basic/README](basic/README.md) |
| `home/` | 首页：常用功能、关注的成员、最近的任务 | 新首页：常用功能卡片、当前任务、全部功能、设置、关于（原版首页 p…；原版首页按平台分组；首页改成看得到东西的 | [home/README](home/README.md) |
| `settings/` | 设置页和设置项的存取（API key 加密保存） | 设置页面；关闭窗口后留在后台运行；API key 加密保存；设置页：顶部有分区导航；明暗主题直接三选一（不用再点开弹窗）；加了… | [settings/README](settings/README.md) |
| `time/` | 时间：整个程序按一个时区显示（默认北京时间） | 整个程序的时间按北京时间 | [time/README](time/README.md) |
| `pocket48Proxy/` | 口袋48 专用代理、本机私有配置（local/pocket48.json）、请求那一层 | 口袋48接口走代理、接口默认 20 秒超时；打包后的程序也能找到 local/；直播录制断线重连也走代理；首页「口袋48代理」设置；登录弹窗自动填入 local/pocket48.json 的 to… | [pocket48Proxy/README](pocket48Proxy/README.md) |
| `pocket48Api/` | 口袋48 接口出错时给用户看的说明 | 首页「口袋48代理」按钮显示代理是否在运行 | [pocket48Api/README](pocket48Api/README.md) |
| `pocket48Headers/` | 模拟的口袋48 客户端版本和请求头 | 请求头模拟 iOS 口袋48 7.1.48 | [pocket48Headers/README](pocket48Headers/README.md) |
| `common/` | 几个模块共用的小工具（IndexedDB、等待、读写 JSON、回收站、按系统区分、退出时结束子进程） | 几个模块共用的小工具；按系统区分的几件小事；程序退出时结束还在运行的子进程 | [common/README](common/README.md) |
| `buildInfo/` | 窗口标题上的版本和提交号 | 窗口标题加「-custom」；打包这台电脑能用的版本（Windows 64 位 / macOS Apple 芯片） | [buildInfo/README](buildInfo/README.md) |
| `packages/main/src/custom/` | 主进程：托盘、单实例、窗口、代理守护、系统加密 | 启动应用时自动拉起 local/xray 代理并守护；只允许运行一个 48tools；主窗口：默认宽 1280、画好再显示（不闪白屏）、最小化时定时器不…；主窗口、播放器窗口禁止跳到外部网页 / 打开新窗口；开发模式 F5 / Ctrl+R 刷新、F12 开发者工具；macOS 顶部菜单；macOS 从「访达」打开时补 PATH | [main/README](../../../main/src/custom/README.md) |
| `compat/` | 跟着 Electron、依赖升级要做的兼容；Windows 和 macOS 一套代码 | Electron 从 35 升到 45；macOS 适配 | [compat/README](compat/README.md) |
| `player/` | 回放窗口：弹幕跟着播放进度出现 | 回放窗口的弹幕跟着播放进度出现 | [player/README](player/README.md) |
| `security/` | 安全：只用浏览器打开 http(s) 链接 | 只用浏览器打开 http(s) 链接 | [security/README](security/README.md) |
| `table/` | 表格里的「操作」列、录播下载页的表格 | 表格「操作」列；录播下载页 | [table/README](table/README.md) |
| `theme/` | 主题：颜色、明暗、统一的按钮样式 | 现代化主题；颜色统一；统一的「返回」按钮 | [theme/README](theme/README.md) |

## 原版文件里的其他小改动

- `services/48/index.ts`：录播列表请求显式传 `record: true`；按成员查询不再先请求一次最新列表。
- `Pocket48Record.tsx`：下载结束后删除中间生成的 `.m3u8` 文件。
- `pages/Index/FFmpegOption/FFmpegOption.tsx`：「FFmpeg配置」按钮不再用红色。
- `sweet.config.ts`：把 DLL 配置里已弃用的 `[hash]` 换成 `[fullhash]`。
- `scripts/utils.mjs`：Windows 下用拼好的命令字符串调用 shell，消除 Node 的 DEP0190 警告。
- 根目录 `tsconfig.json`：`skipLibCheck: true`；`.gitignore`：不再忽略 `yarn.lock`，忽略 `local/`；`.gitattributes`：文本文件统一用 LF。

## 写新代码时要注意

- 加新的后台任务（定时检查、定时拉取）：在 `shell/startup.ts` 的 `TASKS` 里登记一行并在那里启动，每一轮跑完调 `status/taskRegistry` 的 `taskOk` / `taskFailed`；
  不要在组件里自己开定时器，否则它停了、失败了没人知道。
- 加要靠本机装的东西的功能（某个 ffmpeg 滤镜、编码器、命令行工具）：在 `capability/` 里探测、算成一个功能开关，开始之前看开关，
  缺了就不开始并说清楚缺什么；不要等跑到一半让 ffmpeg 报错。按系统分开的地方从 `common/platform.ts` 取，不要各处自己判断 `process.platform`。
- 加新的服务器接口：接口函数放在用它的模块里，请求一律走 `server/serverClient` 的 `requestServerJson`；地址、密钥、指纹不写进代码。
- 每加一项功能：在它所在模块的 README 里加一节，并在上面「模块一览」那一行补上名字。总表不写细节。
- 界面代码（`packages/48tools`）的生产构建会用 `babel-plugin-delay-require` 把 node 模块（`fs`、`path`、`process` 等）改成用到时才加载，
  加载语句插在所在代码块的开头。所以**不要在 `for` / `while` 的头部直接调用 node 模块**（例如 `for (const x of [process.cwd()])`），
  先把值存到变量里再循环。开发模式不会出问题，只有打包后才报错；打包脚本会检查这种写法，并在打包后启动一次程序确认没有报错。
- 界面代码开启了 React Compiler（自动缓存组件的渲染结果）。组件渲染时**不要直接读会变化的外部数据**
  （例如 `localStorage`、模块里的变量、`getSetting()`、`isFollowed()`），也不要原地修改已经交给界面的对象；
  否则数据变了界面不刷新。正确的做法：数据放进 store，用 `useSyncExternalStore` 之类的 hook 取出来，再从它算出要显示的值；
  更新时生成新的对象（参考 `downloadQueue/downloadQueue.ts`、`settings/settingsStore.ts`、`room/roomStore.ts`）。
- 提示词、成片和封面的排版、配色和「多端同步」那一行列的几项配置，程序里的 `custom/basic/` 只是自带的默认内容。要改自己实际在用的那一份，改内容包的源文件并重新打包发布（见 [basic/README.md](basic/README.md)），不要改 `custom/basic/`。
- 同一套代码跑在 Windows 和 macOS 上：要按系统分开的地方（快捷键的写法、程序数据放在哪个文件夹、是不是 macOS）
  从 `common/platform.ts` 取，不要各自判断 `process.platform`；主进程里按系统分开的地方集中在 `packages/main/src/custom/`。
  改完要想一下另一个系统上会怎样，哪些功能目前只在 Windows 上有，见 [compat/README.md](compat/README.md) 的「macOS 适配」。
- 口袋48的接口地址和请求头都是抓包得来的，过期时界面会提示「可能需要重新抓包更新」，到时更新
  `pocket48Headers/pocket48ClientInfo.ts` 和 `services/48/index.ts`。

## 测试

- 单元测试：`custom/` 下的 `*.spec.ts`，在 `packages/48tools` 目录运行 `node --run test`。`CUSTOM_BASIC=true node --run test` 只测程序自带的默认内容（75 个文件，609 个测试）；本机有内容包的源文件时，不带这个环境变量会先装上它再跑，连它自己的测试一起（见 [basic/README.md](basic/README.md)）。提交前两种都要过。
  其中 `highlight/highlightPipeline.spec.ts` 最后一组测试是真的把录播切片跑一遍（下载、问 Gemini、合成；也可以只下载），平时跳过，
  要跑时按那个文件开头的说明设置环境变量。
  Mac 上要用带 libass 的 ffmpeg（`brew install ffmpeg-full`，装好后把它的 `bin` 放在 PATH 最前面）：Homebrew 普通的 `ffmpeg` 没有字幕和文字滤镜，这几组测试会失败而不是跳过。
  `bilibili/gongyanSource.spec.ts`（把几段录像接起来）和 `highlight/highlightStagePipeline.spec.ts`（公演切片完整走一遍：假的 Gemini、
  真的剪和合成，约 40 秒；`STAGE_KEEP=<文件夹>` 可以把成片和封面留下来看）、`highlight/highlightDraftPipeline.spec.ts`
  （直播切片从写标题到渲染、改标题走一遍；`DRAFT_KEEP` 同上）、`highlightSharp.spec.ts`、`radioPhotos.spec.ts`、`highlightCoverPicture.spec.ts` 里做图的部分要用本机的 ffmpeg，没有时跳过。
  除了纯函数，房间消息的加载和同步（`room/roomStore.spec.ts`）、语音转文字的状态（`transcribe/transcribeStore.spec.ts`）
  也有测试，接口和缓存用假的代替。
- 界面检查：`node scripts/custom/uiCheck.mjs`（仓库根目录）。启动一个测试窗口把自定义的几个页面走一遍，
  确认关键的东西都在、没有报错，并截图。要先构建（脚本开头有说明）。只看不改，不会调用语音转文字接口。
