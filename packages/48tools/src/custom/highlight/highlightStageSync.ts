/**
 * 公演录像和弹幕对时间用的「对时记录」：录的时候隔一会儿记一下「这一刻（本机时间）录像写到了第几秒」。
 * 为什么要记：原来对弹幕是按「开始录的时间」算的，认为录像的第 N 秒就是开始录以后的第 N 秒。但 ffmpeg 启动以后
 * 画面不一定马上来（B 站房间刚开播、流还没推上来时要等），中途卡住再续上也会少一截，这样弹幕就整场偏晚。
 * 2026-11-29 SII 那场：从开始录到结束 15082 秒，录像只有 15047.5 秒，少了 34.5 秒；结尾等 15 秒没数据才断开，
 * 剩下约 20 秒是开头画面来晚了。结果弹幕整场晚了约 20 秒（拿本机识别对了两处：台上说完到弹幕打出来隔了 26 ~ 30 秒，
 * 扣掉这 20 秒是 7 ~ 10 秒，和平时一样），失误的片段因此切晚了，喊错队名的那一句没切进去（用户 2026-11-30 问能不能校准）。
 * 记的办法：录制的 ffmpeg 加 -progress，它每半秒报一次写到了第几秒（实测刚连上时 B 站先发来几秒缓存，之后一秒走一秒）。
 * 这里只有算的部分；记在 manifest.json 每一段的 sync 里（custom/bilibili/gongyanRecorder），对弹幕时用（./highlightStage 的 mapDanmuToParts）。
 */
export type SyncSample = [number, number]; // [本机时间（毫秒）, 这一段录像写到了第几秒]

export const SYNC_EVERY_MS: number = 60_000; // 平时一分钟记一个
const SYNC_DRIFT_SECONDS: number = 1;        // 和上一个点按「一秒走一秒」算出来的差了这么多（卡住了、一下子来了一截）就马上记一个

/* ffmpeg -progress 的一块输出里最新的进度（秒）；没有就是 undefined */
export function progressSeconds(text: string): number | undefined {
  const matches: Array<RegExpMatchArray> = Array.from(text.matchAll(/out_time_(?:us|ms)=(\d+)/g));

  return matches.length > 0 ? Number(matches[matches.length - 1][1]) / 1_000_000 : undefined;
}

/**
 * 要不要记这个点：第一个一定记；之后隔够久了记，或者走得和时钟不一样了（卡住、突然来了一截）马上记。
 * 记了返回 true。时间、进度往回走的不记
 */
export function addSync(samples: Array<SyncSample>, wall: number, seconds: number): boolean {
  const last: SyncSample | undefined = samples.at(-1);

  if (!Number.isFinite(wall) || !Number.isFinite(seconds) || seconds < 0) return false;

  if (last) {
    if (wall <= last[0] || seconds < last[1]) return false;

    const drift: number = Math.abs((seconds - last[1]) - ((wall - last[0]) / 1_000));

    if (wall - last[0] < SYNC_EVERY_MS && drift < SYNC_DRIFT_SECONDS) return false;
  }

  samples.push([Math.round(wall), Number(seconds.toFixed(2))]);

  return true;
}

/**
 * 某一刻（本机时间，毫秒）这一段录像写到了第几秒：两个点之间按比例算；第一个点之前、最后一个点之后按一秒走一秒往外推
 * （第一个点之前会推出负数，就是那时候还没开始录）
 */
export function syncPosition(samples: Array<SyncSample>, wall: number): number {
  const first: SyncSample = samples[0];
  const last: SyncSample = samples[samples.length - 1];

  if (wall <= first[0]) return first[1] - ((first[0] - wall) / 1_000);

  if (wall >= last[0]) return last[1] + ((wall - last[0]) / 1_000);

  let low: number = 0;
  let high: number = samples.length - 1;

  while (high - low > 1) {
    const middle: number = Math.floor((low + high) / 2);

    if (samples[middle][0] <= wall) low = middle;
    else high = middle;
  }

  const [fromWall, fromSeconds]: SyncSample = samples[low];
  const [toWall, toSeconds]: SyncSample = samples[high];

  return fromSeconds + ((toSeconds - fromSeconds) * ((wall - fromWall) / (toWall - fromWall)));
}

/* manifest.json 里读出来的对时记录能不能用（至少一个点，都是数字） */
export function usableSync(sync: unknown): sync is Array<SyncSample> {
  return Array.isArray(sync) && sync.length > 0 && sync.every((item: unknown): boolean => (
    Array.isArray(item) && item.length === 2 && Number.isFinite(item[0]) && Number.isFinite(item[1])));
}
