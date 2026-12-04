import { promises as fsP } from 'node:fs';
import * as path from 'node:path';
import type { LiveInfo } from '@48tools-api/48';
import { getFFmpeg } from '../../utils/utils';
import { pack } from '../sync/packRegistry';
import { geminiJson, type GeminiConfig } from '../highlight/highlightGemini';
import { highlightGeminiConfig } from '../highlight/highlightTask';
import { recognizeAudio } from '../highlight/alignerRun';
import { readShowInfoSync, SHOW_FILE, type ShowInfo, type ShowItem } from '../highlight/highlightShow';
import { draftSegments } from '../highlight/highlightDraft';
import { mediaDuration } from '../highlight/highlightFfmpeg';
import type { TimedToken } from '../highlight/highlightTokens';
import type { CaptionLine, DanmuLine, Segment } from '../highlight/highlightTypes';
import { teamColorOf } from '../highlight/highlightTheme';
import { requestStageMembers, memberLivesBetween, liveDetail, fetchPicks, fetchNews, type StageMember, type PicksResponse } from './recapApi';
import { downloadLiveAudio, liveDanmu } from './recapLive';
import { liveScriptText, parseClock } from './recapAlign';
import { dayOf, dayWindow, recapWorkDir, readRecapSync, writeRecap, shortTeam, withoutName } from './recapFiles';
import type { RecapInfo, RecapCandidate, RecapLiveInfo, ClipLine, RecapMessage } from './recapTypes';
import { showTimeWithZone } from '../time/appTime';

/**
 * 速报备料（公演切片做完以后，一个队一场）：
 *   准备（下载）：上场名单 → 上场成员演完后到次日 8:00 开的视频直播 → 每场只留声音下下来、取弹幕
 *   处理：本机识别整场 → Gemini 读识别稿 + 弹幕反应找看点 → 拉服务器的房间看点和风波 → Gemini 统一打分、排一版 → 速报.json，等人挑
 * 中间结果都存在「速报/.work」里，停了再来不用重做。
 */
const SUBFOLDER: string = '切片';
const LIVE_FROM_HOUR: number = 12;   // 直播从公演日北京 12:00 起算（公演最早 13:30 开始，演前的不算）
const OTHER_ROOM_LIMIT: number = 30; // 不是上场成员的房间看点，最多带多少条去统一打分

export class RecapWaiting extends Error {}


export interface RecapPrepared {
  showDir: string;
  info: RecapInfo;
  audio: Map<string, string>; // liveId → 声音文件
}

type Report = (percent: number, detail: string) => void;

/* 公演的切片清单（切片/爆点.json） */
export function stageShowOf(showDir: string): ShowInfo | undefined {
  return readShowInfoSync(path.join(showDir, SUBFOLDER));
}

/* 切片成片的文件（切片文件夹里「两位序号-」开头的 mp4） */
async function clipFiles(showDir: string): Promise<Map<number, string>> {
  const names: Array<string> = await fsP.readdir(path.join(showDir, SUBFOLDER)).catch((): Array<string> => []);
  const out: Map<number, string> = new Map();

  for (const name of names) {
    const m: RegExpExecArray | null = /^(\d{2})-.+\.mp4$/i.exec(name);

    if (m) out.set(Number(m[1]), name);
  }

  return out;
}

/* 切片的字幕换成成片里的时间 */
export function clipLinesOf(item: ShowItem): Array<ClipLine> {
  const draft: ShowItem['draft'] = item.draft;

  if (!draft || draft.whole) return [];

  const { segments }: { segments: Array<Segment> } = draftSegments(draft);

  return draft.lines
    .filter((line: CaptionLine): boolean => line.keep && !line.sung)
    .flatMap((line: CaptionLine): Array<ClipLine> => {
      const seg: Segment | undefined = segments.find((s: Segment): boolean => line.start >= s.start - 0.05 && line.start <= s.end);

      if (!seg) return [];

      const start: number = seg.out + Math.max(0, line.start - seg.start);

      return [{ start, end: start + Math.max(0.3, Math.min(line.end, seg.end) - Math.max(line.start, seg.start)), text: line.text }];
    });
}

async function stageCandidates(showDir: string, show: ShowInfo): Promise<Array<RecapCandidate>> {
  const files: Map<number, string> = await clipFiles(showDir);
  const team: string = show.stage?.team ?? '';

  return show.items
    .filter((item: ShowItem): boolean => Boolean(item.clip && files.has(item.clip.index)))
    .map((item: ShowItem): RecapCandidate => ({
      id: `S${ item.clip!.index }`,
      block: 'stage',
      member: team,
      team,
      title: item.clip!.title,
      summary: item.reason,
      score: item.score,
      why: '',
      picked: false,
      order: item.clip!.index,
      clip: { file: files.get(item.clip!.index)!, title: item.clip!.title, lines: clipLinesOf(item) }
    }));
}

const LIVE_FIND_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          start: { type: 'string' }, end: { type: 'string' }, score: { type: 'number' }, kind: { type: 'string' },
          people: { type: 'array', items: { type: 'string' } }, summary: { type: 'string' }, why: { type: 'string' }
        },
        required: ['start', 'end', 'score', 'summary']
      }
    }
  },
  required: ['items']
};

interface FoundItem {
  start: string;
  end: string;
  score: number;
  kind?: string;
  people?: Array<string>;
  summary: string;
  why?: string;
}

const RANK_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    scores: {
      type: 'array',
      items: {
        type: 'object',
        properties: { id: { type: 'string' }, score: { type: 'number' }, why: { type: 'string' }, dupOf: { type: 'string', nullable: true } },
        required: ['id', 'score']
      }
    },
    plan: {
      type: 'array',
      items: {
        type: 'object',
        properties: { block: { type: 'string' }, id: { type: 'string' }, title: { type: 'string' }, note: { type: 'string' } },
        required: ['id', 'title']
      }
    },
    coverPoints: { type: 'array', items: { type: 'string' } }
  },
  required: ['scores', 'plan']
};

interface RankResult {
  scores: Array<{ id: string; score: number; why?: string; dupOf?: string | null }>;
  plan: Array<{ block?: string; id: string; title: string; note?: string }>;
  coverPoints?: Array<string>;
}

function bjClock(t: number): string {
  return new Date(t + (8 * 3_600_000)).toISOString().slice(11, 16);
}

async function readJson<T>(file: string): Promise<T | undefined> {
  try {
    return JSON.parse(await fsP.readFile(file, 'utf8'));
  } catch {
    return undefined;
  }
}

/* 第 1 步（下载）：名单、直播、声音。房间看点还没做好时先不开始（RecapWaiting） */
export async function prepareRecapSource(showDir: string, report: Report, signal: AbortSignal): Promise<RecapPrepared> {
  const show: ShowInfo | undefined = stageShowOf(showDir);

  if (!show?.stage) throw new Error(`这里没有做好的公演切片（${ SUBFOLDER }/${ SHOW_FILE }）`);

  const day: string = dayOf(show.stage.date);
  const { from, to }: { from: number; to: number } = dayWindow(day);

  if (Date.now() < to) throw new RecapWaiting(`房间要等到北京时间次日 8:00 才算完整，${ showTimeWithZone(to) } 以后再做`);

  report(1, '看服务器的房间看点做好了没有…');

  const picks: PicksResponse = await fetchPicks(day);

  if (!picks.ready) throw new RecapWaiting(picks.status === 'failed' ? '服务器做房间看点失败了，过一会儿它会重试' : '服务器还在做这一天的房间看点，过一会儿再来');

  const work: string = recapWorkDir(showDir);

  await fsP.mkdir(work, { recursive: true });

  const old: RecapInfo | undefined = readRecapSync(showDir);

  report(2, '取上场名单…');

  const members: Array<StageMember> = await requestStageMembers(show.liveId);
  const liveFrom: number = Date.parse(`${ day }T${ String(LIVE_FROM_HOUR).padStart(2, '0') }:00:00+08:00`);
  const lives: Array<RecapLiveInfo> = [];

  for (const [k, member] of members.entries()) {
    report(2 + Math.round((k / Math.max(1, members.length)) * 3), `找上场成员演完后的直播：${ member.name }`);

    try {
      const found: Array<LiveInfo> = await memberLivesBetween(member.userId, liveFrom, to);

      for (const live of found) {
        const detail: RecapLiveInfo | undefined = await liveDetail(live, member.name);

        detail && lives.push(detail);
      }
    } catch (err) {
      console.warn('速报：取不到她的直播', member.name, err);
    }
  }

  const team: string = show.stage.team;
  const info: RecapInfo = {
    version: 1,
    liveId: show.liveId,
    team,
    teamColor: show.stage.teamColor || teamColorOf(team),
    show: show.stage.show,
    date: show.stage.date,
    day,
    status: 'preparing',
    createdAt: old?.createdAt ?? Date.now(),
    updatedAt: Date.now(),
    onStage: members.map((m: StageMember): string => m.name),
    lives,
    candidates: [],
    coverPoints: [],
    output: old?.output
  };

  await writeRecap(showDir, info);

  const audio: Map<string, string> = new Map();

  for (const [k, live] of lives.entries()) {
    const base: number = 5 + ((k / Math.max(1, lives.length)) * 60);

    audio.set(live.liveId, await downloadLiveAudio(live, work, (percent: number, detail: string): void => {
      report(Math.round(base + ((percent / 100) * (60 / Math.max(1, lives.length)))), `直播 ${ k + 1 }/${ lives.length } ${ live.name }：${ detail }`);
    }, signal));
  }

  return { showDir, info, audio };
}

/* 一场直播：识别、找看点（存在 .work/find-<liveId>.json） */
async function findInLive(
  prepared: RecapPrepared, live: RecapLiveInfo, config: GeminiConfig, signal: AbortSignal
): Promise<{ seconds: number; items: Array<FoundItem> }> {
  const work: string = recapWorkDir(prepared.showDir);
  const file: string = path.join(work, `find-${ live.liveId }.json`);
  const cached: { seconds: number; items: Array<FoundItem> } | undefined = await readJson(file);

  if (cached) return cached;

  const audioFile: string = prepared.audio.get(live.liveId)!;
  const seconds: number = await mediaDuration(getFFmpeg(), audioFile, signal);
  const tokensFile: string = path.join(work, `asr-${ live.liveId }.json`);
  let tokens: Array<TimedToken> | null | undefined = await readJson(tokensFile);

  if (!tokens) {
    tokens = await recognizeAudio(getFFmpeg(), audioFile, signal);

    if (!tokens) throw new Error('做速报要先在「设置 → 录播切片」里安装「本地打轴模型」（整场直播先用它转成文字）');

    await fsP.writeFile(tokensFile, JSON.stringify(tokens));
  }

  const danmu: Array<DanmuLine> = await liveDanmu(live, work);
  const prepTeam: string = prepared.info.team;
  const prompt: string = pack().recap.prompts.liveFind({
    member: live.name,
    team: prepTeam,
    show: prepared.info.show,
    date: prepared.info.date,
    startBj: bjClock(live.start),
    title: live.title,
    onStage: prepared.info.onStage,
    script: liveScriptText(tokens, danmu.map((d: DanmuLine): DanmuLine => ({ ...d, time: d.time })), seconds)
  });
  const res: { items?: Array<FoundItem> } = await geminiJson(config, { parts: [{ text: prompt }], schema: LIVE_FIND_SCHEMA }, signal);
  const out: { seconds: number; items: Array<FoundItem> } = { seconds, items: Array.isArray(res.items) ? res.items : [] };

  await fsP.writeFile(file, JSON.stringify(out));

  return out;
}

function roomCandidates(picks: PicksResponse, onStage: Array<string>): Array<RecapCandidate> {
  const stage: Set<string> = new Set(onStage);
  const mine: PicksResponse['items'] = picks.items.filter((item: PicksResponse['items'][number]): boolean => stage.has(item.member));
  const others: PicksResponse['items'] = picks.items
    .filter((item: PicksResponse['items'][number]): boolean => !stage.has(item.member) && item.score >= 7)
    .slice(0, OTHER_ROOM_LIMIT);

  return [...mine, ...others].map((item: PicksResponse['items'][number]): RecapCandidate => ({
    id: `R${ item.id }`,
    block: 'room',
    member: item.member,
    team: shortTeam(item.team),
    title: item.summary,
    summary: item.summary,
    score: item.score,
    why: item.why,
    picked: false,
    order: 0,
    messages: item.messages.filter((m: RecapMessage): boolean => m.type !== '图片')
  }));
}

/* 第 2 步（处理）：识别、找看点、统一打分，写好速报.json 等人挑 */
export async function processRecap(prepared: RecapPrepared, report: Report, signal: AbortSignal): Promise<RecapInfo> {
  const { showDir, info }: RecapPrepared = prepared;
  const config: GeminiConfig = highlightGeminiConfig();
  const show: ShowInfo = stageShowOf(showDir)!;
  const candidates: Array<RecapCandidate> = await stageCandidates(showDir, show);

  for (const [li, live] of info.lives.entries()) {
    report(65 + Math.round((li / Math.max(1, info.lives.length)) * 25), `直播 ${ li + 1 }/${ info.lives.length } ${ live.name }：识别、找看点…`);

    const found: { seconds: number; items: Array<FoundItem> } = await findInLive(prepared, live, config, signal);

    live.seconds = found.seconds;
    found.items.forEach((item: FoundItem, k: number): void => {
      const a: number = parseClock(item.start);
      const b: number = parseClock(item.end);

      if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a || item.score < 6) return;

      candidates.push({
        id: `L${ li }-${ k }`,
        block: 'live',
        member: live.name,
        team: info.team,
        title: item.summary,
        summary: item.summary,
        score: item.score,
        why: item.why ?? '',
        picked: false,
        order: 0,
        note: [item.kind, (item.people ?? []).join('、')].filter(Boolean).join('｜'),
        live: { liveId: live.liveId, userId: live.userId, name: live.name, start: live.start, title: live.title, from: a, to: Math.min(b, found.seconds) }
      });
    });
  }

  report(91, '拉服务器的房间看点和风波…');

  const { from, to }: { from: number; to: number } = dayWindow(info.day);

  candidates.push(...roomCandidates(await fetchPicks(info.day), info.onStage));

  for (const { incident, messages } of await fetchNews(from, to)) {
    if (messages.length === 0) continue;

    candidates.push({
      id: `N${ incident.id }`,
      block: 'news',
      member: incident.members.map((m: { name: string }): string => m.name).join('、'),
      team: shortTeam(incident.members[0]?.team),
      title: incident.summary,
      summary: incident.summary,
      score: incident.severity,
      why: incident.category,
      picked: false,
      order: 0,
      messages: messages.slice(0, 12)
    });
  }

  report(94, 'Gemini 统一打分、排一版…');

  const lite: Array<Record<string, unknown>> = candidates.map((c: RecapCandidate): Record<string, unknown> => ({
    id: c.id,
    block: c.block,
    member: c.member,
    ...(c.block === 'room' ? { onStage: info.onStage.includes(c.member) } : {}),
    firstScore: c.score,
    summary: c.summary,
    ...(c.block === 'live' ? { at: `${ Math.round(c.live!.from) }-${ Math.round(c.live!.to) }秒`, people: c.note } : {}),
    ...(c.block === 'room' || c.block === 'news' ? { quote: (c.messages ?? []).map((m: RecapMessage): string => m.text).join('／').slice(0, 160) } : {}),
    ...(c.block === 'stage' ? { title: c.title } : {})
  }));
  const rank: RankResult = await geminiJson<RankResult>(config, {
    parts: [{ text: pack().recap.prompts.rank({ team: info.team, show: info.show, date: info.date, day: info.day, candidates: JSON.stringify(lite) }) }],
    schema: RANK_SCHEMA
  }, signal);
  const byId: Map<string, RecapCandidate> = new Map(candidates.map((c: RecapCandidate): [string, RecapCandidate] => [c.id, c]));

  for (const s of rank.scores ?? []) {
    const c: RecapCandidate | undefined = byId.get(s.id);

    if (!c) continue;

    c.score = Number(s.score) || c.score;
    c.why = s.why ?? c.why;
    c.dupOf = s.dupOf && byId.has(s.dupOf) ? s.dupOf : undefined;
  }

  (rank.plan ?? []).forEach((p: RankResult['plan'][number], k: number): void => {
    const c: RecapCandidate | undefined = byId.get(p.id);

    if (!c) return;

    c.picked = true;
    c.order = k + 1;
    c.title = withoutName(String(p.title || c.title).trim(), c.member);
    c.note = p.note || c.note;
    c.ending = p.block === '收尾';
  });

  const firstStage: RecapCandidate | undefined = candidates.find((c: RecapCandidate): boolean => c.block === 'stage' && c.picked)
    ?? candidates.find((c: RecapCandidate): boolean => c.block === 'stage');
  const done: RecapInfo = {
    ...info,
    status: 'waiting',
    candidates: candidates.sort((a: RecapCandidate, b: RecapCandidate): number => b.score - a.score),
    coverPoints: (rank.coverPoints ?? []).slice(0, 2),
    coverFrame: firstStage?.clip ? { file: firstStage.clip.file, at: Math.max(1, (firstStage.clip.lines[Math.floor(firstStage.clip.lines.length / 2)]?.start ?? 20)) } : undefined
  };

  await writeRecap(showDir, done);
  report(100, '备好了');

  return done;
}
