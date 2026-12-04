# custom/server —— 连自己那台服务器：地址、密钥、证书指纹、连接状态

多台设备（几台电脑、以后的手机）共用一台自己的服务器：在线状态、成员名单、个性化设置（内容包）、舆情、直播间进出、转好的语音文字，都从它那里同步。
这个模块只管「怎么连」；每项功能自己的接口函数在各自的模块里（`room/presenceApi.ts`、`opinion/opinionApi.ts`、`sync/`、`transcribe/serverVoiceWatcher.ts`、`recap/recapApi.ts`）。
2026-12-04 从 `room/presenceApi.ts` 里拆出来的：以前它叫「在线状态服务的客户端」，其实所有功能都靠它。

## 怎么连

- 地址、这台设备的密钥、证书指纹都在本机 `local/pocket48.json`（不进仓库，不写进代码）：
  `serverUrl`、`serverKey`、`serverCert`（证书文件）或 `serverCertPin`（SHA-256 指纹）。以前叫 `presenceUrl` / `presenceKey` / `presenceCert` / `presenceCertPin`，还认。
- 地址必须是 https（http 只允许本机，开发、测试用），否则不连：http 会把密钥明文发出去。
- 严格核对证书指纹：TLS 握手完成后、发任何请求头之前核对，对不上立即断开。不缓存 TLS 会话，每次都完整握手、每次都核对。
- 除 `GET /health` 外，请求都带 `Authorization: Bearer <这台设备的密钥>`。直连服务器，不走口袋48 专用代理。
- 没配置时，所有靠服务器的功能静默不启用，程序照常用。

- 代码：`server/serverClient.ts`（`getServerConfig`、`requestServerJson`、`createPinnedAgent`、`ServerApiError`）；测试 `room/presencePin.spec.ts`、`room/presenceStore.spec.ts` 里的 `presenceApi` 一组

## 每台设备一把密钥，各有各的权限

服务器给每台设备单独发一把密钥，每把密钥写明能用哪几项；哪台设备丢了、不用了，只收回它那一把，别的设备不受影响。
权限按功能分（接口路径的第一段）：

| 权限 | 接口 | 是什么 |
| --- | --- | --- |
| `presence` | `GET /presence`、`GET /events` | 成员在线状态、上下线记录 |
| `list` | `POST /list` | 把这台设备关注的成员告诉服务器（决定服务器盯哪些人） |
| `members` | `GET /members` | 成员名单 |
| `pack` | `GET /pack/manifest`、`GET /pack/file` | 个性化设置（切片的提示词、画面排版、配色、配置） |
| `live` | `GET /live/now`、`GET /live/events` | 直播间进出 |
| `opinion` | `GET /opinion/*` | 舆情、转好的语音文字、房间看点 |

程序这边不用知道自己有哪些权限：照常请求，服务器按密钥决定给不给。

- 某一项返回 403 `forbidden`：这把密钥没有这项权限。只有那一项功能用不了，别的照常；状态面板的「服务器」一行会写明用不了的是哪几项。
- 返回 401，或者 403 `expired` / `revoked`：密钥不对、过期了、被收回了。状态面板报错，提示换密钥。
- 连不上（网络、服务没起来、证书指纹不对）：等它恢复；状态面板显示上次连上是什么时候。

- 代码：`server/serverHealth.ts`（`noteServerResult` 由 `serverClient.ts` 每次请求后调；`useServerHealth` 给状态面板）；测试 `status/status.spec.ts` 的 `serverHealth` 一组
- 服务器那一边怎么发密钥、怎么收回：见本机 `local/README.md`（不进仓库）
