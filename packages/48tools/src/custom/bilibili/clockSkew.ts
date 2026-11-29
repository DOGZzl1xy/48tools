/**
 * 这台电脑的时钟和真实时间差多少（毫秒，正数是电脑慢了）。这里只有算的部分，不联网（方便测试）；去问服务器的在 ./biliApi 的 measureClockSkew。
 * 为什么要量：只抓了弹幕的场次以后用口袋48 的公演录播补切，弹幕的时间是这台电脑的时钟记的，录播分片的时间是服务器的时钟记的，
 * 两边差多少就错多少（2026-11-28 量到这台电脑慢了 60 秒，不算进去弹幕会整体晚一分钟）。
 * 量法：问 B 站的接口，看回应里的 Date（只精确到秒，所以按那一秒的中间算，量几次取中间的那个，误差在 1 秒以内）。
 * 接入点：./gongyanRecorder（开始录、开始抓弹幕时量一次，记进 manifest.json）、./gongyanReplay（旧的记录里没有时现量）。
 */
export interface ClockProbe {
  date: string | undefined; // 回应里的 Date
  sentAt: number;           // 发出时本机的时间（毫秒）
  receivedAt: number;       // 收到时本机的时间
}

/* 一次的结果：Date 是服务器那一秒的开头，实际在那一秒里的哪里不知道，按中间算；本机时间取发出和收到的中间 */
export function skewFrom(dateHeader: string | undefined, sentAt: number, receivedAt: number): number | undefined {
  const server: number = Date.parse(dateHeader ?? '');

  if (!Number.isFinite(server)) return undefined;

  return Math.round((server + 500) - ((sentAt + receivedAt) / 2));
}

export function median(values: Array<number>): number | undefined {
  if (values.length === 0) return undefined;

  const sorted: Array<number> = [...values].sort((a: number, b: number): number => a - b);

  return sorted[Math.floor(sorted.length / 2)];
}

/* 问几次（probe 问一次），取中间的那个；一次都问不到（没网、被拦了）返回 undefined，不报错 */
export async function measureWith(probe: () => Promise<ClockProbe>, times: number = 3): Promise<number | undefined> {
  const found: Array<number> = [];

  for (let i: number = 0; i < times; i++) {
    try {
      const { date, sentAt, receivedAt }: ClockProbe = await probe();
      const skew: number | undefined = skewFrom(date, sentAt, receivedAt);

      if (skew !== undefined) found.push(skew);
    } catch { /* 这一次不算 */ }
  }

  return median(found);
}
