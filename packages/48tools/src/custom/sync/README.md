# custom/sync —— 多端同步：内容包的校验和安装、成员名单从服务器取

每一节是一项功能：做了什么、为什么这样做（带日期的是当时定下来的事）、代码在哪、接在原版的哪里。
新加功能时在最后加一节，并在 [总表](../README.md) 这个模块的那一行补上名字。

## 个性化设置的多端同步

个性化设置的多端同步：切片的提示词、成片和封面的排版、配色，加上几项配置（专有词汇、B 站公演录哪些队和在什么时间段查、各队的主色、发布标题里队伍怎么叫），打成一个签了名的「内容包」放在自己的服务器上（和在线状态是同一个服务），每台设备启动时同步一次、以后每 10 分钟看一眼有没有新的（只问几百字节的说明，有新的才下载）；也可以不经过服务器，直接读本机的一个文件夹。程序自带一份默认内容，没同步到时用它。内容包是会被直接运行的代码，装上之前要验 Ed25519 签名（私钥只在打包的电脑上，服务器上没有）和 SHA-256；没通过的不装，连不上服务器时用上次存在本机的。设置页「网络」里一行文字写着现在的版本、签名状态和到期时间。`node scripts/custom/buildPack.mjs` 打包并签名（签名默认管 10 年，过期只提示、不停用）。成员名单也从同一个服务取（`GET /members`，见「成员的队伍和拼音」一行）。公演录哪些队、时段、各队主色的默认值在 `basic/packConfig.ts`

- 代码：`sync/packTypes.ts`、`sync/packRegistry.ts`（现在用的是哪一份）、`sync/packVerify.ts`、`sync/packSync.ts`、`sync/PackStatusRow.tsx`、`sync/memberSource.ts`（成员名单从同步服务取）、`basic/`（自带的默认内容）、`highlight/highlightPromptTypes.ts`、`highlight/highlightGraphicsTypes.ts`、`highlight/highlightAssCore.ts`、`highlight/highlightStageCore.ts`、`highlight/highlightColor.ts`、`scripts/custom/buildPack.mjs`
- 接入点：`shell/AppShell.tsx`（启动后 `startPackSync`）、`settings/SettingsPage.tsx`、`pocket48Proxy/pocket48Proxy.ts`（本机配置的 `packPublicKey`、`packDir`）、`highlight/highlightGemini.ts`、`highlightStage.ts`、`highlightGlossary.ts`、`glossaryFile.ts`、`highlightTheme.ts`、`highlightAss.ts`、`highlightStageAss.ts`、`highlightCover.ts`、`highlightPipeline.ts`、`bilibili/gongyanSchedule.ts`（改成从 `pack()` 取）、`services/48/jsdelivrCDN/index.ts`（`requestRoomId` 先问同步服务）、`room/memberDirectory.ts`、`jest.config.cjs`（`setupFiles`）、`.gitignore`

## 一台设备改，其他设备只拿

内容包（提示词、排版、配色、配置）只在一台设备上改和签名，其他设备只从服务器拿打好的包、验过签名再用，自己不改。
这样签名私钥只在那一台设备上；别的设备丢了、换了都不影响内容。

- 源文件（`custom/private/`，不进仓库）在发布时一并备份到自己的服务器，换电脑时取回来接着改。备份和取回的脚本带着服务器的地址，放在本机的 `local/` 里，不进仓库。
- 备份里不带签名私钥：私钥丢了就重新生成一把，把新的公钥换到每台设备的 `packPublicKey`。
- 各设备自己的设置（保存位置、时区、用哪个模型……）不在内容包里，也不同步，留在各自的本机。
