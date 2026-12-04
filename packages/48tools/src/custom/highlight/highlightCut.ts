import type { CaptionLine, Segment } from './highlightTypes';

/**
 * 录播自动切片里的「剪」：模型给出逐句字幕和每句留不留，这里算出成片由原片的哪几段拼成。
 *   1. tidyLines：整理模型给的句子（时间不合理的去掉、按时间排好、相邻的不重叠）
 *   2. （每句的时间在 ./highlightAlign 里用声音对准）
 *   3. joinNearby：留下的两句离得近（JOIN_GAP 以内）就把中间的也留下，不在中间剪一刀
 *      buildSegments：留下来的句子拼成几段，隔得远的地方才剪掉
 *   4. toOut：片段里的时间 → 成片里的时间
 * 都是纯计算，方便测试。
 */
/**
 * 留下的两句之间隔多久以内不剪（用户 2026-11-29 定的：只差十几秒的连在一起，中间短暂的跳跃很影响观感，隔得远才剪；先试的 20 秒，当天改成 15 秒）。
 * 中间不管是沉默、笑声，还是模型说不要的话，都留着。
 * 2026-11-29 以前是 2 秒（OLD_GAP），而且不要的句子一律剪掉；那时写好的草稿没有记这个数，还按 2 秒算，
 * 这样做好的切片和它的草稿对得上（见 ./highlightDraft 的 draftSegments）。
 */
export const JOIN_GAP: number = 15;
export const OLD_GAP: number = 2;
const PAD_BEFORE: number = 0.3;   // 每一段开头多留一点，免得第一个字被切掉
const PAD_AFTER: number = 0.45;
const TAIL: number = 2.5;         // 最后一句说完多留一会儿（笑声、反应）

export function tidyLines(lines: Array<CaptionLine>, clipLength: number): Array<CaptionLine> {
  const list: Array<CaptionLine> = lines
    .filter((line: CaptionLine): boolean => typeof line?.text === 'string' && line.text.trim() !== ''
      && Number.isFinite(line.start) && Number.isFinite(line.end) && line.start >= 0 && line.start < clipLength)
    .map((line: CaptionLine): CaptionLine => ({
      start: line.start,
      end: Math.min(clipLength, Math.max(line.end, line.start + 0.2)),
      text: line.text.trim(),
      keep: line.keep === true,
      emphasis: Array.isArray(line.emphasis)
        ? line.emphasis.filter((word: string): boolean => typeof word === 'string' && word !== '')
        : [],
      ...(line.sung === true ? { sung: true } : {})
    }))
    .sort((a: CaptionLine, b: CaptionLine): number => a.start - b.start);

  return list.map((line: CaptionLine, index: number): CaptionLine => {
    const next: CaptionLine | undefined = list[index + 1];

    return next && line.end > next.start ? { ...line, end: Math.max(line.start + 0.1, next.start) } : line;
  });
}

const SUNG_MIN: number = 0.5; // 唱歌的一行至少这么长，放不下就不要了

/**
 * 唱歌的那几行（CaptionLine.sung）放回说的话中间。
 * 说的话的时间是用声音和本地识别对过的（./highlightAlign、./highlightTokens），唱歌的没法这样对（没有逐字的歌词），用的还是模型标的时间，
 * 可能差几秒。模型排的先后顺序是可靠的，所以每一段唱歌不许越过它前面、后面那句说的话：伸出去的部分截掉；
 * 整段都跑到外面去了（模型标的时间整体偏了），就当它占满前后两句之间。
 * @param { Array<CaptionLine> } all - 模型给的全部句子，按时间排好（tidyLines 的结果），说的话和唱歌的都在里面
 * @param { Array<CaptionLine> } spoken - 其中说的话，时间对好了的（顺序、数量和 all 里说的话一样）
 * @param { number } clipLength - 片段的长度（秒）
 */
export function placeSung(all: Array<CaptionLine>, spoken: Array<CaptionLine>, clipLength: number): Array<CaptionLine> {
  const result: Array<CaptionLine> = [];
  let used: number = 0; // 说的话用到第几句了

  for (const line of all) {
    if (!line.sung) {
      spoken[used] && result.push(spoken[used++]);
      continue;
    }

    const low: number = result[result.length - 1]?.end ?? 0;
    const high: number = spoken[used]?.start ?? clipLength;

    if (high - low < SUNG_MIN) continue; // 前后两句话挨着，中间没有地方

    const start: number = Math.min(Math.max(line.start, low), high);
    const end: number = Math.max(Math.min(line.end, high), low);

    result.push(end - start >= SUNG_MIN ? { ...line, start, end } : { ...line, start: low, end: high });
  }

  return result;
}

/**
 * 留下的两句离得近就把中间的句子也留下（keep 改成 true，字幕照样显示），这样成片在这里是连着的。
 * 「离得近」是前一句留下的说完到后一句留下的开始不超过 gap 秒；开头、结尾不要的句子不动。
 * @param { Array<CaptionLine> } lines - 已经按时间排好的句子
 * @param { number } [gap]
 */
export function joinNearby(lines: Array<CaptionLine>, gap: number = JOIN_GAP): Array<CaptionLine> {
  const joined: Set<number> = new Set();
  let prev: number = -1; // 上一句留下的

  lines.forEach((line: CaptionLine, index: number): void => {
    if (!line.keep) return;

    if (prev >= 0 && line.start - lines[prev].end <= gap) {
      for (let between: number = prev + 1; between < index; between++) joined.add(between);
    }

    prev = index;
  });

  return joined.size === 0 ? lines : lines.map((line: CaptionLine, index: number): CaptionLine => (joined.has(index) ? { ...line, keep: true } : line));
}

/**
 * 留下来的句子拼成几段
 * @param { Array<CaptionLine> } lines - 已经按时间排好的句子
 * @param { number } clipLength - 片段的长度（秒）
 * @param { number } [gap] - 挨着的两句留下的之间空得比这久，就把中间剪掉
 */
export function buildSegments(lines: Array<CaptionLine>, clipLength: number, gap: number = JOIN_GAP): { segments: Array<Segment>; total: number } {
  const groups: Array<{ from: number; to: number }> = [];

  lines.forEach((line: CaptionLine, index: number): void => {
    if (!line.keep) return;

    const last: { from: number; to: number } | undefined = groups[groups.length - 1];
    const prev: CaptionLine | undefined = lines[index - 1];

    if (last && prev?.keep && line.start - prev.end <= gap) {
      last.to = index;
    } else {
      groups.push({ from: index, to: index });
    }
  });

  const segments: Array<Segment> = [];
  let out: number = 0;

  groups.forEach((group: { from: number; to: number }, index: number): void => {
    const before: CaptionLine | undefined = lines[group.from - 1];
    const after: CaptionLine | undefined = lines[group.to + 1];
    const first: CaptionLine = lines[group.from];
    const last: CaptionLine = lines[group.to];
    const isLast: boolean = index === groups.length - 1;
    // 不要把前一句、后一句不要的话带进来
    const start: number = Math.max(0, first.start - PAD_BEFORE, before ? Math.min(before.end, first.start) : 0);
    const end: number = Math.min(
      clipLength,
      last.end + (isLast ? TAIL : PAD_AFTER),
      after ? Math.max(after.start, last.end + 0.1) : Infinity);

    if (end - start < 0.2) return;

    segments.push({ from: group.from, to: group.to, start, end, out });
    out += end - start;
  });

  return { segments, total: out };
}

/* 片段里的时间 → 成片里的时间；被剪掉的地方返回 null */
export function toOut(segments: Array<Segment>, time: number): number | null {
  for (const segment of segments) {
    if (time >= segment.start && time <= segment.end) return segment.out + (time - segment.start);
  }

  return null;
}
