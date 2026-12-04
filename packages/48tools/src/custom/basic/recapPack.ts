import type {
  RecapPack, LiveFindInput, LiveScriptInput, StagePickInput, RankInput, RecapCardInput, RecapCoverInput, RecapRoomFrameInput, RecapBlock
} from '../recap/recapTypes';
import { makeCanvas, toBuffer, loadImage, fontsReady, wrapText, emojiText, FONT, W, H } from '../recap/recapCanvas';

/**
 * 公演日速报默认的提示词和画面：没有同步到内容包时用这一份。画面是黑底白字，什么装饰都没有；
 * 想换成自己的设计和口味，照 ../recap/recapTypes 的 RecapPack 做成内容包里的 recap 模块。
 */
function liveFind(input: LiveFindInput): string {
  return `下面是 ${ input.member }（${ input.team }）在 ${ input.date } ${ input.show } 公演之后的一场口袋直播的文字稿，开播时间 ${ input.startBj }，标题「${ input.title }」。
今天上场的成员：${ input.onStage.join('、') }。直播里可能有连麦的其他成员。
每行是 20 秒，「[分:秒]」是开始时间；文字是本机语音识别的，可能有错字。〔〕里是这 20 秒的弹幕条数和反应。
找出适合剪进视频的片段（一段连续的对话，30 秒到 3 分钟），最多 6 条，打分 1–10，低于 6 不要。
每条给 start / end（「分:秒」）、score、kind、people（说话的成员）、summary（一句话）、why。
只回 JSON：{"items":[{"start":"12:20","end":"13:40","score":7,"kind":"其他","people":["${ input.member }"],"summary":"…","why":"…"}]}

文字稿：
${ input.script }`;
}

function liveScript(input: LiveScriptInput): string {
  return `附件是 ${ input.member }（${ input.team }）${ input.date } 口袋直播里的一段，${ input.seconds.toFixed(0) } 秒。可能有连麦的其他成员（今天上场的有：${ input.onStage.join('、') }）。
这一段的内容：${ input.summary }
本机识别的参考稿（可能有错字）：${ input.hint }

1. 逐字听写所有说话，一句一行，按顺序；听到什么写什么，听不清写「（听不清）」；加标点。每句给 start/end（秒，相对这段开头）和 who（说话人）。
2. 挑出适合放进视频的一段：30–50 秒，可以拆成几小段跳过中间的空档。给 segments：[[开始秒, 结束秒], …]，按时间顺序。
只回 JSON：{"lines":[{"start":0.0,"end":2.1,"who":"${ input.member }","text":"…"}],"segments":[[3.0,40.0]]}`;
}

function stagePick(input: StagePickInput): string {
  return `下面是 ${ input.team } ${ input.show } 公演切片「${ input.title }」的字幕，每行「[开始-结束] 字幕」，时间是秒。
从里面挑出最精彩的一段，大约 ${ input.seconds } 秒，可以拆成几小段跳过中间的空档。给 segments：[[开始秒, 结束秒], …]，按时间顺序。
只回 JSON：{"segments":[[12.0,40.0]]}

字幕：
${ input.lines }`;
}

function rank(input: RankInput): string {
  return `给 ${ input.team } ${ input.show }（${ input.date }）的「公演日速报」挑素材。三块：公演集锦（stage）、上场成员演完后的直播（live）、当天口袋房间（room 是好玩的，news 是风波）。
给每一条打分 1–10，写一句理由；同一件事的只留一条，其余写 dupOf。
给出推荐的一版（plan）：公演集锦 2–4 段、直播 3–6 段、房间 3–6 条、风波 0–2 条，按顺序。每条写 id 和一个短标题（title，16 字以内，不要以成员名字开头）。
再给封面写 1–2 个看点短句（coverPoints，每句 12 字以内）。
只回 JSON：{"scores":[{"id":"L0-1","score":8,"why":"…","dupOf":null}],"plan":[{"id":"S1","title":"…","note":"…"}],"coverPoints":["…"]}

候选：
${ input.candidates }`;
}

function background(ctx: CanvasRenderingContext2D, w: number = W): void {
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, w, H);
}

async function card(input: RecapCardInput): Promise<Buffer> {
  await fontsReady();

  const { canvas, ctx }: ReturnType<typeof makeCanvas> = makeCanvas();

  background(ctx);
  ctx.fillStyle = '#fff';
  ctx.textBaseline = 'top';
  ctx.font = `600 40px ${ FONT }`;
  ctx.fillText(`${ input.block }  ${ input.index } / ${ input.total }`, 160, 280);
  ctx.font = `600 48px ${ FONT }`;
  ctx.fillText(input.kind === 'stage' ? `${ input.team } ${ input.show }` : `${ input.member }  ${ input.team }`, 160, 360);
  ctx.font = `700 84px ${ FONT }`;
  wrapText(ctx, input.title, W - 320, 2).forEach((line: string, i: number): void => ctx.fillText(line, 160, 450 + (i * 104)));

  return toBuffer(canvas);
}

async function cover(input: RecapCoverInput): Promise<Buffer> {
  await fontsReady();

  const { canvas, ctx }: ReturnType<typeof makeCanvas> = makeCanvas(input.width, H);

  background(ctx, input.width);

  if (input.frameFile) {
    const frame: ImageBitmap = await loadImage(input.frameFile);
    const scale: number = Math.max(input.width / frame.width, H / frame.height);

    ctx.globalAlpha = 0.6;
    ctx.drawImage(frame, (input.width - (frame.width * scale)) / 2, (H - (frame.height * scale)) / 2, frame.width * scale, frame.height * scale);
    ctx.globalAlpha = 1;
  }

  ctx.fillStyle = '#fff';
  ctx.textBaseline = 'top';
  ctx.font = `600 48px ${ FONT }`;
  ctx.fillText(`${ input.team } ${ input.show } ${ input.date }`, 90, 520);
  ctx.font = `700 150px ${ FONT }`;
  ctx.fillText('公演日速报', 90, 600);
  ctx.font = `600 56px ${ FONT }`;
  input.points.slice(0, 2).forEach((point: string, i: number): void => ctx.fillText(point, 90, 800 + (i * 76)));

  return toBuffer(canvas);
}

async function roomFrame(input: RecapRoomFrameInput): Promise<Buffer> {
  await fontsReady();

  const { canvas, ctx }: ReturnType<typeof makeCanvas> = makeCanvas();

  ctx.fillStyle = '#111';
  ctx.fillRect(0, 0, 608, H);
  ctx.fillStyle = '#fff';
  ctx.textBaseline = 'top';
  ctx.font = `600 32px ${ FONT }`;
  ctx.fillText(`${ input.member }  ${ input.team }`, 34, 34);

  // 从下往上排，最新的在最下面
  let y: number = H - 60;

  for (const message of [...input.messages].reverse()) {
    ctx.font = `400 30px ${ FONT }`;

    const text: string = message.voice ? `（语音 ${ message.voice }″）${ message.text }` : message.text;
    const lines: Array<string> = [
      ...(message.reply ? wrapText(ctx, `粉丝：${ emojiText(message.reply) }`, 540, 2) : []),
      ...wrapText(ctx, emojiText(text), 540, 6)
    ];
    const h: number = (lines.length * 42) + 40;

    y -= h;

    if (y < 110) break;

    ctx.fillStyle = '#888';
    ctx.font = `400 22px ${ FONT }`;
    ctx.fillText(`${ message.member ?? input.member }  ${ message.time }`, 34, y);
    ctx.fillStyle = '#fff';
    ctx.font = `400 30px ${ FONT }`;
    lines.forEach((line: string, i: number): void => ctx.fillText(line, 34, y + 32 + (i * 42)));
    y -= 18;
  }

  return toBuffer(canvas);
}

function tag(kind: RecapBlock, date: string): Promise<Buffer | null> {
  return Promise.resolve(null);
}

async function end(input: { team: string; teamColor: string; date: string }): Promise<Buffer> {
  await fontsReady();

  const { canvas, ctx }: ReturnType<typeof makeCanvas> = makeCanvas();

  background(ctx);
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `700 72px ${ FONT }`;
  ctx.fillText(`${ input.team } 公演日速报 ${ input.date }`, W / 2, H / 2);

  return toBuffer(canvas);
}

export const recap: RecapPack = {
  prompts: { liveFind, liveScript, stagePick, rank },
  graphics: { card, cover, roomFrame, tag, end }
};
