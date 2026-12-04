import { requestHomeownerMessage, type HomeMessageResult, type CustomMessageV2 } from '@48tools-api/48';
import { getPocket48Token } from '../../utils/snh48';
import { sleep } from '../common/util';
import { getRoomState, syncNewest, toItems, ensureChannel, repairFollowAvatars, type RoomMember, type RoomMessageItem } from './roomStore';
import { noteMessages, getViewing, getSeen, handleWindowFocus } from './unreadStore';
import { taskOk, taskFailed, taskOff } from '../status/taskRegistry';

/**
 * 在后台定时检查关注的成员有没有发新消息，结果交给 ./unreadStore 算未读数。
 * 程序开着就一直检查，不需要停在「房间消息」页面：
 *   - 正在看的房间不用管，页面自己每分钟会取一次
 *   - 这次运行里打开过的房间：直接把新消息补进去（顺便存进本地缓存），点进去时已经是最新的
 *   - 没打开过的房间：只取最新的一两批（每批 50 条）来数未读，不写缓存
 * 每个关注的成员每 2 分钟发 1 个请求，成员之间隔一小会儿，不会一下子发出一大堆。
 * 每一轮开始时顺便把关注列表里的口袋头像换成公式照（首页也显示这些头像，不用等打开「房间消息」；每人每次运行最多问成功一次）。
 * 接入点：custom/shell/AppShell.tsx 启动时调用 startUnreadWatcher。
 */
const CHECK_INTERVAL: number = 120_000;
const FIRST_CHECK_DELAY: number = 4_000;
const GAP_BETWEEN_MEMBERS: number = 400;
const PROBE_PAGES: number = 2;     // 没打开过的房间最多看几批
const UNREAD_AT_LEAST: number = 100; // 看完这几批还没接上「看到哪了」，就显示成 99+

const TASK: string = 'unread';

let started: boolean = false;
let checking: boolean = false;

/* 没打开过的房间：取最新的一两批，数一数有多少条比「看到哪了」新 */
async function probe(member: RoomMember): Promise<void> {
  let channel: { serverId: number; channelId: number };

  // 和进房间时找的是同一个地方（口袋的聊天频道表优先，见 ./roomChannels），这样气泡数的和点进去看到的是同一个频道
  try {
    channel = await ensureChannel(member);
  } catch {
    return; // 没查到房间：下一轮再试
  }

  const seen: number | undefined = getSeen(member.ownerId);
  const times: Array<number> = [];
  let nextTime: number = 0;
  let connected: boolean = false;

  for (let i: number = 0; i < PROBE_PAGES; i++) {
    const res: HomeMessageResult | undefined = await requestHomeownerMessage(channel.channelId, channel.serverId, nextTime);

    if (!res?.content) return;

    const messages: Array<CustomMessageV2> = res.content.message ?? [];
    const oldest: number = messages.reduce((min: number, raw: CustomMessageV2): number => Math.min(min, raw.msgTime), Infinity);

    // 和房间里显示的一样：只数成员发的、会显示出来的消息
    times.push(...toItems(messages).map((item: RoomMessageItem): number => item.raw.msgTime));

    if (seen === undefined || messages.length === 0 || oldest <= seen || !res.content.nextTime || res.content.nextTime === nextTime) {
      connected = true;
      break;
    }

    nextTime = res.content.nextTime;
  }

  noteMessages(member.ownerId, times, connected ? 0 : UNREAD_AT_LEAST);
}

async function checkMember(member: RoomMember): Promise<void> {
  if (getViewing() === member.ownerId) return;

  if (getRoomState().rooms[member.ownerId]?.opened) {
    await syncNewest(member);
  } else {
    await probe(member);
  }
}

/* 把关注的成员挨个检查一遍 */
export async function checkFollowedRooms(): Promise<void> {
  if (checking) return;

  if (!getPocket48Token()) return taskOff(TASK, '还没有登录口袋48');

  repairFollowAvatars();

  const follows: Array<RoomMember> = getRoomState().follows;
  let failed: number = 0;
  let lastError: unknown;

  checking = true;

  try {
    for (const member of follows) {
      try {
        await checkMember(member);
      } catch (err) {
        failed += 1;
        lastError = err;
        console.error('检查房间新消息失败', member.name, err); // 网络不通时不打扰用户，下一轮再试
      }

      await sleep(GAP_BETWEEN_MEMBERS);
    }
  } finally {
    checking = false;
  }

  // 结果记到后台任务登记表（状态面板看得到）。登录失效时接口照常返回、只是没有内容，那个由 ../status/loginHealth 发现
  if (follows.length === 0) {
    taskOff(TASK, '还没有关注成员');
  } else if (failed === follows.length) {
    taskFailed(TASK, lastError);
  } else {
    taskOk(TASK, failed > 0 ? `${ follows.length } 个房间，其中 ${ failed } 个没查成` : `${ follows.length } 个房间`);
  }
}

export function startUnreadWatcher(): void {
  if (started) return;

  started = true;
  window.addEventListener('focus', handleWindowFocus);
  window.setTimeout(checkFollowedRooms, FIRST_CHECK_DELAY);
  window.setInterval(checkFollowedRooms, CHECK_INTERVAL);
}
