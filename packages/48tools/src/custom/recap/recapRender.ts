import { promises as fsP } from 'node:fs';
import * as path from 'node:path';
// @ts-expect-error
import got from 'got';
import { getFFmpeg } from '../../utils/utils';
import { pack } from '../sync/packRegistry';
import { geminiJson, type GeminiConfig } from '../highlight/highlightGemini';
import { highlightGeminiConfig } from '../highlight/highlightTask';
import { recognizeAudio } from '../highlight/alignerRun';
import { mediaDuration, pickFonts, runFfmpeg } from '../highlight/highlightFfmpeg';
import { runEncode, type CodecArgs } from '../highlight/highlightEncoder';
import type { FontSet, PlacedDanmu } from '../highlight/highlightAssCore';
import type { CaptionLine, DanmuLine, Segment } from '../highlight/highlightTypes';
import type { TimedToken } from '../highlight/highlightTokens';
import { teamColorOf } from '../highlight/highlightTheme';
import { alignLines, cleanSegments, GIFT, type ScriptLine, type AlignedLine } from './recapAlign';
import { downloadLiveWindow, liveDanmu } from './recapLive';
import {
  recapDir, recapWorkDir, readRecapSync, writeRecap, pickedInOrder, outputNames, recapText, shortDate
} from './recapFiles';
import { BLOCK_NAME, type RecapInfo, type RecapCandidate, type RecapLiveInfo, type RecapMessage, type ClipLine, type RecapRoomFrameInput, type RecapGraphics } from './recapTypes';

/**
 * 渲染一期速报（挑好、定好标题以后，只做一次）：每段前面一张 1.1 秒的标题卡（一声很轻的「嗖」），
 *   - 公演集锦：Gemini 从切片字幕里挑 20–40 秒（可以拆成几小段），从切片成片里剪，右上角日期换成速报的标签
 *   - 直播：只下这一段前后的分片，Gemini 听原声逐字听写、挑 30–45 秒，本机识别对时间，套切片的直播模板（底图 + 字幕 + 弹幕，弹幕不带昵称）
 *   - 房间、风波：模板底图 + 左边手机里一条条冒出来的消息 + 右边字幕，语音放原声
 * 开头是封面 2 秒，最后是片尾 1.8 秒。全部接起来，出四样：视频、封面 16x9、封面 4x3、说明.txt。
 */
const CARD: number = 1.1;
const OPENING: number = 2.0;
const ENDING: number = 1.8;
const STAGE_SECONDS: number = 30;
const DANMU_LEAD: number = 3;
const WIDE_PAD: number = 10;
const ROOM_MAX: number = 28;
const LOUD: string = 'loudnorm=I=-16:TP=-1.5:LRA=11';
const AUDIO_OUT: Array<string> = ['-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2', '-r', '30'];
const WHOOSH: string = 'anoisesrc=d=0.5:c=pink:a=0.6:r=48000,highpass=f=500,lowpass=f=5000,afade=t=in:d=0.18,afade=t=out:st=0.2:d=0.3,volume=0.22,aformat=channel_layouts=stereo,apad';

type Report = (percent: number, detail: string) => void;

interface Part {
  file: string;        // 相对 render 文件夹
  item?: RecapCandidate;
  label?: string;
  card?: boolean;
}

interface Ctx {
  showDir: string;
  info: RecapInfo;
  work: string;        // 速报/.work
  dir: string;         // 速报/.work/render（ffmpeg 的 cwd）
  fonts: FontSet;
  config: GeminiConfig;
  signal: AbortSignal;
  date: string;        // 12.02
}

async function readJson<T>(file: string): Promise<T | undefined> {
  try {
    return JSON.parse(await fsP.readFile(file, 'utf8'));
  } catch {
    return undefined;
  }
}

function mkSegments(pairs: Array<[number, number]>): Array<Segment> {
  let out: number = 0;

  return pairs.map(([a, b]: [number, number]): Segment => {
    const seg: Segment = { from: a, to: b, start: a, end: b, out };

    out += b - a;

    return seg;
  });
}

function totalOf(segments: Array<Segment>): number {
  const last: Segment = segments[segments.length - 1];

  return last.out + (last.end - last.start);
}

function toOut(segments: Array<Segment>, t: number): number | null {
  for (const s of segments) if (t >= s.start && t <= s.end) return s.out + (t - s.start);

  return null;
}

const fade: (d: number) => string = (d: number): string => `afade=t=in:d=0.06,afade=t=out:st=${ Math.max(0, d - 0.12).toFixed(3) }:d=0.12`;

async function encode(ctx: Ctx, args: (codec: CodecArgs) => Array<string>): Promise<void> {
  await runEncode(getFFmpeg(), args, 'render', { cwd: ctx.dir, signal: ctx.signal });
}

async function writePng(ctx: Ctx, name: string, buffer: Buffer | null): Promise<string | undefined> {
  if (!buffer) return undefined;

  await fsP.writeFile(path.join(ctx.dir, name), buffer);

  return name;
}

/* 一张图停 seconds 秒（标题卡配「嗖」，其余静音） */
async function stillPart(ctx: Ctx, png: string, seconds: number, out: string, whoosh: boolean): Promise<void> {
  await encode(ctx, ({ encode: enc }: CodecArgs): Array<string> => [
    '-y', '-v', 'error', '-loop', '1', '-framerate', '30', '-t', String(seconds), '-i', png,
    '-f', 'lavfi', '-t', String(seconds), '-i', whoosh ? WHOOSH : 'anullsrc=r=48000:cl=stereo',
    '-filter_complex', '[0:v]scale=1920:1080,setsar=1,format=yuv420p[o]', '-map', '[o]', '-map', '1:a', '-t', String(seconds), ...enc, ...AUDIO_OUT, out
  ]);
}

/* 模板的字幕和弹幕（内容包 liveStyle.buildVideoAss），弹幕不带昵称 */
async function writeAss(ctx: Ctx, name: string, input: {
  lines: Array<CaptionLine>; segments: Array<Segment>; total: number; danmu: Array<PlacedDanmu>; team: string;
}): Promise<string> {
  let ass: string = pack().liveStyle.buildVideoAss({
    title: '', tag: '', lines: input.lines, segments: input.segments, total: input.total, danmu: input.danmu, fonts: ctx.fonts,
    team: input.team, teamColor: teamColorOf(input.team) ?? ctx.info.teamColor, backdrop: true
  });

  ass = ass.replace(/\{\\b1\\c&H[0-9A-F]+&\}：/g, '');
  await fsP.writeFile(path.join(ctx.dir, name), ass);

  return name;
}

const assFilter: (ctx: Ctx, file: string) => string = (ctx: Ctx, file: string): string => `ass=${ file }${ ctx.fonts.dir ? `:fontsdir=${ ctx.fonts.dir }` : '' }`;

/* ---------- 公演集锦 ---------- */

const SEGMENTS_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: { segments: { type: 'array', items: { type: 'array', items: { type: 'number' } } } },
  required: ['segments']
};

async function stageSegments(ctx: Ctx, item: RecapCandidate, clipFile: string): Promise<Array<[number, number]>> {
  const cache: string = path.join(ctx.work, `stage-${ item.id }.json`);
  const cached: Array<[number, number]> | undefined = await readJson(cache);

  if (cached) return cached;

  const duration: number = await mediaDuration(getFFmpeg(), clipFile, ctx.signal);
  const lines: Array<ClipLine> = item.clip?.lines ?? [];
  let segs: Array<[number, number]> = [];

  if (lines.length) {
    const res: { segments?: Array<[number, number]> } = await geminiJson(ctx.config, {
      parts: [{
        text: pack().recap.prompts.stagePick({
          team: ctx.info.team,
          show: ctx.info.show,
          title: item.clip!.title,
          seconds: STAGE_SECONDS,
          lines: lines.map((l: ClipLine): string => `[${ l.start.toFixed(1) }-${ l.end.toFixed(1) }] ${ l.text }`).join('\n')
        })
      }],
      schema: SEGMENTS_SCHEMA
    }, ctx.signal);

    segs = cleanSegments(res.segments ?? [], 0, duration);
  }

  if (segs.length === 0) segs = [[0, Math.min(duration, STAGE_SECONDS)]];

  await fsP.writeFile(cache, JSON.stringify(segs));

  return segs;
}

async function stagePart(ctx: Ctx, item: RecapCandidate, out: string, tag: string | undefined): Promise<void> {
  const clipFile: string = path.join(ctx.showDir, '切片', item.clip!.file);
  const segs: Array<[number, number]> = await stageSegments(ctx, item, clipFile);
  const fc: Array<string> = [];

  segs.forEach(([a, b]: [number, number], k: number): void => {
    fc.push(`[0:v]trim=${ a }:${ b },setpts=PTS-STARTPTS,fps=30[v${ k }]`);
    fc.push(`[0:a]atrim=${ a }:${ b },asetpts=PTS-STARTPTS,${ fade(b - a) }[a${ k }]`);
  });
  fc.push(`${ segs.map((_s: [number, number], k: number): string => `[v${ k }][a${ k }]`).join('') }concat=n=${ segs.length }:v=1:a=1[vv][aa]`);
  fc.push(tag ? '[vv][1:v]overlay=0:0,setsar=1,format=yuv420p[o]' : '[vv]setsar=1,format=yuv420p[o]');
  fc.push(`[aa]${ LOUD },aresample=48000[a]`);
  await encode(ctx, ({ encode: enc }: CodecArgs): Array<string> => [
    '-y', '-v', 'error', '-i', clipFile, ...(tag ? ['-i', tag] : []), '-filter_complex', fc.join(';'), '-map', '[o]', '-map', '[a]', ...enc, ...AUDIO_OUT, out
  ]);
}

/* ---------- 直播 ---------- */

const SCRIPT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    lines: {
      type: 'array',
      items: {
        type: 'object',
        properties: { start: { type: 'number' }, end: { type: 'number' }, who: { type: 'string' }, text: { type: 'string' } },
        required: ['start', 'end', 'text']
      }
    },
    segments: { type: 'array', items: { type: 'array', items: { type: 'number' } } }
  },
  required: ['lines', 'segments']
};

interface LiveScript {
  file: string;              // 下下来的那一段（绝对路径）
  offset: number;            // 它在直播里从第几秒开始
  lines: Array<AlignedLine>; // 文件里的时间
  segments: Array<[number, number]>;
}

async function liveScript(ctx: Ctx, item: RecapCandidate): Promise<LiveScript> {
  const cache: string = path.join(ctx.work, `live-${ item.id }.json`);
  const cached: LiveScript | undefined = await readJson(cache);

  if (cached) return cached;

  const ref: NonNullable<RecapCandidate['live']> = item.live!;
  const live: RecapLiveInfo | undefined = ctx.info.lives.find((l: RecapLiveInfo): boolean => l.liveId === ref.liveId);

  if (!live) throw new Error(`找不到这场直播：${ ref.name } ${ ref.title }`);

  const wide: { file: string; offset: number } = await downloadLiveWindow(live, Math.max(0, ref.from - WIDE_PAD), ref.to + WIDE_PAD, ctx.work, ctx.signal);
  const duration: number = await mediaDuration(getFFmpeg(), wide.file, ctx.signal);
  const mp3: string = path.join(ctx.work, `live-${ item.id }.mp3`);

  await runFfmpeg(getFFmpeg(), ['-y', '-v', 'error', '-i', wide.file, '-vn', '-ac', '1', '-ar', '24000', '-b:a', '64k', mp3], { signal: ctx.signal });

  const tokens: Array<TimedToken> = (await recognizeAudio(getFFmpeg(), wide.file, ctx.signal)) ?? [];
  const res: { lines?: Array<ScriptLine>; segments?: Array<[number, number]> } = await geminiJson(ctx.config, {
    parts: [
      {
        text: pack().recap.prompts.liveScript({
          member: item.member,
          team: item.team,
          date: ctx.info.date,
          seconds: duration,
          onStage: ctx.info.onStage,
          summary: item.summary,
          note: item.note ?? '',
          hint: tokens.map((t: TimedToken): string => t.text).join('')
        })
      },
      { inlineData: { mimeType: 'audio/mp3', data: (await fsP.readFile(mp3)).toString('base64') } }
    ],
    schema: SCRIPT_SCHEMA
  }, ctx.signal);
  const raw: Array<ScriptLine> = (res.lines ?? []).filter((l: ScriptLine): boolean => typeof l.text === 'string' && l.text.trim() !== '');
  const lines: Array<AlignedLine> = tokens.length ? alignLines(raw, tokens) : raw.map((l: ScriptLine): AlignedLine => ({ ...l, ok: false }));
  let segments: Array<[number, number]> = cleanSegments(res.segments ?? [], 0, duration);

  if (segments.length === 0) segments = [[Math.min(WIDE_PAD, duration), Math.min(duration, ref.to - wide.offset)]];

  const out: LiveScript = { file: wide.file, offset: wide.offset, lines, segments };

  await fsP.writeFile(cache, JSON.stringify(out));
  await fsP.rm(mp3, { force: true });

  return out;
}

/* 弹幕：直播的弹幕提前 3 秒，去掉礼物，不带昵称；第一段开始前 90 秒内的最后 5 条先摆上 */
function placeLiveDanmu(danmu: Array<DanmuLine>, offset: number, segments: Array<Segment>): Array<PlacedDanmu> {
  const list: Array<{ t: number; text: string }> = danmu
    .filter((d: DanmuLine): boolean => !GIFT.test(d.message))
    .map((d: DanmuLine): { t: number; text: string } => ({ t: d.time - offset, text: d.message }));
  const first: number = segments[0].start + DANMU_LEAD;
  const items: Array<PlacedDanmu> = list
    .filter((d: { t: number }): boolean => d.t < first && d.t > first - 90)
    .slice(-5)
    .map((d: { t: number; text: string }): PlacedDanmu => ({ time: d.t, nickname: '', message: d.text, at: 0 }));

  for (const d of list) {
    const at: number | null = toOut(segments, d.t - DANMU_LEAD);

    if (at !== null) items.push({ time: d.t, nickname: '', message: d.text, at });
  }

  return items.sort((a: PlacedDanmu, b: PlacedDanmu): number => a.at - b.at);
}

async function backdrop(ctx: Ctx, name: string, member: string, team: string, title: string): Promise<string> {
  const buffer: Buffer | null = await pack().graphics.videoBackdrop({ member, date: '', team, teamColor: teamColorOf(team) ?? ctx.info.teamColor }, title);

  if (buffer) return (await writePng(ctx, name, buffer))!;

  // 内容包没有底图：黑底
  await runFfmpeg(getFFmpeg(), ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=1920x1080', '-frames:v', '1', name], { cwd: ctx.dir, signal: ctx.signal });

  return name;
}

async function livePart(ctx: Ctx, item: RecapCandidate, out: string, tag: string | undefined): Promise<void> {
  const script: LiveScript = await liveScript(ctx, item);
  const segments: Array<Segment> = mkSegments(script.segments);
  const total: number = totalOf(segments);
  const lines: Array<CaptionLine> = script.lines
    .filter((l: AlignedLine): boolean => !/听不清/.test(l.text) && toOut(segments, l.start + 0.15) !== null)
    .map((l: AlignedLine): CaptionLine => {
      const s: Segment = segments.find((x: Segment): boolean => l.start + 0.15 >= x.start && l.start + 0.15 <= x.end)!;

      return { start: Math.max(l.start, s.start), end: Math.min(l.end, s.end), text: l.text, keep: true, emphasis: [] };
    });
  const live: RecapLiveInfo = ctx.info.lives.find((l: RecapLiveInfo): boolean => l.liveId === item.live!.liveId)!;
  const danmu: Array<PlacedDanmu> = placeLiveDanmu(await liveDanmu(live, ctx.work), script.offset, segments);
  const bd: string = await backdrop(ctx, `bd-${ item.id }.png`, item.member, item.team, item.title);
  const ass: string = await writeAss(ctx, `${ item.id }.ass`, { lines, segments, total, danmu, team: item.team });
  const fc: Array<string> = [];

  segments.forEach((s: Segment, k: number): void => {
    fc.push(`[1:v]trim=${ s.start }:${ s.end },setpts=PTS-STARTPTS,scale=608:1080,setsar=1,fps=30[v${ k }]`);
    fc.push(`[1:a]atrim=${ s.start }:${ s.end },asetpts=PTS-STARTPTS,${ fade(s.end - s.start) }[a${ k }]`);
  });
  fc.push(`${ segments.map((_s: Segment, k: number): string => `[v${ k }][a${ k }]`).join('') }concat=n=${ segments.length }:v=1:a=1[vv][aa]`);
  fc.push(`[0:v][vv]overlay=0:0[bg];${ tag ? '[bg][2:v]overlay=0:0,' : '[bg]' }${ assFilter(ctx, ass) },format=yuv420p[o]`);
  fc.push(`[aa]${ LOUD },aresample=48000[a]`);
  await encode(ctx, ({ encode: enc }: CodecArgs): Array<string> => [
    '-y', '-v', 'error', '-loop', '1', '-framerate', '30', '-t', total.toFixed(3), '-i', bd, '-i', script.file, ...(tag ? ['-i', tag] : []),
    '-filter_complex', fc.join(';'), '-map', '[o]', '-map', '[a]', '-t', total.toFixed(3), ...enc, ...AUDIO_OUT, out
  ]);
}

/* ---------- 房间、风波 ---------- */

interface RoomMessage {
  id: number;
  member: string;
  time: string;
  text: string;
  reply?: string;
  voice?: number;
  audioUrl?: string;
}

/* 服务器给的一条消息拆成：粉丝那句（回复）、她说的、语音 */
export function roomMessageOf(m: RecapMessage): RoomMessage {
  let text: string = m.text ?? '';
  let reply: string | undefined;
  const r: RegExpExecArray | null = /^回复「(?:粉丝[:：]\s?)?([\s\S]*?)」\s*([\s\S]*)$/.exec(text);

  if (r) {
    reply = r[1].trim();
    text = r[2];
  }

  const audio: boolean = m.media?.kind === 'audio';

  if (audio) {
    const mark: number = text.lastIndexOf('她的语音：');

    text = mark >= 0 ? text.slice(mark + 5) : text.replace(/^\[语音[^\]]*\]\s*/, '');
    text = text.replace(/^（没听到说话）$/, '');
  }

  text = text.replace(/^[／/\s]+|[／/\s]+$/g, '').trim();

  return {
    id: m.id,
    member: m.member,
    time: m.bj.slice(11, 16),
    text,
    reply: reply || undefined,
    voice: audio ? Math.max(1, Math.round(m.media!.duration ?? 0)) : undefined,
    audioUrl: audio ? m.media!.url : undefined
  };
}

async function fetchVoice(ctx: Ctx, url: string, id: number): Promise<string | undefined> {
  const file: string = path.join(ctx.work, `voice-${ id }.aac`);

  try {
    await fsP.access(file);

    return file;
  } catch { /* 还没下 */ }

  try {
    const res: { body: Buffer } = await got(url, { responseType: 'buffer', timeout: { request: 60_000 }, signal: ctx.signal });

    await fsP.writeFile(file, res.body);

    return file;
  } catch (err) {
    console.warn('速报：语音下载失败', url, err);

    return undefined;
  }
}

async function roomPart(ctx: Ctx, item: RecapCandidate, out: string, tag: string | undefined): Promise<void> {
  const messages: Array<RoomMessage> = (item.messages ?? []).map(roomMessageOf).filter((m: RoomMessage): boolean => Boolean(m.text || m.voice || m.reply));

  if (messages.length === 0) throw new Error(`${ item.member }「${ item.title }」没有能显示的消息`);

  const team: string = item.team || ctx.info.team;
  const frames: Array<{ png: string; dur: number; at: number; audio?: string }> = [];
  const lines: Array<CaptionLine> = [];
  const danmu: Array<PlacedDanmu> = [];
  let t: number = 0.3;

  for (const [i, m] of messages.entries()) {
    // 一张卡片最长 30 秒左右（12-03 第一次程序做的时候，好几位成员的风波放了 40 条、62 秒）
    if (i > 0 && t > ROOM_MAX) break;

    const audio: string | undefined = m.audioUrl ? await fetchVoice(ctx, m.audioUrl, m.id) : undefined;
    const chars: number = m.text.replace(/\[[^\]]{1,4}\]/g, '').length + (m.reply ? m.reply.length * 0.4 : 0);
    // 文字消息按字数停 0.75–2.6 秒，语音照原长
    let dur: number = audio ? (await mediaDuration(getFFmpeg(), audio, ctx.signal)) + 0.25 : Math.min(2.6, Math.max(0.75, 0.55 + (chars * 0.1)));

    if (i === messages.length - 1 || t + dur > ROOM_MAX) dur += 0.7;

    if (m.reply) danmu.push({ time: t, nickname: '粉丝', message: m.reply, at: t });

    const text: string = m.text.replace(/\[[^\]]{1,4}\]/g, '').trim();

    if (text && audio) {
      // 语音转写长，按句切开，按字数分时间
      const parts: Array<string> = text.split(/(?<=[。！？])/)
        .flatMap((s: string): Array<string> => (s.length > 18 ? s.split(/(?<=，)/) : [s]))
        .map((s: string): string => s.trim())
        .filter(Boolean);
      const n: number = parts.reduce((a: number, s: string): number => a + s.length, 0);
      let u: number = t + 0.2;
      const span: number = dur - 0.5;

      for (const s of parts) {
        const d: number = (span * s.length) / n;

        lines.push({ start: u, end: u + d, text: s, keep: true, emphasis: [] });
        u += d;
      }
    } else if (text) {
      lines.push({ start: t, end: t + dur, text, keep: true, emphasis: [] });
    }

    const frame: RecapRoomFrameInput = {
      member: item.member,
      team,
      teamColor: teamColorOf(team) ?? ctx.info.teamColor,
      messages: messages.slice(0, i + 1).map((x: RoomMessage): RecapRoomFrameInput['messages'][number] => ({ id: x.id, time: x.time, text: x.text, reply: x.reply, voice: x.voice, member: x.member }))
    };

    frames.push({ png: (await writePng(ctx, `room-${ item.id }-${ i }.png`, await pack().recap.graphics.roomFrame(frame)))!, dur, at: t, audio });
    t += dur;
  }

  const total: number = t + 0.2;
  const segments: Array<Segment> = [{ from: 0, to: total, start: 0, end: total, out: 0 }];
  const bd: string = await backdrop(ctx, `bd-${ item.id }.png`, item.member, team, item.title);
  const ass: string = await writeAss(ctx, `${ item.id }.ass`, { lines, segments, total, danmu, team });
  const list: string = `${ frames.map((f: { png: string; dur: number }, k: number): string => (
    `file '${ f.png }'\nduration ${ (k === 0 ? f.dur + 0.3 : (k === frames.length - 1 ? f.dur + 0.2 : f.dur)).toFixed(3) }`)).join('\n') }\nfile '${ frames[frames.length - 1].png }'\n`;

  await fsP.writeFile(path.join(ctx.dir, `${ item.id }.txt`), list);

  const voices: Array<{ at: number; audio?: string }> = frames.filter((f: { audio?: string }): boolean => Boolean(f.audio));
  const first: number = tag ? 4 : 3;
  const mix: string = voices.length
    ? `${ voices.map((v: { at: number }, k: number): string => {
      const ms: number = Math.round((v.at + 0.15) * 1000);

      return `[${ k + first }:a]aresample=48000,${ LOUD },aformat=channel_layouts=stereo,adelay=${ ms }|${ ms }[m${ k }]`;
    }).join(';') };[${ first - 1 }:a]${ voices.map((_v: unknown, k: number): string => `[m${ k }]`).join('') }amix=inputs=${ voices.length + 1 }:normalize=0:duration=first[a]`
    : `[${ first - 1 }:a]anull[a]`;

  await encode(ctx, ({ encode: enc }: CodecArgs): Array<string> => [
    '-y', '-v', 'error', '-loop', '1', '-framerate', '30', '-t', total.toFixed(3), '-i', bd, '-f', 'concat', '-safe', '0', '-i', `${ item.id }.txt`,
    ...(tag ? ['-i', tag] : []), '-f', 'lavfi', '-t', total.toFixed(3), '-i', 'anullsrc=r=48000:cl=stereo',
    ...voices.flatMap((v: { audio?: string }): Array<string> => ['-i', v.audio!]),
    '-filter_complex', `[1:v]fps=30[ph];[0:v][ph]overlay=0:0:eof_action=repeat[bg];${ tag ? '[bg][2:v]overlay=0:0,' : '[bg]' }${ assFilter(ctx, ass) },format=yuv420p[o];${ mix }`,
    '-map', '[o]', '-map', '[a]', '-t', total.toFixed(3), ...enc, ...AUDIO_OUT, out
  ]);
}

/* ---------- 封面 ---------- */

async function covers(ctx: Ctx, outDir: string, names: ReturnType<typeof outputNames>): Promise<string> {
  const frame: RecapInfo['coverFrame'] = ctx.info.coverFrame;
  let frameFile: string | undefined;

  if (frame) {
    frameFile = path.join(ctx.dir, 'cover-frame.png');
    // 公演切片成片左上 1440×810 是画面
    await runFfmpeg(getFFmpeg(), [
      '-y', '-v', 'error', '-ss', String(frame.at), '-i', path.join(ctx.showDir, '切片', frame.file), '-frames:v', '1',
      '-vf', 'crop=1440:810:0:0,scale=1920:1080:flags=lanczos', frameFile
    ], { signal: ctx.signal }).catch((): void => {
      frameFile = undefined;
    });
  }

  const base: { team: string; teamColor: string; show: string; date: string; points: Array<string>; frameFile: string | undefined } = {
    team: ctx.info.team, teamColor: ctx.info.teamColor, show: ctx.info.show, date: ctx.date, points: ctx.info.coverPoints, frameFile
  };

  await writePng(ctx, 'cover-16x9.png', await pack().recap.graphics.cover({ ...base, width: 1920 }));
  await writePng(ctx, 'cover-4x3.png', await pack().recap.graphics.cover({ ...base, width: 1440 }));
  await runFfmpeg(getFFmpeg(), ['-y', '-v', 'error', '-i', 'cover-16x9.png', '-q:v', '2', path.join(outDir, names.cover)], { cwd: ctx.dir, signal: ctx.signal });
  await runFfmpeg(getFFmpeg(), ['-y', '-v', 'error', '-i', 'cover-4x3.png', '-q:v', '2', path.join(outDir, names.cover43)], { cwd: ctx.dir, signal: ctx.signal });

  return 'cover-16x9.png';
}

/* ---------- 整期 ---------- */

export async function renderRecap(showDir: string, report: Report, signal: AbortSignal): Promise<RecapInfo> {
  const info: RecapInfo | undefined = readRecapSync(showDir);

  if (!info) throw new Error('还没有备好素材');

  const items: Array<RecapCandidate> = pickedInOrder(info);

  if (items.length === 0) throw new Error('一条都没挑');

  const work: string = recapWorkDir(showDir);
  const dir: string = path.join(work, 'render');

  await fsP.rm(dir, { recursive: true, force: true });
  await fsP.mkdir(dir, { recursive: true });

  const outDir: string = recapDir(showDir);
  const ctx: Ctx = {
    showDir, info, work, dir, fonts: await pickFonts(dir), config: highlightGeminiConfig(), signal, date: shortDate(info.date)
  };
  const names: ReturnType<typeof outputNames> = outputNames(info);
  const graphics: RecapGraphics = pack().recap.graphics;
  const tags: Record<string, string | undefined> = {
    stage: await writePng(ctx, 'tag-stage.png', await graphics.tag('stage', ctx.date)),
    live: await writePng(ctx, 'tag-live.png', await graphics.tag('live', ctx.date)),
    room: await writePng(ctx, 'tag-room.png', await graphics.tag('room', ctx.date)),
    news: await writePng(ctx, 'tag-news.png', await graphics.tag('news', ctx.date))
  };

  report(2, '画封面…');

  const coverPng: string = await covers(ctx, outDir, names);
  const parts: Array<Part> = [];

  await stillPart(ctx, coverPng, OPENING, 'p-opening.mp4', false);
  parts.push({ file: 'p-opening.mp4', label: '片头（封面）' });

  for (const [k, item] of items.entries()) {
    report(5 + Math.round((k / items.length) * 85), `第 ${ k + 1 }/${ items.length } 段：${ BLOCK_NAME[item.block] } ${ item.block === 'stage' ? '' : `${ item.member }：` }${ item.title }`);

    const cardPng: string = (await writePng(ctx, `card-${ item.id }.png`, await graphics.card({
      block: item.ending ? '收尾' : BLOCK_NAME[item.block],
      index: k + 1,
      total: items.length,
      kind: item.block,
      member: item.member,
      team: item.team || info.team,
      teamColor: teamColorOf(item.team || info.team) ?? info.teamColor,
      show: info.show,
      title: item.title,
      date: ctx.date
    })))!;

    await stillPart(ctx, cardPng, CARD, `p-${ k }-card.mp4`, true);
    parts.push({ file: `p-${ k }-card.mp4`, card: true });

    const out: string = `p-${ k }-${ item.id }.mp4`;

    if (item.block === 'stage') await stagePart(ctx, item, out, tags.stage);
    else if (item.block === 'live') await livePart(ctx, item, out, tags.live);
    else await roomPart(ctx, item, out, item.block === 'news' ? tags.news : tags.room);

    parts.push({ file: out, item });
  }

  report(91, '片尾、接起来…');

  await stillPart(ctx, (await writePng(ctx, 'end.png', await graphics.end({ team: info.team, teamColor: info.teamColor, date: ctx.date })))!, ENDING, 'p-end.mp4', false);
  parts.push({ file: 'p-end.mp4', label: '片尾' });
  await fsP.writeFile(path.join(dir, 'all.txt'), parts.map((p: Part): string => `file '${ p.file }'`).join('\n'));
  await runFfmpeg(getFFmpeg(), ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', 'all.txt', '-c', 'copy', '-movflags', '+faststart', 'recap.mp4'], { cwd: dir, signal });

  // 时间轴：每段（标题卡不算）在成片里从第几秒开始
  const timeline: Array<{ at: number; item?: RecapCandidate; label?: string }> = [];
  let at: number = 0;

  for (const part of parts) {
    const d: number = await mediaDuration(getFFmpeg(), path.join(dir, part.file), signal);

    if (!part.card) timeline.push({ at, item: part.item, label: part.label });

    at += d;
  }

  const seconds: number = await mediaDuration(getFFmpeg(), path.join(dir, 'recap.mp4'), signal);

  await fsP.copyFile(path.join(dir, 'recap.mp4'), path.join(outDir, names.video));
  await fsP.writeFile(path.join(outDir, names.text), recapText(info, timeline));

  const done: RecapInfo = {
    ...info,
    status: 'done',
    output: {
      video: names.video, cover: names.cover, cover43: names.cover43, text: names.text, seconds
    }
  };

  await writeRecap(showDir, done);
  await fsP.rm(dir, { recursive: true, force: true });
  report(100, '做好了');

  return done;
}
