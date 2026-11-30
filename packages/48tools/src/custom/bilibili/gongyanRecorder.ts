import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import * as fs from 'node:fs';
import { promises as fsP } from 'node:fs';
import * as path from 'node:path';
import { getFFmpeg } from '../../utils/utils';
import { queueTaskStart, queueTaskProgress, queueTaskEnd } from '../downloadQueue/downloadQueue';
import { clock } from '../highlight/highlightTime';
import { addSync, progressSeconds, type SyncSample } from '../highlight/highlightStageSync';
import { roomInfo, playUrl, measureClockSkew, type BiliRoomInfo } from './biliApi';
import { BiliDanmuRecorder } from './biliDanmuRecorder';
import { MANIFEST, recordingFolderName } from './gongyanFiles';

/**
 * 录一场 B 站直播的公演：视频（ffmpeg 拷贝着存成 ts，断了就接着录下一段）+ 弹幕（./biliDanmuRecorder），
 * 存 ts 不存 flv：断线、点停止时最后一点数据是写了一半的，flv 写坏的结尾会让后面把几段接起来时只接上第一段，ts 不会。
 * 放在一个文件夹里，manifest.json 记下每一段是什么时候开始、结束的（切片时按它把几段接起来、对上弹幕的时间）。
 *   - 断线后房间还在直播就 3 秒后接着录（新的一段）；查了几次都不在直播了（或者点了停止）就结束
 *   - 录的时候隔一会儿记一下「这一刻录像写到了第几秒」（每一段的 sync，highlight/highlightStageSync）：对弹幕时按它对。
 *     只按「开始录的时间」算不准：ffmpeg 启动以后画面不一定马上来，2026-11-29 SII 那场因此弹幕整场晚了约 20 秒
 *   - 下载队列里显示录了多久、多少条弹幕；结束后调用 onDone（开始切片）
 * 接入点：./gongyanWatcher（口袋48公演开播时）。
 */
export interface GongyanShow {
  liveId: string;   // 口袋48 公演的 liveId
  title: string;    // 《Fire X》2.0公演
  subTitle: string; // Team X 剧场公演
  team: string;     // X / NII / HII；认不出队的（主题公演、新生公演、别的团来演的）是空的
  day: string;      // 北京时间的日期 2026-11-21
}

export interface GongyanPart {
  file: string;     // 文件名（在这个文件夹里）
  start: number;    // 开始录的时间（毫秒）
  end?: number;
  duration?: number; // 实际有多长（秒）：接成 mp4 时量出来写上（之后 ts 删掉了也能对弹幕）
  sync?: Array<SyncSample>; // 对时记录：[本机时间（毫秒）, 这一段写到了第几秒]，录的时候记的
}

export interface GongyanManifest {
  version: 1;
  room: number;         // B 站实际房间号
  show: GongyanShow;
  biliTitle: string;
  cover: string;        // B 站直播间封面
  startedAt: number;
  endedAt?: number;
  parts: Array<GongyanPart>;
  danmu: string;        // 弹幕文件名
  danmuCount?: number;
  joined?: string;      // 几段接成的 mp4（文件名）；有了它以后 ts 就删掉了，重切时直接用它
  danmuOnly?: boolean;  // 这一场只抓了弹幕、没录视频（不在要切的场次里，见 ./gongyanPlan）；以后补切时用口袋48 的公演录播
  clockSkew?: number;   // 开始时这台电脑的时钟慢了多少毫秒（./clockSkew）；用口袋48 的录播补切时对弹幕要用
  replay?: boolean;     // 视频是口袋48 的公演录播（parts 是按录播分片的时间换算出来的，见 ./replayTimeline）
}

const DANMU_FILE: string = 'danmu.lrc';
const OFFLINE_CHECKS: number = 3;          // 断了以后连着查这么多次都不在直播，才算结束
const OFFLINE_CHECK_MS: number = 30_000;
const RESTART_MS: number = 3_000;
const SYNC_SAVE_MS: number = 5 * 60_000;   // 对时记录多久往 manifest.json 里存一次（第一个点马上存）
const UA: string = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

const running: Map<string, () => void> = new Map(); // liveId → 停止
const children: Set<ChildProcessWithoutNullStreams> = new Set();

// 程序退出（界面关掉）时把正在录的 ffmpeg 一起结束：不然它会留在后台接着写，重启后接着录时两个一起写
if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', (): void => {
    for (const child of children) child.kill();
  });
}

export function isGongyanRecording(liveId?: string): boolean {
  return liveId ? running.has(liveId) : running.size > 0;
}

/* 停止录制（和在下载队列里点停止一样：录好的部分照样拿去切片） */
export function stopGongyanRecording(liveId: string): void {
  running.get(liveId)?.();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve: () => void): unknown => setTimeout(resolve, ms));
}

/* 用 ffmpeg 录一段，直到流断了或者停止；返回 ffmpeg 的最后几行输出（出错时看）。onTime：每半秒报一次写到了第几秒 */
function recordPart(
  url: string, file: string, setChild: (child: ChildProcessWithoutNullStreams | null) => void, onTime: (seconds: number) => void
): Promise<string> {
  return new Promise((resolve: (log: string) => void): void => {
    const child: ChildProcessWithoutNullStreams = spawn(getFFmpeg(), [
      '-hide_banner', '-loglevel', 'error', '-nostats', '-progress', 'pipe:1',
      '-rw_timeout', '15000000', // 15 秒收不到数据就当断了
      '-user_agent', UA,
      '-headers', 'Referer: https://live.bilibili.com\r\n',
      '-i', url,
      '-map', '0:v:0?', '-map', '0:a:0?', '-c', 'copy', '-f', 'mpegts',
      '-y', file
    ], { windowsHide: true });
    const log: Array<string> = [];

    setChild(child);
    children.add(child);
    child.on('exit', (): unknown => children.delete(child));
    child.stdout.on('data', (data: Buffer): void => {
      const seconds: number | undefined = progressSeconds(data.toString());

      if (seconds !== undefined) onTime(seconds);
    });
    child.stderr.on('data', (data: Buffer): void => {
      log.push(data.toString());

      if (log.length > 20) log.shift();
    });
    child.on('error', (err: Error): void => {
      setChild(null);
      resolve(String(err));
    });
    child.on('close', (): void => {
      setChild(null);
      resolve(log.join('').trim());
    });
  });
}

async function writeManifest(dir: string, manifest: GongyanManifest): Promise<void> {
  await fsP.writeFile(path.join(dir, MANIFEST), JSON.stringify(manifest, null, 2), { encoding: 'utf8' });
}

/* 量一下这台电脑的时钟差多少，记进 manifest（不等它：量不出来也照样录） */
async function noteClockSkew(dir: string, manifest: GongyanManifest): Promise<void> {
  if (manifest.clockSkew !== undefined) return;

  const skew: number | undefined = await measureClockSkew();

  if (skew === undefined) return;

  manifest.clockSkew = skew;
  await writeManifest(dir, manifest).catch((): void => undefined);
}

/* 队伍和公演名：「X 《Fire X》2.0公演」；没有队的只写公演名 */
function showLabel(show: GongyanShow): string {
  return [show.team, show.title].filter(Boolean).join(' ');
}

/**
 * 开始录（不等录完）
 * @param { GongyanShow } show
 * @param { string } baseDir - 录像放在它下面的「日期 队伍 公演名」文件夹里
 * @param { number | string } room - B 站房间号（短号也行）
 * @param { (manifestFile: string) => void } onDone - 录完（不管是直播结束还是点了停止）后调用
 * @param { { dir: string; manifest: GongyanManifest } } [resume] - 这场录到一半程序重启了：接着录进原来的文件夹（新的一段，弹幕接在后面）
 */
export function startGongyanRecording(
  show: GongyanShow, baseDir: string, room: number | string, onDone: (manifestFile: string) => void,
  resume?: { dir: string; manifest: GongyanManifest }
): void {
  if (running.has(show.liveId)) return;

  let stopped: boolean = false;
  let child: ChildProcessWithoutNullStreams | null = null;
  const stop: () => void = (): void => {
    stopped = true;
    child?.kill();
  };
  const id: string = `gongyan:${ show.liveId }`;
  const dir: string = resume?.dir ?? path.join(baseDir, recordingFolderName(show));

  running.set(show.liveId, stop);
  queueTaskStart({ id, title: `B站公演 ${ showLabel(show) }`, kind: 'B站公演录制', filePath: dir, detail: '准备录制…', stop });

  void (async (): Promise<void> => {
    let manifest: GongyanManifest | undefined;
    let danmu: BiliDanmuRecorder | undefined;
    let danmuCount: number = 0;

    try {
      await fsP.mkdir(dir, { recursive: true });

      const info: BiliRoomInfo = await roomInfo(room);

      if (resume) {
        // 接着录：上次没写结束时间的段按文件最后修改的时间算；开始时间不变，弹幕的时间接着算
        const parts: Array<GongyanPart> = resume.manifest.parts.map((part: GongyanPart): GongyanPart => {
          if (part.end) return part;

          try {
            return { ...part, end: fs.statSync(path.join(dir, part.file)).mtimeMs };
          } catch {
            return part;
          }
        });

        manifest = { ...resume.manifest, room: info.roomId, parts, endedAt: undefined };
      } else {
        manifest = {
          version: 1, room: info.roomId, show, biliTitle: info.title, cover: info.cover || info.keyframe, startedAt: Date.now(), parts: [], danmu: DANMU_FILE
        };
      }

      delete manifest.danmuOnly; // 原来只抓弹幕、现在接着录视频的：不算只抓弹幕了
      void noteClockSkew(dir, manifest);

      const startedAt: number = manifest.startedAt;

      danmu = new BiliDanmuRecorder({
        roomId: info.roomId,
        file: path.join(dir, DANMU_FILE),
        startedAt,
        onCount: (count: number): void => {
          danmuCount = count;
        }
      });
      danmu.start();

      const progress: ReturnType<typeof setInterval> = setInterval((): void => {
        queueTaskProgress(id, undefined, `录制中… 已录 ${ clock((Date.now() - startedAt) / 1_000) }，弹幕 ${ danmuCount } 条，${ manifest!.parts.length } 段`);
      }, 5_000);

      try {
        while (!stopped) {
          let url: string;

          try {
            url = (await playUrl(info.roomId)).url;
          } catch (err) {
            console.warn('B 站公演：取不到直播地址', err);
            url = '';
          }

          if (url) {
            const part: GongyanPart = { file: `part-${ String(manifest.parts.length + 1).padStart(2, '0') }.ts`, start: Date.now() };
            const sync: Array<SyncSample> = [];
            const current: GongyanManifest = manifest;
            let latest: SyncSample | undefined; // 最新报的进度（不一定记了）
            let savedAt: number = 0;
            let saving: Promise<void> = Promise.resolve();

            manifest.parts.push(part);
            await writeManifest(dir, manifest);

            const log: string = await recordPart(url, path.join(dir, part.file), (c: ChildProcessWithoutNullStreams | null): void => {
              child = c;
            }, (seconds: number): void => {
              const now: number = Date.now();

              latest = [now, seconds];

              if (!addSync(sync, now, seconds)) return;

              part.sync = sync;

              // 第一个点马上存（画面实际是什么时候来的，最要紧），之后几分钟存一次：程序中途被关掉也留得下
              if (sync.length === 1 || now - savedAt >= SYNC_SAVE_MS) {
                savedAt = now;
                saving = saving.then((): Promise<void> => writeManifest(dir, current)).catch((): void => undefined);
              }
            });

            // 最后报的那一次也记上（最后一分钟也对得准）
            if (latest && latest[0] > (sync.at(-1)?.[0] ?? 0) && latest[1] >= (sync.at(-1)?.[1] ?? 0)) {
              sync.push([latest[0], Number(latest[1].toFixed(2))]);
              part.sync = sync;
            }

            part.end = Date.now();
            await saving;
            await writeManifest(dir, manifest);

            if (log) console.warn('B 站公演：一段录制结束', part.file, log.slice(-300));
          }

          if (stopped) break;

          // 断了：房间还在直播就接着录，连着几次都不在直播就结束
          let live: boolean = false;

          for (let i: number = 0; i < OFFLINE_CHECKS && !stopped; i++) {
            try {
              live = (await roomInfo(info.roomId)).live;
            } catch {
              live = true; // 查不到时当作还在播，再试
            }

            if (live) break;

            await sleep(OFFLINE_CHECK_MS);
          }

          if (!live) break;

          await sleep(RESTART_MS);
        }
      } finally {
        clearInterval(progress);
      }

      danmuCount = danmu.stop();

      try {
        // 程序中途重启过时，这次只数了重启后的：按文件里的行数算整场的
        danmuCount = fs.readFileSync(path.join(dir, DANMU_FILE), 'utf8').split('\n').filter(Boolean).length;
      } catch { /* 一条弹幕都没有时没有这个文件 */ }

      manifest.endedAt = Date.now();
      manifest.danmuCount = danmuCount;
      // 没录到东西的段（文件很小）去掉
      manifest.parts = manifest.parts.filter((part: GongyanPart): boolean => {
        try {
          return fs.statSync(path.join(dir, part.file)).size > 1024 * 1024;
        } catch {
          return false;
        }
      });
      await writeManifest(dir, manifest);

      const minutes: number = Math.round(manifest.parts.reduce((sum: number, part: GongyanPart): number => sum + ((part.end ?? part.start) - part.start), 0) / 60_000);

      queueTaskEnd(id, manifest.parts.length > 0 ? 'done' : 'error', manifest.parts.length > 0 ? undefined : '没有录到内容',
        `录了 ${ minutes } 分钟（${ manifest.parts.length } 段），弹幕 ${ danmuCount } 条`);

      if (manifest.parts.length > 0) onDone(path.join(dir, MANIFEST));
    } catch (err) {
      danmu?.stop();
      console.error('B 站公演录制失败', err);
      queueTaskEnd(id, 'error', err instanceof Error ? err.message : String(err));
    } finally {
      running.delete(show.liveId);
    }
  })();
}

/**
 * 只抓弹幕，不录视频（不等抓完）：这一场不在要切的场次里时用。弹幕很小（一场不到 1 MB），以后想切可以用口袋48 的公演录播补，
 * 补的时候按 manifest.json 里记的开始时间和时钟差把弹幕对上（./gongyanReplay）。房间不在直播了（连着查几次）或者点了停止就结束。
 * @param { GongyanShow } show
 * @param { string } baseDir
 * @param { number | string } room - B 站房间号（短号也行）
 * @param { { dir: string; manifest: GongyanManifest } } [resume] - 抓到一半程序重启了：接着抓进原来的文件（开始时间不变）
 */
export function startGongyanDanmuCapture(
  show: GongyanShow, baseDir: string, room: number | string, resume?: { dir: string; manifest: GongyanManifest }
): void {
  if (running.has(show.liveId)) return;

  let stopped: boolean = false;
  const stop: () => void = (): void => {
    stopped = true;
  };
  const id: string = `gongyan:${ show.liveId }`;
  const dir: string = resume?.dir ?? path.join(baseDir, recordingFolderName(show));

  running.set(show.liveId, stop);
  queueTaskStart({ id, title: `B站公演弹幕 ${ showLabel(show) }`, kind: 'B站公演弹幕', filePath: dir, detail: '准备抓弹幕…', stop });

  void (async (): Promise<void> => {
    let danmu: BiliDanmuRecorder | undefined;
    let danmuCount: number = 0;

    try {
      await fsP.mkdir(dir, { recursive: true });

      const info: BiliRoomInfo = await roomInfo(room);
      const manifest: GongyanManifest = resume ? { ...resume.manifest, room: info.roomId, endedAt: undefined } : {
        version: 1, room: info.roomId, show, biliTitle: info.title, cover: info.cover || info.keyframe, startedAt: Date.now(), parts: [], danmu: DANMU_FILE,
        danmuOnly: true
      };
      const startedAt: number = manifest.startedAt;

      await writeManifest(dir, manifest);
      void noteClockSkew(dir, manifest);
      danmu = new BiliDanmuRecorder({
        roomId: info.roomId,
        file: path.join(dir, DANMU_FILE),
        startedAt,
        onCount: (count: number): void => {
          danmuCount = count;
        }
      });
      danmu.start();

      // 每 30 秒看一次房间还在不在直播；连着几次都不在就结束
      for (let offline: number = 0; !stopped && offline < OFFLINE_CHECKS;) {
        queueTaskProgress(id, undefined, `只抓弹幕（这一场不切）… 已经 ${ clock((Date.now() - startedAt) / 1_000) }，弹幕 ${ danmuCount } 条`);
        await sleep(OFFLINE_CHECK_MS);

        try {
          offline = (await roomInfo(info.roomId)).live ? 0 : offline + 1;
        } catch { /* 查不到时当作还在播 */ }
      }

      danmu.stop();

      try {
        danmuCount = fs.readFileSync(path.join(dir, DANMU_FILE), 'utf8').split('\n').filter(Boolean).length;
      } catch {
        danmuCount = 0; // 一条弹幕都没有时没有这个文件
      }

      manifest.endedAt = Date.now();
      manifest.danmuCount = danmuCount;
      await writeManifest(dir, manifest);
      queueTaskEnd(id, 'done', undefined, `弹幕 ${ danmuCount } 条（没录视频；想切这一场，在「公演排期」里用口袋48 的录播补）`);
    } catch (err) {
      danmu?.stop();
      console.error('B 站公演弹幕抓取失败', err);
      queueTaskEnd(id, 'error', err instanceof Error ? err.message : String(err));
    } finally {
      running.delete(show.liveId);
    }
  })();
}
