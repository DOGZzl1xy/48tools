# custom/room —— 房间消息：聊天记录、未读数、成员名单、在线状态和直播间进出的显示

每一节是一项功能：做了什么、为什么这样做（带日期的是当时定下来的事）、代码在哪、接在原版的哪里。
新加功能时在最后加一节，并在 [总表](../README.md) 这个模块的那一行补上名字。

## 口袋房间消息改成聊天界面

口袋房间消息改成聊天界面：搜索成员（带头像）、关注列表、上滑自动加载更早的消息、每分钟自动取最新消息、每条消息带发送者头像（别的成员串门发的消息显示名字）、点「直播」卡片播放直播或回放（查不到时提示已失效）、消息缓存在本机（IndexedDB，下次打开先显示本地的，再补上新发的）、导出（原版页面 `pages/48/RoomMessage` 保留不动）

- 代码：`room/RoomPage.tsx`、`room/roomStore.ts`、`room/MessageBubble.tsx`、`room/liveCard.ts`、`room/roomCache.ts`、`room/room.global.sass`
- 接入点：`pages/48/Index.tsx` 的 `RoomMessage` 路由

## 房间的「全部消息」

房间的「全部消息」（成员 + 粉丝）：标题栏可以切换「只看成员 / 全部消息」，默认只看成员。用的是抓包得到的 `list/all` 接口。两种消息各自缓存；每次进入房间两种都会取并存到本机（没在看的那种在后台取）。全部消息每个房间本地最多保留最新 20000 条（`localStorage` 的 `ROOM_ALL_CACHE_MAX` 可以改）。缓存改成分批读取（每次 500 条），数据库升到版本 2。导出的是本地已有的全部内容

- 代码：`room/roomApi.ts`、`room/roomCache.ts`、`room/roomStore.ts`（`RoomStream`、`setMode`、`readAllCached`）、`room/MessageBubble.tsx`（粉丝 / 礼物消息的显示）
- 接入点：`room/RoomPage.tsx`；`pages/48/RoomMessage/utils/formatData.ts` 的 `formatSendData` 加了 `keepAll` 参数（导出全部消息时保留粉丝的消息）

## 房间的地址以口袋的聊天频道表为准

房间的地址以口袋的聊天频道表为准（用户 2026-12-02 发现的：杨宝君的房间「一直没有消息」）：一个成员名下有好几个频道（聊天、「直播」等），「找房间」的接口（`server/jump`）给的不一定是聊天的那个，有时是只有开播通知的「直播」频道；以前查到一次就记在本机（缓存和未读记录里），记错了就一直只看得到开播卡片。现在用抓包看到的 `server/channel/list`（一次返回所有在籍成员的聊天频道，一次运行里留 12 小时）：进房间时对一下，本机缓存记的是别的频道就清掉、从聊天频道重新取；后台数未读也用同一个地址。表里没有的成员（已经离开、房间关闭的）和没取到表的时候照旧：本机记的 → `jump`

- 代码：`room/roomChannels.ts`、`room/roomApi.ts`（`requestServerChannelList`）
- 接入点：`room/roomStore.ts`（`ensureChannel`、`openStream`）、`room/unreadWatcher.ts`（`probe`）

## 关注成员的新消息提示

关注成员的新消息提示（数字提示统一用主题色，2026-11-23 用户定的；失败、代理断开这类状态还是红的）：后台每 2 分钟检查一次关注成员的房间，未读条数显示在关注列表的头像气泡和侧边栏「房间消息」上；进入房间后清零，并用「以下是新消息」标出从哪里开始没看过；这条线在屏幕上方时，右上角有「N 条新消息」按钮，点一下跳到第一条新消息。未读比打开房间时读进来的第一批（500 条）还多时，会自动把本地缓存读到「上次看到哪」为止，所以一进房间线和按钮就都在（`roomStore.ts` 的 `dividerBeyondLoaded`、`loadBackTo`，在 `ChatView.tsx` 里触发）。「看到哪了」存在本机（localStorage 的 `ROOM_UNREAD`）

- 代码：`room/unreadStore.ts`、`room/unreadWatcher.ts`、`room/RoomUnreadBadge.tsx`
- 接入点：`shell/AppShell.tsx`（启动后台检查、侧边栏数字）、`room/roomStore.ts`（`reportMessages`）、`room/RoomPage.tsx`

## 房间页面拆成几块

房间页面拆成几块（原来一个 673 行的文件）：成员栏、聊天区、滚动、导出、查找各管各的

- 代码：`room/RoomPage.tsx`（外壳）、`room/MemberPanel.tsx`、`room/ChatView.tsx`、`room/useChatScroll.ts`、`room/roomExport.ts`、`room/RoomSearch.tsx`
- 接入点：同上（`pages/48/Index.tsx` 的 `RoomMessage` 路由）

## 房间消息只画一段

房间消息只画一段：已加载的消息再多，页面上最多同时画 600 条（往上翻多画一批、把最下面的收掉，往下同理），翻得再远也不会越来越卡；跳转、加载更早的消息时眼前的内容不动。右下角有「回到底部」，离开底部期间来了新消息会变成「有新消息」

- 代码：`room/useChatScroll.ts`
- 接入点：`room/ChatView.tsx`

## 房间消息的界面固定在内容面板里

房间消息的界面固定在内容面板里：绝对定位贴满面板（不占面板的滚动高度），消息列表、成员列表滚到头以后滚轮不传给外面（`overscroll-behavior: contain`）。以前按「整页高度」撑开，和面板差几十像素时，消息列表滚到底后会接着滚整个面板，顶部的工具栏被推出去点不到（2026-11-23 用户报的）

- 代码：`room/room.global.sass`（`.room`、`.room-scroll`、`.room-side-list`）
- 接入点：`shell/shell.global.sass`（去掉不再用的 `--shell-page-height`）

## 成员的队伍和拼音

成员的队伍和拼音：房间的成员栏、标题、别的成员串门发的消息、首页都显示队伍（沈馨 → NII）；搜索成员可以输入名字、拼音（全拼，或姓和名的首字母）、成员 ID、队伍。数据经过 `services/48/jsdelivrCDN` 的 `requestRoomId` 取：配置了同步服务时来自它维护的那份名单（口袋48 官方的成员总表和公开名单合成，新成员、预备生都有，见「个性化设置的多端同步」一行），没配或者取不到时是原版就在用的公开名单 `roomId.json`；存在本机，一天更新一次。自动抓取选成员、房间里的队伍、搜索、切片时给 Gemini 的名单、在线状态找房间号用的都是这一份

2026-12-04：配了同步服务、拿到的却是公开名单时（服务连不上，或者密钥没有 `members` 权限），以前每次要名单都把公开名单整份重新下载一遍（地址带时间戳，不走缓存）、整份重写进 localStorage；
在线状态每次发关注清单前都要名单，清单发失败时每 25 秒重试一次，就是每 25 秒下一遍。现在记住上一次去取的时间：这种情况一小时最多试一次（手上一份都没有时 5 分钟）；
这种一小时一次的重试取回来内容没变就不重写本机存的那一份（正常的一天一次更新照样存，记下时间，重启后不用再取）；内容没变也不通知界面；几处同时要名单时共用一次请求。`services/48/jsdelivrCDN` 原版的代码没动

- 代码：`room/memberDirectory.ts`、`room/memberSearch.ts`；测试 `room/memberDirectory.spec.ts`
- 接入点：`room/MemberPanel.tsx`、`room/ChatView.tsx`、`home/HomeDashboard.tsx`、`live/AutoGrabOptionsPage.tsx`

## 在房间里查找

在房间里查找：搜索本机存下来的消息（文字、回复、翻牌、发送者名字、语音转好的文字），或者跳到某一天；点结果会把那里到现在的消息读出来并滚过去

- 代码：`room/RoomSearch.tsx`、`room/roomSearchText.ts`、`room/roomCache.ts`（`searchRoomCache`、`firstCachedSince`）、`room/roomStore.ts`（`loadBackTo`）
- 接入点：`room/ChatView.tsx`（标题栏的放大镜）

## 鼠标放到房间消息的时间上显示完整日期和时间

鼠标放到房间消息的时间上显示完整日期和时间（按设置里的时区，以前「更多」菜单里的「按北京时间显示」去掉了）；`[太阳]` 这类文字表情显示成 emoji；清除房间缓存前先确认；成员栏可以收起成一列头像（窗口窄时默认收起）

- 代码：`room/roomTime.ts`、`room/emojiText.ts`、`room/ChatView.tsx`、`room/MemberPanel.tsx`
- 接入点：`room/MessageBubble.tsx`

## 成员在线状态

成员在线状态：关注的成员头像右下角有一个小点（在线＝主题色实心，离线＝灰色实心，状态未知＝灰色空心圈），鼠标放上去只显示「在线 / 离线 / 状态未知」，不带时间；房间标题里写着当前状态：在线时是「已在线 X 分钟」（不写几点上线），离线时是「离线 · 上次在线 21:16」（不是今天的带上「昨天」或日期），未知只写状态、鼠标放上去有原因；上线、下线会作为一行记录插在房间消息里（不算未读）。数据来自自己部署的在线状态服务，按登录的口袋账号区分：启动时和关注列表变化时把整份关注清单发给服务端（`POST /list`），每 25 秒用 HTTPS 取一次状态（`GET /presence`），启动、断线恢复、电脑睡醒后用 `GET /events` 把错过的上下线补回来。服务地址、密钥、证书指纹只写在本机的 `local/pocket48.json`（`presenceUrl`、`presenceKey`、`presenceCertPin`），不进仓库；没配置就整个不启用。地址必须是 https（http 只允许本机）；先核对证书指纹，再发带密钥的请求。服务连不上、数据过期时显示「状态未知」，不会当成下线。测试窗口（`TEST=true`）只读：照常取状态，但不发关注清单（测试用的数据和平时用的可能是同一个账号，发了会把服务端那份真实的清单整份换掉）

2026-12-04：服务器连不上时不再照常每 25 秒问一次。连着失败时间隔拉长：1 分钟、2 分钟，最多 5 分钟，成功一次就回到 25 秒；
取状态（`GET /presence`）和发关注清单（`POST /list`）各算各的，清单发不上去不耽误取状态。直播间进出记录（`room/liveWatcher.ts`，平时每 30 秒）也一样拉长。
这台设备的密钥没有 `list` 权限（`POST /list` 返回 403 `forbidden`）时，重试也没用：这次运行里不再发关注清单，在线状态照常取；
状态面板「服务器」一行写着用不了关注名单，「成员在线状态」一行也写明原因（403 `expired` / `revoked` 是密钥本身的问题，照常按间隔重试）。
一轮里发清单和取状态都失败时，只标一次「服务不可用」；只是清单没发上去不再把所有人标成「状态未知」，以 `GET /presence` 的结果为准

- 代码：`room/presenceApi.ts`、`room/presenceWatcher.ts`、`room/liveWatcher.ts`（`retryDelayMs`，两边共用）、`room/presenceStore.ts`、`room/presenceCache.ts`（IndexedDB 的 `custom-room-presence`，每人最多 2000 条）、`room/PresenceDot.tsx`；测试 `room/presenceWatcher.spec.ts`、`room/liveWatcher.spec.ts`
- 接入点：`shell/AppShell.tsx`（启动轮询）、`room/roomStore.ts`（`onFollowChange`）、`room/ChatView.tsx`、`room/MemberPanel.tsx`、`home/HomeDashboard.tsx`、`room/memberDirectory.ts`（名单带上 `account`、`serverId`）、`pocket48Proxy/pocket48Proxy.ts`（本机配置的字段）、`sweet.config.ts`（`tls`）

## 关注列表的头像用公式照

2026-12-04 用户发现关注列表里叶凡的头像是口袋里自己换的头像，别人都是公式照。原因：从成员名单关注、名单里又没带头像时，
以前用房间消息里发送者的头像补上，那是成员在口袋48 自己设的头像（地址在 `source3.48.cn/avatar/` 下面），不是公式照。
现在关注时和进入房间页时，头像不是公式照（空的、或者是 `/avatar/` 下的个人头像）的，按名字搜一次成员，用搜到的那位（`ownerId` 对得上）的公式照换掉；
搜不到就留着原来的头像；接口出错时也先留着，下次再问；已经是公式照的不再去问。每人每次启动最多问成功一次（搜索接口要登录：登录了的话，进入房间页时、后台每 2 分钟检查新消息时都对整个关注列表做一遍，首页也显示这些头像，不用等打开房间页）

- 代码：`room/roomStore.ts`（`isPersonalAvatar`、`adoptAvatar`、`repairFollowAvatars`）；测试 `room/roomStore.spec.ts` 的「关注列表的头像」
- 接入点：`room/MemberPanel.tsx`（登录后调用 `repairFollowAvatars`）、`room/unreadWatcher.ts`（每一轮检查开始时调用）
