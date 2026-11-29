import * as fs from 'node:fs';
import { promises as fsP } from 'node:fs';
import * as path from 'node:path';
import { requestLiveOne, requestDownloadFile, type LiveOne, type LiveOnePlayStreams } from '@48tools-api/48';
import { beijingDate } from '../time/timeZone';
import { getMemberDirectory, loadMemberDirectory } from '../room/memberDirectory';
import { safeFileName } from '../highlight/highlightTime';
import { mediaDuration } from '../highlight/highlightFfmpeg';
import { membersPrompt } from '../highlight/highlightMembers';
import type { RecordedPart } from '../highlight/highlightStage';
import { DOWNLOAD_END, type HighlightJob, type HighlightProgress, type PreparedSource } from '../highlight/highlightPipeline';
import { enqueueHighlight, highlightUnavailable, isHighlightQueued, downloadStream } from '../highlight/highlightTask';
import { pickKey } from '../highlight/highlightShow';
import { showTeam, showNameOf, type ShowTeam } from './gongyanSchedule';
import { MANIFEST, findRecordingDir, recordingFolderName, recordingHasVideo } from './gongyanFiles';
import { gongyanBaseDir } from './gongyanWatcher';
import { stageJobOf } from './gongyanHighlight';
import { prepareGongyanSource } from './gongyanSource';
import { measureClockSkew } from './biliApi';
import { replayParts, replayManifestParts } from './replayTimeline';
import type { GongyanManifest } from './gongyanRecorder';

/**
 * 用口袋48 的公演录播做公演切片（「公演排期」页的「补切」、「公演录播」页每一行的「公演切片」）。
 * B 站直播当时没录视频的场次用它补：不在要切的场次里（只抓了弹幕）、程序当时没开、录像删掉了。
 *   - B 站抓过这一场的弹幕（文件夹里有 danmu.lrc）：弹幕照样用。录播分片的文件名里有每一片的时间，按它把弹幕对到录播上（./replayTimeline）
 *   - 没抓过弹幕：成片右边没有弹幕；失误的起止找不到弹幕的反应，用模型给的时间前后多留一些
 * 下载和别的录播下载排队（一次只下一场），进度在下载队列里；下好的 mp4 和 manifest.json 放在「B站公演」下这场的文件夹里，
 * 和 B 站录的一样，重切时直接用。B 站录过这场的视频（文件夹里有）就不再下载，直接用录好的。
 * 接入点：./GongyanPage、pages/48/Live48/InVideo/InVideo.tsx。
 */
export interface StageReplayShow {
  liveId: string;
  title: string;      // 《48Hz》公演
  subTitle: string;   // TEAM SII 剧场公演
  stime: string;      // 开始时间（毫秒）
  teamList?: Array<ShowTeam>;
}

/* 这场是哪个队的（SNH48 SII、NII、HII、X）；「公演录播」页只给认得出队的场次放「公演切片」按钮 */
export function stageReplayTeam(show: Pick<StageReplayShow, 'title' | 'subTitle' | 'teamList'>): string | undefined {
  return showTeam(show);
}

/* 公演录播的地址：清晰度最高的那个（列表里最后一个有地址的） */
async function replayUrl(liveId: string): Promise<string> {
  const res: LiveOne = await requestLiveOne(liveId);
  const streams: Array<LiveOnePlayStreams> = (res?.content?.playStreams ?? []).filter((item: LiveOnePlayStreams): boolean => Boolean(item.streamPath));
  const url: string | undefined = streams.at(-1)?.streamPath;

  if (!url) throw new Error('这场公演没有录播地址（可能还没生成）');

  return url;
}

/**
 * 开始用口袋48 的公演录播做切片（加到切片队列里，先下载再切）
 * @param { StageReplayShow } show - 公演列表里的一行
 * @return { string | undefined } 不能开始时返回原因
 */
export function startStageReplayHighlight(show: StageReplayShow): string | undefined {
  const team: string = showTeam(show) ?? ''; // 没有队的（主题公演、新生公演）也能切

  if (isHighlightQueued(show.liveId) || isHighlightQueued(pickKey(show))) return '这场公演已经在找爆点或者切片了，进度在下载队列里';

  const unavailable: string | undefined = highlightUnavailable();

  if (unavailable) return unavailable;

  const baseDir: string | undefined = gongyanBaseDir();

  if (!baseDir) return '还没有设置保存位置（设置 → 保存位置）';

  const recorded: { dir: string; manifest: GongyanManifest } | undefined = findRecordingDir(baseDir, show.liveId);
  const day: string = beijingDate(Number(show.stime));
  const dir: string = recorded?.dir ?? path.join(baseDir, recordingFolderName({ day, team, title: show.title }));
  const manifest: GongyanManifest = recorded?.manifest ?? {
    version: 1,
    room: 0,
    show: { liveId: show.liveId, title: show.title, subTitle: show.subTitle, team, day },
    biliTitle: '口袋48公演录播（没有弹幕）',
    cover: '',
    startedAt: Number(show.stime),
    endedAt: Number(show.stime), // 写上结束时间：程序重启时不会当成没录完的场次去接着录
    parts: [],
    danmu: 'danmu.lrc',          // 没有这个文件：B 站没抓过这一场的弹幕
    danmuCount: 0
  };
  const job: HighlightJob = stageJobOf(manifest, dir);

  enqueueHighlight({
    key: show.liveId,
    title: ['公演', team, showNameOf(show.title)].filter(Boolean).join(' '),
    job,
    async prepare(signal: AbortSignal, report: (progress: HighlightProgress) => void): Promise<PreparedSource> {
      await loadMemberDirectory();
      job.members = membersPrompt(getMemberDirectory().members, '') || job.members;

      // 本机没有视频（没录、只抓了弹幕、录像删掉了）：先把口袋48 的公演录播下下来
      if (!recordingHasVideo(dir, manifest)) {
        const joined: string = `${ safeFileName(show.title, 80) }.mp4`;
        const output: string = path.join(dir, joined);
        const hasDanmu: boolean = fs.existsSync(path.join(dir, manifest.danmu));

        await fsP.mkdir(dir, { recursive: true });
        report({ percent: 0, detail: '取公演录播的地址…' });

        const url: string = await replayUrl(show.liveId);
        let timeline: Array<RecordedPart> | undefined;

        if (hasDanmu) {
          try {
            timeline = replayParts(await requestDownloadFile(url));
          } catch (err) {
            console.warn('公演录播：读不到分片的时间，弹幕对不上，这一场不显示弹幕', err);
          }

          // 以前的记录里没记时钟差多少：现在量一次（时钟一般不会一下子变很多）
          if (timeline && manifest.clockSkew === undefined) manifest.clockSkew = await measureClockSkew();
        }

        await downloadStream(url, output, (percent: number, detail: string): void => {
          report({ percent: (percent / 100) * DOWNLOAD_END, detail });
        }, signal, path.join(job.workDir, 'replay'));

        const duration: number = await mediaDuration(job.ffmpeg, output, signal);
        const aligned: boolean = Boolean(timeline) && manifest.clockSkew !== undefined;

        manifest.parts = replayManifestParts(joined, duration, Number(show.stime), timeline, manifest.clockSkew, hasDanmu);
        manifest.joined = joined;
        manifest.replay = true;
        delete manifest.danmuOnly;
        manifest.endedAt ??= Date.now();
        await fsP.writeFile(path.join(dir, MANIFEST), JSON.stringify(manifest, null, 2), { encoding: 'utf8' });
        report({
          percent: DOWNLOAD_END,
          detail: aligned ? '公演录播下好了，配上 B 站抓的弹幕' : (hasDanmu ? '公演录播下好了（弹幕对不上时间，这一场不显示弹幕）' : '公演录播下好了（这一场没有弹幕）')
        });
      }

      // 和 B 站录的一样：按 manifest.json 里每一段的时间把弹幕对上
      return prepareGongyanSource({ ffmpeg: job.ffmpeg, dir, manifest, workDir: job.workDir, onProgress: report, progressEnd: DOWNLOAD_END, signal });
    },
    retry: (): unknown => startStageReplayHighlight(show)
  });

  return undefined;
}
