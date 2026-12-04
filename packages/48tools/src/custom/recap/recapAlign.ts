import type { TimedToken } from '../highlight/highlightTokens';
import type { DanmuLine } from '../highlight/highlightTypes';

/**
 * 直播段的字幕对时间：Gemini 听写的逐字稿字对、时间大概（12-02 实测会差 10–25 秒），本机识别的字级时间准、字常错。
 * 整段做一次字符级对齐（编辑距离回溯，中文数字和阿拉伯数字算一样），每句取对上的字的时间；对上太少的句子用最近的对上句子的偏移推。
 */
export interface ScriptLine {
  start: number;
  end: number;
  text: string;
  who?: string;
}

export interface AlignedLine extends ScriptLine {
  ok: boolean;
}

const norm: (text: string) => Array<string> = (text: string): Array<string> => Array.from(text.toLowerCase()).filter((ch: string): boolean => /[一-鿿 a-z0-9]/.test(ch) && ch !== ' ');
const CN: Record<string, string> = { 一: '1', 二: '2', 两: '2', 三: '3', 四: '4', 五: '5', 六: '6', 七: '7', 八: '8', 九: '9', 零: '0' };
const same: (a: string, b: string) => boolean = (a: string, b: string): boolean => a === b || CN[a] === b || CN[b] === a;

export function alignLines(lines: Array<ScriptLine>, tokens: Array<TimedToken>): Array<AlignedLine> {
  const A: Array<{ c: string; i: number; k: number }> = [];

  lines.forEach((line: ScriptLine, li: number): void => norm(line.text).forEach((c: string, k: number): void => void A.push({ c, i: li, k })));

  const B: Array<{ c: string; t: number }> = [];

  tokens.forEach((token: TimedToken): void => norm(token.text).forEach((c: string, k: number): void => void B.push({ c, t: token.time + (k * 0.08) })));

  const n: number = A.length;
  const m: number = B.length;
  const W: number = m + 1;
  const D: Float32Array = new Float32Array((n + 1) * (m + 1));

  for (let r: number = 0; r <= n; r++) D[r * W] = r;

  for (let col: number = 0; col <= m; col++) D[col] = 0.3 * col; // 识别稿开头多出来的字便宜跳过

  for (let r: number = 1; r <= n; r++) {
    for (let col: number = 1; col <= m; col++) {
      const sub: number = D[((r - 1) * W) + col - 1] + (same(A[r - 1].c, B[col - 1].c) ? 0 : 1);
      const del: number = D[((r - 1) * W) + col] + 1;   // 听写有、识别没有
      const ins: number = D[(r * W) + col - 1] + 0.6;   // 识别多出来的（杂音、别人）

      D[(r * W) + col] = Math.min(sub, del, ins);
    }
  }

  // 结尾也允许跳过识别稿多出来的部分
  let j: number = 0;
  let best: number = Infinity;

  for (let jj: number = 0; jj <= m; jj++) {
    const v: number = D[(n * W) + jj] + (0.3 * (m - jj));

    if (v < best) {
      best = v;
      j = jj;
    }
  }

  let i: number = n;
  const hit: Map<number, number> = new Map();

  while (i > 0 && j > 0) {
    const v: number = D[(i * W) + j];
    const eq: boolean = same(A[i - 1].c, B[j - 1].c);

    if (Math.abs(v - (D[((i - 1) * W) + j - 1] + (eq ? 0 : 1))) < 1e-4) {
      if (eq) hit.set(i - 1, B[j - 1].t);

      i--;
      j--;
    } else if (Math.abs(v - (D[((i - 1) * W) + j] + 1)) < 1e-4) {
      i--;
    } else {
      j--;
    }
  }

  const out: Array<AlignedLine> = lines.map((line: ScriptLine, li: number): AlignedLine => {
    const idx: Array<number> = A.map((_a: { c: string }, k: number): number => k).filter((k: number): boolean => A[k].i === li);
    const hs: Array<{ k: number; t: number }> = idx.filter((k: number): boolean => hit.has(k)).map((k: number): { k: number; t: number } => ({ k: A[k].k, t: hit.get(k)! }));
    const len: number = idx.length;

    if (hs.length >= Math.max(2, len * 0.3)) {
      const f: { k: number; t: number } = hs[0];
      const z: { k: number; t: number } = hs[hs.length - 1];

      return { ...line, start: f.t - (f.k * 0.2) - 0.1, end: z.t + ((len - 1 - z.k) * 0.2) + 0.35, ok: true };
    }

    return { ...line, ok: false };
  });

  // 没对上的：用最近的对上句子的偏移
  out.forEach((line: AlignedLine, k: number): void => {
    if (line.ok) return;

    let near: number = -1;

    for (let d: number = 1; d < out.length && near < 0; d++) {
      if (out[k - d]?.ok) near = k - d;
      else if (out[k + d]?.ok) near = k + d;
    }

    const off: number = near >= 0 ? out[near].start - lines[near].start : 0;

    line.start = lines[k].start + off;
    line.end = lines[k].end + off;
  });

  for (let k: number = 0; k < out.length; k++) {
    if (k > 0 && out[k].start < out[k - 1].start) out[k].start = out[k - 1].start + 0.1;

    if (k + 1 < out.length && out[k].end > out[k + 1].start - 0.05 && out[k + 1].start > out[k].start + 0.6) out[k].end = out[k + 1].start - 0.05;

    if (out[k].end < out[k].start + 0.6) out[k].end = out[k].start + 0.6;
  }

  return out;
}

/* ---------- 给模型看的直播文字稿：20 秒一行 + 弹幕反应 ---------- */

export const SCRIPT_CHUNK: number = 20;
export const GIFT: RegExp = /^送给\s?\S+\s+\d+个/;
const REACT: RegExp = /哈{3,}|h{3,}|笑死|笑不活|xswl|绷|😂|🤣|草|卧槽|救命|[？?]{2,}|离谱|抽象|好家伙|名场面|啊{4,}|典/i;

function mmss(seconds: number): string {
  return `${ String(Math.floor(seconds / 60)).padStart(2, '0') }:${ String(Math.floor(seconds % 60)).padStart(2, '0') }`;
}

export function liveScriptText(tokens: Array<TimedToken>, danmu: Array<DanmuLine>, duration: number): string {
  const chunks: number = Math.max(1, Math.ceil(duration / SCRIPT_CHUNK));
  const texts: Array<string> = Array.from({ length: chunks }, (): string => '');

  for (const token of tokens) {
    const k: number = Math.min(chunks - 1, Math.max(0, Math.floor(token.time / SCRIPT_CHUNK)));

    texts[k] += token.text;
  }

  return texts.map((text: string, k: number): string => {
    const t: number = k * SCRIPT_CHUNK;
    const inChunk: Array<DanmuLine> = danmu.filter((d: DanmuLine): boolean => d.time >= t && d.time < t + SCRIPT_CHUNK);
    const said: Array<DanmuLine> = inChunk.filter((d: DanmuLine): boolean => !GIFT.test(d.message));
    const glow: number = inChunk.filter((d: DanmuLine): boolean => /荧光棒/.test(d.message)).length;
    const reacts: Array<DanmuLine> = said.filter((d: DanmuLine): boolean => REACT.test(d.message));
    const sample: Array<string> = [...new Set(reacts.map((d: DanmuLine): string => d.message.slice(0, 12)))].slice(0, 3);
    const tag: string = said.length
      ? ` 〔弹幕${ said.length }条${ reacts.length ? `，反应${ reacts.length }：${ sample.join(' / ') }` : '' }${ glow >= 5 ? `，荧光棒${ glow }` : '' }〕`
      : '';

    return `[${ mmss(t) }] ${ text.trim() || '（没说话）' }${ tag }`;
  }).join('\n');
}

/* 「分:秒」或「时:分:秒」→ 秒 */
export function parseClock(text: string): number {
  const parts: Array<number> = String(text).trim().split(':').map(Number);

  if (parts.some((n: number): boolean => !Number.isFinite(n))) return NaN;

  return parts.reduce((acc: number, n: number): number => (acc * 60) + n, 0);
}

/* 剪成几段：每段的 [开始, 结束]（源里的秒）→ Segment（成片里的位置），太短的、倒序的、重叠的整理掉 */
export function cleanSegments(raw: Array<[number, number]>, min: number, max: number): Array<[number, number]> {
  const list: Array<[number, number]> = raw
    .map(([a, b]: [number, number]): [number, number] => [Math.max(min, Number(a)), Math.min(max, Number(b))])
    .filter(([a, b]: [number, number]): boolean => Number.isFinite(a) && Number.isFinite(b) && b - a >= 1)
    .sort((x: [number, number], y: [number, number]): number => x[0] - y[0]);
  const out: Array<[number, number]> = [];

  for (const seg of list) {
    const last: [number, number] | undefined = out[out.length - 1];

    if (last && seg[0] <= last[1] + 0.3) last[1] = Math.max(last[1], seg[1]);
    else out.push([seg[0], seg[1]]);
  }

  return out;
}
