# custom/capability —— 本机能力：按这台电脑上装了什么开关功能（Feature Flag）

每一节是一项功能：做了什么、为什么这样做（带日期的是当时定下来的事）、代码在哪、接在原版的哪里。
新加功能时在最后加一节，并在 [总表](../README.md) 这个模块的那一行补上名字。

## 本机能力探测

2026-12-04 加的（用户要的：Mac 上也要切片，要靠本地的功能通过能力探测做隔离）。同一套代码跑在 Windows 和 Mac 上，两边装的东西不一样：
Mac 上 Homebrew 普通的 ffmpeg 没有 libass（压不了字幕），Anaconda 的 ffmpeg 没有 libx264，显卡编码是 VideoToolbox 不是 NVIDIA，
从「访达」打开时找不到 `~/.local/bin` 里的 agy。以前缺了什么要等切片跑到一半 ffmpeg 报错才知道；现在先探测，缺了不开始，并说清楚缺什么、怎么补。

探测什么（`capabilityProbe.ts`）：

- ffmpeg：设置里选的那个（没选时 Mac 上默认 ffmpeg-full，见 [common/](../common/README.md)）能不能运行、版本、有哪些编码器和滤镜（`-encoders`、`-filters`）
- 显卡编码：真的编几帧试一下（和切片合成用的是同一份结果，`highlight/highlightEncoder.ts` 的 `pickEncoder`）
- 本地打轴模型：这种电脑有没有运行程序、装没装
- agy：`agy --version` 能不能运行

算成哪几个开关（`capabilityCore.ts`，纯函数，有测试）：

| 开关 | 开的条件 | 关了怎样 |
| --- | --- | --- |
| ffmpeg | 能运行 | 状态面板红色 |
| 切片合成 | ffmpeg 能运行，有 `subtitles`（libass）、`loudnorm`、`silencedetect` 滤镜，有 libx264 或者能用的显卡编码 | 切片不开始，原因里写缺哪个滤镜 / 编码器；Mac 上提示 `brew install ffmpeg-full` |
| 显卡编码 | 试编成功 | 不拦，切片用 CPU（慢一些，结果一样） |
| 本地打轴模型 | 有运行程序（Windows、Apple 芯片的 Mac）并且装好了 | 切片走 agy 时原来就要求装（`highlightUnavailable` 里原有的那条） |
| agy 命令行 | `agy --version` 能运行 | 切片选了「本机的 agy」时不开始；走接口时用不到，灰色 |

什么时候探测：启动后 2 秒（在自动抓取开始之前）；打开设置页「录播切片」时；设置里换了 ffmpeg 以后下一次要用时（结果按 ffmpeg 的路径记，路径变了就是旧的）；
切片因为缺东西被拦下时后台再探一次（装好以后再点一次就行，不用重启）；状态面板「本机能力」旁边的「重新检查」。还没探测完时不拦（真缺东西 ffmpeg 自己会报错）。

在哪看得到：状态面板的「本机能力」一栏（现在的设置用不到的功能是灰的，不算问题）；设置页「录播切片」最上面，做不了切片时有一条黄色提示；
所有开始切片的地方（录播列表的「自动切片」、自动抓取、B 站公演、公演日速报）都经过 `highlightUnavailable`，被拦下时显示同样的原因。

- 代码：`capability/capabilityCore.ts`（开关怎么算、状态面板的几行）、`capability/capabilityProbe.ts`（探测）、`capability/capabilityStore.ts`（结果、什么时候重探）、`capability/ClipCapabilityNotice.tsx`（设置页的提示）；测试 `capability/capabilityCore.spec.ts`
- 接入点：`highlight/highlightTask.ts` 的 `highlightUnavailable`（`clipBlocked`）、`shell/startup.ts`（启动后探测）、`status/StatusPanel.tsx`（`CapabilitySection`）、`highlight/HighlightOption.tsx`（`ClipCapabilityNotice`）、`recap/recapTask.ts`（没准备好时写出具体原因）
