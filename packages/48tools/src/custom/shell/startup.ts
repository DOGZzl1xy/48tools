import * as process from 'node:process';
import type { MessageInstance } from 'antd/es/message/interface';
import { getPocket48Token } from '../../utils/snh48';
import { defineTask, taskOff, taskOk, taskFailed, type TaskInfo } from '../status/taskRegistry';
import { setLoginTokenReader, notePocket48Response } from '../status/loginHealth';
import { getServerConfig } from '../server/serverClient';
import { noteServerResult } from '../server/serverHealth';
import { startUnreadWatcher } from '../room/unreadWatcher';
import { startPresenceWatcher } from '../room/presenceWatcher';
import { startOpinionWatcher } from '../opinion/opinionWatcher';
import { startServerVoiceWatcher } from '../transcribe/serverVoiceWatcher';
import { startPackSync } from '../sync/packSync';
import { startRecapWatcher } from '../recap/recapTask';
import { startGongyanWatcher } from '../bilibili/gongyanWatcher';
import { autoStartAutoGrab } from '../live/autoGrabRunner';
import { resumeReplayGrabs } from '../live/replayGrab';
import { purgeOldAudio } from '../transcribe/transcriptCache';
import { refreshCapabilities } from '../capability/capabilityStore';

/**
 * 程序启动后在后台一直跑的事，全在这里启动、全在这里登记（以前散在 AppShell 的十来个 useEffect 里）。
 * 加一个新的后台任务：在 TASKS 里登记一行，在 startBackgroundWork 里启动它，
 * 它自己每一轮跑完调 taskOk / taskFailed（见 ../status/taskRegistry），状态面板上就有它了。
 *
 * group 说的是它靠什么：pocket48 靠口袋48 的登录；server 靠自己的服务器（没配置时显示成「没在用」）；local 只在本机。
 * 接入点：./AppShell 挂载后调一次 startBackgroundWork。
 */
const TASKS: Array<TaskInfo> = [
  { key: 'unread', title: '房间新消息', every: '每 2 分钟', everyMs: 120_000, group: 'pocket48' },
  { key: 'autoGrab', title: '自动抓取', group: 'local' },
  { key: 'gongyan', title: '公演开播检查', every: '每分钟', everyMs: 60_000, group: 'local' },
  { key: 'presence', title: '成员在线状态', every: '每 25 秒', everyMs: 25_000, group: 'server' },
  { key: 'live', title: '直播间进出记录', every: '每 30 秒', everyMs: 30_000, group: 'server' },
  { key: 'opinion', title: '舆情监测', every: '每 30 分钟', everyMs: 30 * 60_000, group: 'server' },
  { key: 'serverVoice', title: '服务器转好的语音文字', every: '每 30 分钟', everyMs: 30 * 60_000, group: 'server' },
  { key: 'recap', title: '公演日速报备料', every: '每 10 分钟', everyMs: 10 * 60_000, group: 'server' },
  { key: 'pack', title: '个性化设置同步', every: '每 10 分钟', everyMs: 10 * 60_000, group: 'server' }
];

const CAPABILITY_DELAY: number = 2_000;   // 本机能力：在自动抓取开始之前探好（切片开始前要看）
const STARTUP_DELAY: number = 6_000;      // 启动后等几秒再开始自动抓取（等登录状态、代理、数据库准备好）
const AUDIO_PURGE_DELAY: number = 30_000;
let started: boolean = false;             // 只启动一次（开发模式下组件会挂载两次）

export function startBackgroundWork(messageApi: MessageInstance): void {
  if (started) return;

  started = true;

  for (const task of TASKS) defineTask(task);

  if (!getServerConfig()) {
    for (const task of TASKS) task.group === 'server' && taskOff(task.key, '没有配置服务器');
  }

  // 口袋48 的登录还有没有效：请求那一层发现失效时要知道现在用的是哪个 token（../status/loginHealth）
  setLoginTokenReader(getPocket48Token);

  // 检查脚本用（只有 TEST=true 启动时才有）：不用真的让登录失效、让服务器断开，就能看提示和状态面板的样子
  if (process.env.TEST === 'true') {
    Object.assign(globalThis, { __statusTest: { setLoginTokenReader, notePocket48Response, noteServerResult, taskOk, taskFailed, taskOff } });
  }

  // 马上开始的
  startUnreadWatcher();        // 关注成员的房间有没有新消息（custom/room）
  startPresenceWatcher();      // 成员在线状态、直播间进出（custom/room）
  startOpinionWatcher();       // 舆情监测（custom/opinion）：「舆情监测」上显示还没看的提醒有几件
  startServerVoiceWatcher();   // 服务器转好的语音文字（custom/transcribe）：存进语音转文字的缓存
  startPackSync();             // 个性化设置同步（custom/sync）：先装上本机存的那一版，再看服务器上有没有新的
  startRecapWatcher();         // 公演日速报（custom/recap）：公演切片做完、过了次日 8:00 自动备料

  // 等几秒再开始的
  window.setTimeout(refreshCapabilities, CAPABILITY_DELAY); // 本机有什么：ffmpeg 的滤镜、显卡编码、agy（custom/capability）
  window.setTimeout((): unknown => autoStartAutoGrab(messageApi), STARTUP_DELAY); // 自动抓取（设置里可以关）
  window.setTimeout(resumeReplayGrabs, STARTUP_DELAY);    // 自动抓取：上次没做完的（等录播、下载、切片）接着做
  window.setTimeout(startGongyanWatcher, STARTUP_DELAY);  // B 站公演自动录制并切片（custom/bilibili）
  window.setTimeout(purgeOldAudio, AUDIO_PURGE_DELAY);    // 清理 6 个月以前存下来的语音文件
}
