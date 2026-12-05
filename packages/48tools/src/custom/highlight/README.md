# custom/highlight —— 切片：找爆点、写标题、对字幕、剪、合成、封面

每一节是一项功能：做了什么、为什么这样做（带日期的是当时定下来的事）、代码在哪、接在原版的哪里。
新加功能时在最后加一节，并在 [总表](../README.md) 这个模块的那一行补上名字。

## 切片时给 Gemini 的常识

切片时给 Gemini 的常识：成员名单（SNH48、GNZ48、BEJ48、CKG48、CGT48 各队现在的成员和预备生，不要荣誉毕业生，约 1800 字，来自成员名单（见下面「成员的队伍和拼音」一行），开始下载录播前更新），说明主播是哪个队的，要求转写、标题、people 里的名字以名单为准、不写名单里没有的名字，不好判断是谁时结合弹幕判断；和专有词汇一起附在找爆点、写字幕两步的提示后面。（录播查不到有没有连麦：录播列表的 `inMicrophoneConnection` 只表示「现在是不是在连麦」，直播结束后一直是 false，录播详情的 `mergeStreamUrl` 也是空的，2026-11 查过一百多场；所以不做连麦的标记）

- 代码：`highlight/highlightMembers.ts`
- 接入点：`highlight/highlightTask.ts`（生成）、`highlight/highlightGemini.ts`（`LiveMeta.members`）、`highlight/highlightPipeline.ts`

## 切片时给 Gemini 的称呼规则

切片时给 Gemini 的称呼规则：成员都是女生，转写字幕和写标题、简介、看点时第三人称的「tā」都写「她」，明确是男生（弟弟、爸爸、男粉丝）才写「他」（光听声音分不出，模型默认写「他」）；和专有词汇、成员名单一起附在每个提示后面，公演找片段也用

- 代码：`highlight/highlightGemini.ts`（`PRONOUN`）
- 接入点：`highlight/highlightGemini.ts`（`knowledge`）

## 写字幕的提示要求忠于原话

写字幕的提示要求忠于原话：逐字照录，不换近义词（模型会把「全是我活该」写成「纯属我活该」）、不补字、不调语序，重复和改口照写，弹幕不写进字幕；简介只写真的发生的事，弹幕说的和她说的分清，反驳不能写成承认（2026-11 用户指出字幕和简介有脑补）

- 代码：`highlight/highlightGemini.ts`（`scriptRequest`）

## 挑爆点再切

挑爆点再切（用户 2026-11-23 定的）：找完爆点就停下来，清单存在切片文件夹里（`爆点.json`，`切片说明.txt` 照它写），侧边栏「切片」上显示有几场等你挑，找好时弹通知，下载队列里有「去挑爆点」。切片页面左边是各场录播（正在处理、未切片、已切片三组，名字前面是电台 / 直播 / 公演，后面是队伍），右边是这一场的全部爆点：推荐的默认「切片」，别的默认「不切」，每个都能单独改；标题和说明点进去就能改、自动存，可以恢复原来的，改过的交给写字幕那一步（`edited`），字幕、标题、简介以改过的为准。选好以后先写标题、定好再渲染（见下一行），只做选了的，做一个记一个，中途停了接着做；以后随时回来补切，切过的可以改完「重切」（用原来的编号，旧文件换掉）。推荐几个照原来的规则（分数门槛、数量，公演三类各算名额，`recommend`）。等的时候下载好的录播留在 `.work`，切完才删。右键一场（或者右上角「更多」）：在 Explorer 中显示、取消切片（正在切的停下来，自动抓取那一项跟着结束、录播保留着，流程不会卡住；清单留着）、删除完整录播（列出文件，放进回收站：界面进程里的 `shell.trashItem` 在 Windows 上报「Failed to create FileOperation instance」，所以走主进程）、从列表移除；右键一个爆点：切不切、恢复原来的文字、在 Explorer 中显示切片、播放、复制标题。自动抓取的录播等真的切完才按勾选的处理（`waitingEnds`），程序重启后接着等。要求 reason 写清楚具体说了什么、做了什么（以前常写「反差感拉满」，看不出好不好看）。试过让 Gemini 从挑的结果里学口味、重新打分，留一场检验没有更准，用户也觉得不用，没有做

- 代码：`highlight/highlightShow.ts`（清单）、`showStore.ts`（读写、列表）、`pickTask.ts`（写、渲染、改标题、不切了）、`HighlightsPage.tsx`、`HighlightPickItem.tsx`、`HighlightsBadge.tsx`、`HighlightShowMenu.tsx`、`highlights.global.sass`、`common/trashFile.ts`、`packages/main/src/custom/trashFile.mts`、`trashChannel.ts`
- 接入点：`highlight/highlightPipeline.ts`（`findHighlights`、`writeDrafts`、`renderDrafts`）、`highlightTask.ts`、`highlightGemini.ts`（`REASON_RULE`、`editedNote`）、`live/replayGrabCore.ts`（`startClip` 的 `onFound`）、`pages/48/Index.tsx`（路由）、`shell/navConfig.tsx`、`shell/AppShell.tsx`、`downloadQueue/DownloadQueuePanel.tsx`、`highlight/HighlightDialog.tsx`、`room/memberDirectory.ts`（`teamOfName`）、`packages/main/src/main.mts`（`registerTrash`）

## 先定标题和亮点

先定标题和亮点，再渲染（用户 2026-11-24 定的：以前 Gemini 写完直接渲染，标题不满意就要返工）：选好切片点「写标题」，Gemini 写字幕、三个标题、亮点和简介，定好剪辑点，不渲染（同时写 3 个，本地识别一个一个来）；写好停下来等人定，状态是 `naming`，左边单独一组「等你定标题」，侧边栏的数字、通知、下载队列的「去定标题」都有。每个写好的爆点下面多一块：选一个标题或者自己写（自己写过的记着，选回 Gemini 的还能再选上；选 Gemini 的就拿它当发布标题、另外两个当备选，自己写的只写在画面、封面、文件名上，`.txt` 里还是 Gemini 的），亮点改、删、加（最多三个；公演没有这一栏，封面上的大字就是标题，唱歌的是歌名），封面当场做出来看（16:9 和 4:3，点开看大图）、换一张图（Gemini 先挑一张；见下一行），字幕能改错字、清空一句就不显示，「播放这一段」直接放录播、剪掉的地方自动跳过去，「重新写」再问一次。点「开始渲染」每个只渲染一次，定好一部分就能先渲染一部分，录播等全部做完才删。封面从写的时候取的候选帧做（切片文件夹的 `.covers`，没有标题的那一刻的画面；jpg 要先转回标准颜色范围，不然白字发灰），预览、渲染完、改标题后都是同一份代码，看到的就是最后的。渲染完又想改标题、亮点、换一帧：点「改标题和亮点」→「重做标题和封面」，只把成片上标题那一条填回底色（量出来的）再写新的，别的画面重新编码一次（crf 18）、声音原样，不用录播、也不问 Gemini；只改亮点、换帧时成片不动。公演唱歌、失误的也问一次 Gemini 要几个标题选。没有先出无标题版：标题每一帧都有，加上去要整段再压一遍，等于压两次（用户同意）

- 代码：`highlight/highlightDraft.ts`（选、改）、`highlightCover.ts`（取帧、做封面）、`coverPreview.ts`（预览）、`DraftPanel.tsx`、`DraftPlayer.tsx`、`useDraftField.ts`
- 接入点：`highlight/highlightPipeline.ts`（`writeDrafts`、`renderDrafts`、`retitleClip`）、`pickTask.ts`（`startWrite`、`startRender`、`startRetitle`、`rewrite`）、`highlightShow.ts`（`draft`、`nextStatus`）、`highlightAss.ts`（`frameFilter`、`titleStrip`、`retitleFilter`）、`highlightStageAss.ts`、`HighlightsPage.tsx`、`HighlightPickItem.tsx`、`highlightTask.ts`、`downloadQueue/DownloadQueuePanel.tsx`

## 封面用哪张图

封面用哪张图（用户 2026-11-26 定的：以前按字幕的时间取 6 帧、不看画面，很多闭眼、发糊；电台一场只有一张封面，同一场的切片都一样）：直播写标题时从这一段里每秒取两帧，算每一帧清不清楚（拉普拉斯方差，太暗的不要），成片分成 12 段、每段挑最清楚的一帧，Gemini 再从这 12 帧里挑一张（看表情、眼睛）；拿沈馨一场 5 分钟的片段试过，算一遍 3 秒多，挑出来的都清楚。电台写标题前先整理「封面库」（切片保存位置下面的 `封面库/成员名/`）：这场电台的轮播图、她以前直播和电台的封面（按成员查录播列表，取两页）、最近几场电台的轮播图（她在房间里发的照片不要，用户 2026-11-26 定的），下载过的地址不再下载，文件一样的、看起来一样的只留一张（9×8 灰度的 dHash 差 6 位以内；成员常常好几场用同一张封面、每次压出来的文件不一样，曾昕妍的 51 张去完是 22 张，同一张的距离都是 0、不同照片最近差 15），库里删掉的也不会再放回来，名字是北京时间、哪来的、标题；这场电台本机的封面也放进去。每一场电台的封面都留在库里，人可以从里面挑、也可以自己往里放图。最近 30 张交给 Gemini 按适不适合做封面排序（一场只排一次），每个切片给排好的 12 张当候选，默认的按顺序轮着用（同一场不重复）；取不到照片、Gemini 没回答时就只有这场电台自己的封面。定标题时都能换：点小图换一张；「上传图片」（截图，png 转成 jpg、太大的缩小）；「封面库」（打开库的文件夹，选的照片不复制）；「播放这一段」时停在哪一帧点「用这一帧做封面」（直播、公演，存下录播里那一刻的原图）；也可以把图拖到封面那一块。别的图记在草稿的 `pictures` 里，排在录播取的帧后面；用到的时候才排好：直播、电台把第一个候选的左边换成这张图（右边那一刻的字幕和弹幕在封面上被磨砂玻璃盖住，看不清，用哪一刻的都一样），公演放进画面那一块；图不在了用第一个候选。只改封面的图时成片不动（渲染完换图点「重做标题和封面」只重做封面）

- 代码：`highlight/highlightSharp.ts`（挑清楚的帧）、`highlight/radioPhotos.ts`（封面库、排序、轮着用）、`highlight/coverPick.ts`（上传、选帧）、`highlight/highlightCover.ts`（`addPicture`、`capturePicture`、`ensureFrame`、`candidateThumb`）
- 接入点：`highlight/highlightPipeline.ts`（`writeClip`、`writeDrafts`）、`highlight/highlightTask.ts`（`memberPhotos`）、`highlight/highlightGemini.ts`（`photoRankRequest`）、`highlight/highlightAss.ts`（`pictureFrameFilter`）、`highlight/highlightDraft.ts`（`pickPicture`）、`highlight/DraftPanel.tsx`、`highlight/DraftPlayer.tsx`

## 切片的画面按队伍配色

切片的画面按队伍配色，封面和成片的底图用 Canvas 画（2026-11-26 升级）：公演、电台、直播三种样式各有定稿的封面（16:9 和 4:3）和成片底图。颜色只认一个队伍主色（SNH48 / GNZ48 / BEJ48 / CKG48 一共 11 支队伍；预备生和认不出的队伍用 SII 蓝），徽章的字色、荧光笔、电台的淡彩、丝绒底的深浅都从这一个颜色算出来。直播、电台的队伍按成员名字在成员名单里查（重名时不猜），公演用场次自己的队伍。封面和底图在程序窗口里用 Canvas 2D 画（不用另开进程）；成片渲染时底图是一张 1920×1080 的 PNG，循环着交给 ffmpeg，画面叠在上面，ASS 只负责会动的部分（字幕、重点词的荧光笔、弹幕）；渲染完再改标题时只画标题那一块的补丁贴上去。没有 Canvas 的环境（单元测试）自动退回原来的 ffmpeg + ASS 画法，所以两条路都留着。封面的样式有版本号（`COVER_STYLE_VERSION`），改了样式旧封面会重做

- 代码：`highlight/highlightTheme.ts`（队伍颜色）、`highlight/highlightColor.ts`（颜色换算）、`palette`（整套色板怎么算）和 `graphics`（Canvas 画封面、底图、标题补丁；自带的默认内容不画，走 ffmpeg + ASS）这两块内容，见 [basic/README.md](basic/README.md)
- 接入点：`highlight/highlightCover.ts`（`makeCovers`）、`highlightPipeline.ts`（`renderClip`、`retitleClip`）、`highlightAss.ts`（`renderFilter`、`retitlePatchFilter`）、`highlightStageAss.ts`（`stageRenderFilter`）、`coverPreview.ts`、`highlightTask.ts`、`pickTask.ts`、`bilibili/gongyanHighlight.ts`（给任务带上队伍和颜色）；底图这条路的 ffmpeg 合成单独有测试（`highlightBackdrop.spec.ts`）

## 切片合成优先用显卡

切片合成优先用显卡（用户 2026-11-27 要的：这台电脑 CPU 一般、显卡好，渲染的压力尽量交给显卡）：成片的画面用 NVIDIA 的 `h264_nvenc` 编码，录播的解码也交给显卡（`-hwaccel cuda`）；没有能用的显卡编码就用 CPU（`libx264`），和以前一样。程序先真的编几帧试一下显卡能不能用（每次运行试一次）；试的时候能用、真合成时却失败了，这一次立刻用 CPU 重做，切片不会失败，连着两次以后这次运行都用 CPU。进度里写着这次用的是哪个：「合成（显卡）」「合成（CPU）」。缩放、叠底图、压字幕、响度这些滤镜还在 CPU 上（字幕只能在 CPU 上画）。在这台机器上量的（60 秒的公演切片）：CPU 39.4 秒、占 CPU 225 秒、47 MB；显卡 12.6 秒、占 CPU 43 秒、77 MB，画质差不多（SSIM 0.99），文件大六成左右。以前一直是 CPU：2026-11-23 量过一次，只问了要不要换，没有做。环境变量 `HIGHLIGHT_ENCODER=cpu` / `gpu` 可以强制；单元测试里默认 CPU。别处的压缩（直播录制转码、公演录像接起来时的重编）没有动

Mac（2026-12-04 加的）：用 Apple 的 `h264_videotoolbox`，画质参数 `-q:v`，在 M4 上用三段 1080p 录像和 CPU 比 SSIM 定的：q 80 ≈ crf 20（渲染），q 85 ≈ crf 18（改标题）。要加 `-g 250`（2026-12-04 发现的：VideoToolbox 不加时 12 帧一个关键帧，20 秒的 1080p 同样画质 9.0 MB，加了 1.4 MB，只比 CPU 的 0.9 MB 大四成；加 B 帧反而更大）；照成片版式 50 秒：CPU 9.8 秒、占 CPU 48 秒；显卡 6.7 秒、占 CPU 6 秒。显卡解码（`-hwaccel videotoolbox`）量过没快，Mac 上不用。显卡能不能用和别的本机能力一起显示在状态面板（[capability/](../capability/README.md)）

- 代码：`highlight/highlightEncoder.ts`（`pickEncoder`、`runEncode`、`encodeArgs`、`decodeArgs`、`GPU_ENCODER`）
- 接入点：`highlight/highlightPipeline.ts`（`renderClip`、`retitleClip`）

## 录播自动切片

录播自动切片：在「录播下载」里点一场直播（电台也有，2026-11-23 起：找爆点的标准和排版都一样，只下录音，成片左边放电台封面（`saveRadioCover`：这场直播的封面图，取不到时用录播开头那一帧；都没有、录音也没有画面时放一块深色）；画面都一样，封面不再让模型挑）的「更多 → 自动切片」，选做几个（或者自动：只做爆点分 8.5 分以上的，门槛在设置页「录播切片」里改；提示里要求模型严格打分，并且按用户定的口味：冲突、锐评、反串整活、自嘲、强烈的反差比普通的日常趣事高 0.5～1 分，没有冲突、观点或反差的日常分享一般不超过 8 分）。程序把整场录播下载到工作文件夹（和普通录播下载一样同时下 8 个分片、停住的走代理补、失败自动重试，下完在本机合成一个 mp4；停止后再来时下好的分片不用重下），每半小时一段把音频和弹幕（只有时间和内容，不带昵称，礼物消息不发）交给 Gemini 找爆点和时间，提示里解释了粉丝的反应词（爆、典、串、急…），带上专有词汇（存在本机的文本文件里：有 `local/` 时是 `local/专有词汇.txt`，否则在 AppData 的 `48tools-custom` 里；第一次用时写入默认内容，设置页「录播切片 → 专有词汇」的按钮打开它所在的文件夹；同步到的内容包配置里带着专有词汇时用包里的那一份，不读这个文件。「词：说明」告诉 Gemini 怎么写，「错 → 对」在它写完后直接替换），并附上程序数好的「弹幕突然变多、反应扎堆」的时刻；找爆点时顺便做合规检查（用户 2026-11-29 要的）：谈政治、或者直白地攻击别的队伍这样一大群人的片段（例如「除了 N 队以外的公演都是狗屎」）照样进候选名单、照样打分和推荐，只是模型把它标出来（`dispute`），名单里显示红色的「争议内容」，切片说明里也标【争议内容】；只标这几个字，不写具体是什么（用户 2026-11-30 定的）；阴阳怪气、玩梗和只针对某一个人的吐槽不标（`highlight/highlightDispute.ts`）；再把每个片段交给 Gemini 出逐句字幕、标出哪些句子留下、重点词、三个标题（以原话为主：原话、称呼加原话、一句很短的大白话，最长 16 个字；默认用第一个，人可以换；画面上太长时自动缩小）、片段里另外的爆点的短标题（发布用的标题里接在主标题后面：「主标题

- 代码：第二个爆点
- 接入点：日期 直播切片」）、2～3 句简介、封面看点，以及除了主播还有谁是主角（连麦的人、被认真讨论的成员，只是提到名字的不算）；模型标的每句话的时间不稳定（偶尔整段早一两秒，字幕就比声音早一句），所以用这段声音里的停顿和音节位置把每句话对回去；在设置页「录播切片」里装了「本地打轴模型」（可选的插件：sherpa-onnx 的命令行识别程序加 SenseVoice 小模型，从 GitHub 下载约 184MB、核对 SHA-256，装在 `%LOCALAPPDATA%\48tools-plugins\aligner`，Mac 上在 `~/Library/Application Support/48tools-plugins/aligner`（2026-12-04 起有 Apple 芯片的 Mac 版），可以卸载）时，再用本机识别出来的每个字的时间给字幕定时间（文字还是用 Gemini 的；人名、英文、数字被本地模型听错的句子，按前后对上的句子中间夹着的那串字定时间），更准、每次结果一样；然后用 ffmpeg 剪掉无关的话，尽量留下完整的一段（用户 2026-11-29 定的：留下的两句之间隔 15 秒以内就连在一起，中间的沉默、笑声和模型说不要的话都留着、字幕照样显示，隔得远才剪一刀；以前是空 2 秒以上或者夹一句不要的话就剪，中间短暂的跳跃很影响观感。隔多久才剪记在草稿里（`gap`），以前写的草稿没有记、还按 2 秒算，这样做好的切片和草稿对得上；连起来以后超过 5 分钟、照以前那样剪又不超的那一个还照以前那样剪。`highlightCut.ts` 的 `joinNearby`、`JOIN_GAP`）（成片要在 45 秒到 5 分钟之间：切片是发 B 站的，要把一件事讲完整，两步的提示里都这样要求；爆点很短时交给模型的音频至少 90 秒，好把铺垫和后续留下；剪完不在这个范围就告诉模型实际多长、重做一次，还不行就换下一个爆点），合成 1920×1080 的横屏视频（左边直播画面，右上她说的话、重点词加粗变黄，右下弹幕往上滚），并挑一帧做封面（右边盖磨砂玻璃，写标题和看点；16:9 和 4:3 各一张）。每场录播一个文件夹，里面是成片（mp4）、两张封面（jpg）、说明（txt：发布用的标题「【沈馨】短标题 | 20261115 直播切片」，有其他主角时是「【沈馨&徐佳琳】…」、简介、看点、在录播里的位置）和一份汇总；工作文件夹做完自动删除，失败或停止时留着，重试时下载好的录播和问过 Gemini 的结果不用重来。进度在下载队列和录播列表的「下载进度」列里（下载时有速度和剩余时间）。可以连着加几场：同一时间只切一场，前一场开始切的时候后一场就开始下载，最多提前下载好一场；排队中的任务点「停止」立刻取消。Gemini 默认走按量付费的接口（key 和接口地址用「语音转文字」里 Google Gemini 的那一份）；设置页「录播切片 → Gemini 走哪里」可以改成本机的 agy（Antigravity 的命令行，用它登录的订阅额度）：音频写到临时文件夹里让它自己读，它说的时间不准（半小时的音频能差几分钟），所以找爆点时让它给出开头、结尾和关键的原话，再到本地打轴模型的识别结果里按原话定位，必须先装本地打轴模型（这时改成 20 分钟一段、重叠 5 分钟，实测比整段半小时找得多、说的时间也准一些；按原话找不到、扔掉的片段和原因也存在工作文件夹里，重试时照样写进汇总）；agy 出错时隔 20 秒、1 分钟、3 分钟再试（连续用二十来分钟后、或者同时开着别的 agy 对话时，偶尔会报「backend returned an empty conversation id」，马上重试还是一样）；以内容为由被拒（agy 说提示里有敏感词、接口的 blockReason / SAFETY，多半是弹幕里的词）时不重试：去掉弹幕再问一次，还不行就跳过这个片段（找爆点时跳过这一段），写进汇总，整场不停；模型在设置页「录播切片」里改（默认 `gemini-4-hydrogen`）。字体：电脑上装了思源黑体就用它，否则用微软雅黑（Mac 上用苹方）。需要带 libx264 和 libass 的 ffmpeg（Mac 上是 Homebrew 的 ffmpeg-full）；开始之前先看本机能力（`capability/`），缺了不开始，说清楚缺什么 | `highlight/highlightPipeline.ts`（流程）、`highlight/highlightDownload.ts`（下载录播）、`highlight/highlightQueue.ts`（排队）、`highlight/highlightGemini.ts`（怎么问 Gemini）、`highlight/highlightAlign.ts`（字幕对准声音）、`highlight/highlightTokens.ts`（本地打轴）、`highlight/highlightAgy.ts`（走本机的 agy）、`highlight/highlightQuotes.ts`（按原话定位）、`highlight/highlightGlossary.ts`、`highlight/glossaryFile.ts`（专有词汇）、`highlight/alignerRun.ts` 和 `highlight/alignerPlugin.ts`（本地打轴插件的调用、安装卸载）、`highlight/AlignerOption.tsx`、`highlight/highlightCut.ts`（剪辑点）、`highlight/highlightAss.ts`（画面排版）、`highlight/highlightFfmpeg.ts`、`highlight/highlightTime.ts`、`highlight/highlightTask.ts`（设置和下载队列）、`highlight/HighlightDialog.tsx`、`highlight/HighlightOption.tsx`、`highlight/HighlightRowProgress.tsx`（列表里的进度） | `Pocket48Record.tsx`（「更多」菜单里的「自动切片」、「下载进度」列）、`shell/AppShell.tsx`（对话框）、`settings/SettingsPage.tsx`、`settings/settingsStore.ts`（`highlight*` 设置项）

## 标题：想不出好标题时截一句成员的原话（用户 2026-11-24 …

标题：想不出好标题时截一句成员的原话（用户 2026-11-24 要的，直播和电台；只能掐头去尾，不换词、不调顺序、不补字），找爆点时模型连标题都没给的也从原话里截，公演不截。写字幕时起的三个标题，顺序照模型给的，第一个先写在画面和封面上（2026-11-24 到 11-28 截原话的只当备选，第一个是原话时程序会把后面自己想的换到前面；用户 2026-11-28 看了实际定的标题——做成的 61 条里自己写的 23 条、用原话的 21 条、用模型最满意的那个 13 条——改成以原话为主，程序不再挪顺序）。在切片页面改过标题的，画面、封面、文件名就用改的标题（封面上的看点还是 Gemini 的；公演的封面只写它，唱歌的也是；超过 20 个字分三行），`.txt` 里发布用的标题和备选还是 Gemini 想，提示里说了封面标题已经定好、不要照抄；公演里唱歌、失误的片段不写字幕，只另外问一次标题，问不到就用找爆点时的

- 代码：`highlight/highlightGemini.ts`（`QUOTE_RULE`、`quoteTitle`、`titleRules`、`ownTitleNote`、`stageTitlesRequest`）、`highlight/highlightShow.ts`（`highlightOf` 的 `coverTitle`）
- 接入点：`highlight/highlightPipeline.ts`（`stageClipScript`、`clipInfoText`）、`highlight/highlightDraft.ts`（`draftPostTitles`、`draftCoverLines`）、`highlight/highlightStage.ts`（`stageCoverLines`）、`highlight/highlightAss.ts`（`splitTitle`）、`highlight/HighlightPickItem.tsx`

## 直播切片封面的看点按需要 1～3 个

直播切片封面的看点按需要 1～3 个（不用凑三个，也不把标题换个说法再写一遍，2026-11-23 用户定的）；封面标题超过 7 个字分两行时，中间附近没有标点就在词和词之间断（系统自带的中文分词，和公演标题一样；以前在正中间硬断出现过「真到自己这 / 儿也没招」）；排版估字宽时英文按字母分开估（大写、M/W 更宽，以前一律按 0.56 个汉字，「听MC正好【暖和睡】」这种后面的字压到前面）

- 代码：`highlight/highlightAss.ts`（`splitTitle`、`wordBoundaries`、`charWidth`）
- 接入点：`highlight/highlightGemini.ts`（points 的要求）、`highlight/highlightStage.ts`（`stageCoverLines`、`plainTitle`：封面上的标题太长时分行，【】标出来的词不拆开）

## 爆点清单的备份

爆点清单的备份（用户 2026-11-28 要的）：清单（`爆点.json`）本来只在这一场的切片文件夹里，文件夹删了、挪了，找到过哪些爆点、挑了哪些、定了什么标题就都没了（2026-11-26 SII《48Hz》那一场就是这样没的）。挑过的清单（写过字幕或者做成过切片）每次保存时在本机再存一份一模一样的：有 `local/` 时在 `local/show-backup/`，否则在 AppData 的 `48tools-custom/show-backup/`；一场一个文件（`日期_种类_liveId.json`），再存就是覆盖。只存不读：要用时手动拷回那一场的切片文件夹、改名叫 `爆点.json`。存不上只在控制台记一笔，不影响切片；单元测试和测试窗口里不存

- 代码：`highlight/showBackup.ts`
- 接入点：`highlight/highlightShow.ts`（`writeShowInfo`）

## 录播的声音有断档时补成静音

录播的声音有断档时补成静音（用户 2026-11-30 发现的：沈馨一场 20 分钟的直播整场合成出来，越往后声音越提前）：主播那边网络卡的时候录播里的声音会少一截，时间戳是跳过去的，播放器照时间戳放所以听不出来；ffmpeg 取声音时却把断档挤掉、首尾接起来，每过一个断档后面的声音就提前一点（那一场 39 处断档、一共缺 8.75 秒；同一天另一场挂机的直播缺了 72 秒）。现在取声音的地方都先按时间戳把缺的补成静音（`aresample=async=1:min_hard_comp=0.04:first_pts=0`）：合成成片、写字幕和找爆点时截的音频、公演按伴奏定歌的起止。没有断档的录播加上它没有变化。草稿里记一笔（`filled`）：字幕的时间和剪辑点是照补过的声音定的，合成时声音才这样补；以前写的草稿没有这一项，还照以前那样合成，这样草稿和成片对得上（要用上就点「重新写」）。以前找好的爆点清单里的起止时间不会变

- 代码：`highlight/highlightAssCore.ts`（`AUDIO_GAP_FILTER`、`segmentFilters` 的 `fillGaps`）
- 接入点：`highlight/highlightPipeline.ts`（`scriptAndCut`、`findHighlights`、`writeClip`、`renderClip`）、`highlight/highlightStageCore.ts`（`stageRenderFilter`）、`highlight/highlightStageTiming.ts`（`lowBandLevels`）、`highlight/highlightDraft.ts`（`newDraft`）、`highlight/highlightTypes.ts`（`ClipDraft.filled`）

## ffmpeg 出错时说清楚为什么

ffmpeg 出错时说清楚为什么（2026-12-04）：以前只报 ffmpeg 打印的最后一行，ffmpeg 9 的最后一行常常是「Conversion failed!」「Error opening output files: …」这种套话，真正的原因在前面几行。现在跳过这些套话（还有进度、输入输出的信息），报最后 2～3 行有用的（`[out#0/mp4 @ 0x…]` 里的内存地址去掉，重复的只留一行，有长度上限），常见的系统原因前面加上中文说明：磁盘满了；没有权限写这个文件夹（Mac 上说到「系统设置 → 隐私与安全性 → 文件和文件夹」里允许 48tools，Windows 上提一句文件可能正被别的程序打开着）；文件或文件夹不存在（移动硬盘没插？）。哪些行算套话是照 ffmpeg 9.1 实际的输出定的。完整的最后 40 行和这次的参数用 `console.error` 记在控制台里，以后查得到（试显卡能不能用时失败也会记一笔，是正常的）。报错还是以「ffmpeg 出错：」开头

- 代码：`highlight/highlightFfmpeg.ts`（`ffmpegErrorDetail`）
- 接入点：`highlight/highlightFfmpeg.ts`（`runFfmpeg`；用它的地方都跟着变：切片、公演录像接起来、速报、本地打轴前转 wav）

## 连起来太长时换小一点的间隔

留下的两句隔 15 秒以内不剪（2026-11-29 定的）。这样连起来以后如果超过最长的长度（5 分钟），以前是直接退回 2 秒那种剪法（隔 2 秒以上就剪、不要的句子一律剪掉），剪得很碎。
用户 2026-12-05 定的：中间加一档 5 秒。先按 15 秒连；太长就按 5 秒连（隔 5 秒以内的连上，中间不要的句子也留下）；还太长才退到 2 秒。三档都太长时用 15 秒的那个，照旧按「太长」处理。
用的是哪一档记在草稿的 `gap` 里，渲染、改标题时按同一档算成片；以前写好的草稿不受影响。直播、电台和公演的 MC 都是这条规则；公演的唱歌、失误是整段保留，不走这里。

- 代码：`highlight/highlightCut.ts`（`cutToFit`、`MID_GAP`）、`highlight/highlightPipeline.ts`（写字幕那一步）；测试 `highlight/highlightCut.spec.ts`
