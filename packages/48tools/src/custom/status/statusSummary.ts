import type { LoginHealth } from './loginHealth';
import type { TaskStatus } from './taskRegistry';
import type { ServerHealth } from '../server/serverHealth';
import type { ProxyState } from '../pocket48Api/apiErrorText';

/**
 * 把各处的状态合成「状态面板」上的几行，再算出一个总的结论（侧边栏底部的那个点）。
 * 只算，不取数据，不碰界面：数据由 ./StatusPanel 从各个 store 读出来传进来。
 *
 * 四种程度：ok 正常；warn 有点问题但还在工作（偶尔一次没拉成、某项功能这把密钥用不了）；
 * error 用户不处理就一直坏着（登录失效、代理没起来、密钥不对、连着失败好几次）；off 没在用（没配置、设置里关了），不算问题。
 */
export type StatusLevel = 'ok' | 'warn' | 'error' | 'off';

export interface StatusRow {
  key: string;
  title: string;
  level: StatusLevel;
  text: string;
  hint?: string;                    // 第二行：怎么办、上次失败的原因
  action?: 'login' | 'settings';    // 这一行后面给一个按钮
}

export interface PackInfo {
  state: 'off' | 'builtin' | 'verified' | 'rejected';
  version?: string;
  expired?: boolean;
  checkedAt?: number;
  message?: string;
}

export interface StatusInput {
  login: LoginHealth;
  proxy: ProxyState | undefined;
  serverConfigured: boolean;
  server: ServerHealth;
  pack: PackInfo;
  tasks: Array<TaskStatus>;
  grabbing: boolean;  // 自动抓取现在是不是开着
  now: number;
}

export interface StatusSummary {
  level: StatusLevel;
  headline: string;        // 面板最上面的一句话
  short: string;           // 侧边栏状态行上的几个字（放不下长的）
  basics: Array<StatusRow>; // 登录、代理、服务器、个性化设置
  tasks: Array<StatusRow>;  // 后台任务
}

const FAILURES_TO_ERROR: number = 3; // 连着失败这么多次才算「坏了」，一两次当成网络抖动
const STALE_TIMES: number = 4;       // 超过这么多个周期没跑：定时器可能停了

const AREA_NAMES: Record<string, string> = {
  presence: '在线状态',
  events: '上下线记录',
  list: '关注名单',
  lists: '关注名单',
  live: '直播间进出',
  members: '成员名单',
  pack: '个性化设置',
  opinion: '舆情监测'
};

/* 多久以前 */
export function agoText(at: number | undefined, now: number): string {
  if (!at) return '还没有过';

  const seconds: number = Math.max(0, Math.round((now - at) / 1_000));

  if (seconds < 60) return '刚刚';

  if (seconds < 3_600) return `${ Math.floor(seconds / 60) } 分钟前`;

  if (seconds < 86_400) return `${ Math.floor(seconds / 3_600) } 小时前`;

  return `${ Math.floor(seconds / 86_400) } 天前`;
}

function loginRow(login: LoginHealth, now: number): StatusRow {
  const base: { key: string; title: string } = { key: 'login', title: '口袋48 登录' };

  switch (login.state) {
    case 'expired':
      return {
        ...base,
        level: 'error',
        text: `已失效（${ agoText(login.expiredAt, now) }发现）`,
        hint: '多半是在别的设备上重新登录过。房间消息、未读数、录播列表现在拿不到新内容，重新登录后恢复。',
        action: 'login'
      };

    case 'ok':
      return { ...base, level: 'ok', text: `有效（${ agoText(login.okAt, now) }确认）` };

    case 'none':
      return { ...base, level: 'warn', text: '还没有登录', hint: '房间消息、房间电台这些功能要登录以后才能用。', action: 'login' };

    default:
      return { ...base, level: 'off', text: '还没有验证过', hint: '下一次取房间消息时会顺便确认。' };
  }
}

function proxyRow(proxy: ProxyState | undefined): StatusRow {
  const base: { key: string; title: string } = { key: 'proxy', title: '口袋48 代理' };

  if (proxy === 'ok') return { ...base, level: 'ok', text: '运行中' };

  if (proxy === 'down') {
    return { ...base, level: 'error', text: '没有在运行（连不上代理端口）', hint: '重启 48tools；还不行就看 local/xray/xray.log。', action: 'settings' };
  }

  return { ...base, level: 'off', text: proxy === 'direct' ? '没有配置，直连' : '检查中' };
}

function serverRow(configured: boolean, server: ServerHealth, now: number): StatusRow {
  const base: { key: string; title: string } = { key: 'server', title: '服务器' };

  if (!configured) return { ...base, level: 'off', text: '没有配置', hint: '在线状态、舆情监测、多台设备之间的同步都要它。' };

  if (server.link === 'unauthorized') {
    return { ...base, level: 'error', text: server.lastError ?? '密钥不对', hint: '换上这台设备新的密钥（local/pocket48.json 的 serverKey），再重启。' };
  }

  if (server.link === 'unreachable') {
    return { ...base, level: 'error', text: `连不上（上次连上：${ agoText(server.lastOkAt, now) }）`, hint: server.lastError };
  }

  if (server.link === 'unknown') return { ...base, level: 'off', text: '还没有连过' };

  if (server.denied.length > 0) {
    const names: string = server.denied.map((area: string): string => AREA_NAMES[area] ?? area).join('、');

    return { ...base, level: 'warn', text: '已连上', hint: `这台设备的密钥用不了：${ names }。` };
  }

  return { ...base, level: 'ok', text: `已连上（${ agoText(server.lastOkAt, now) }）` };
}

function packRow(configured: boolean, pack: PackInfo, now: number): StatusRow {
  const base: { key: string; title: string } = { key: 'pack', title: '个性化设置' };

  if (pack.state === 'off') return { ...base, level: 'off', text: '没有开同步，用的是程序自带的' };

  if (pack.state === 'rejected') return { ...base, level: 'error', text: '没有通过校验，用的是程序自带的', hint: pack.message };

  if (pack.state === 'builtin') {
    return { ...base, level: configured && pack.message ? 'warn' : 'off', text: '还没有同步到，用的是程序自带的', hint: pack.message };
  }

  if (pack.expired) return { ...base, level: 'warn', text: `版本 ${ pack.version ?? '' } 已经过期`, hint: '在开发电脑上重新发布一次内容包。' };

  if (pack.message) return { ...base, level: 'warn', text: `版本 ${ pack.version ?? '' }（这次没同步成，接着用上次的）`, hint: pack.message };

  return { ...base, level: 'ok', text: `版本 ${ pack.version ?? '' }（${ agoText(pack.checkedAt, now) }看过）` };
}

function taskRow(task: TaskStatus, input: StatusInput): StatusRow {
  const base: { key: string; title: string } = { key: task.key, title: task.every ? `${ task.title }（${ task.every }）` : task.title };

  if (task.key === 'autoGrab' && !input.grabbing) return { ...base, level: 'off', text: '没有开' };

  if (task.group === 'server' && !input.serverConfigured) return { ...base, level: 'off', text: '没有配置服务器' };

  if (task.state === 'off') return { ...base, level: 'off', text: task.note ?? '没有在跑' };

  if (task.state === 'waiting') return { ...base, level: 'off', text: '启动后还没有跑过' };

  // 靠登录的任务：登录失效时接口不报错、只是没有内容，任务自己看不出来
  if (task.group === 'pocket48' && input.login.state === 'expired') {
    return { ...base, level: 'error', text: '登录失效，拿不到新内容' };
  }

  if (task.state === 'error') {
    return {
      ...base,
      level: task.failures >= FAILURES_TO_ERROR ? 'error' : 'warn',
      text: task.failures > 1 ? `连着 ${ task.failures } 次没成（上次成功：${ agoText(task.lastOkAt, input.now) }）` : `这一次没成（上次成功：${ agoText(task.lastOkAt, input.now) }）`,
      hint: task.lastError
    };
  }

  if (task.everyMs && task.lastRunAt && input.now - task.lastRunAt > task.everyMs * STALE_TIMES) {
    return { ...base, level: 'warn', text: `${ agoText(task.lastRunAt, input.now) }以后就没有再跑`, hint: '可能是电脑睡眠过；一直这样的话重启 48tools。' };
  }

  return { ...base, level: 'ok', text: `${ agoText(task.lastOkAt, input.now) }${ task.note ? `，${ task.note }` : '' }` };
}

const RANK: Record<StatusLevel, number> = { off: 0, ok: 1, warn: 2, error: 3 };

export function summarize(input: StatusInput): StatusSummary {
  const basics: Array<StatusRow> = [
    loginRow(input.login, input.now),
    proxyRow(input.proxy),
    serverRow(input.serverConfigured, input.server, input.now),
    packRow(input.serverConfigured, input.pack, input.now)
  ];
  const tasks: Array<StatusRow> = input.tasks.map((task: TaskStatus): StatusRow => taskRow(task, input));
  const all: Array<StatusRow> = [...basics, ...tasks];
  const worst: StatusRow | undefined = all.reduce(
    (found: StatusRow | undefined, row: StatusRow): StatusRow | undefined => (RANK[row.level] > RANK[found?.level ?? 'ok'] ? row : found), undefined);
  const problems: number = all.filter((row: StatusRow): boolean => row.level === 'warn' || row.level === 'error').length;

  if (!worst) return { level: 'ok', headline: '一切正常', short: '运行正常', basics, tasks };

  return {
    level: worst.level,
    short: `${ worst.title.replace(/（.*）$/, '') }${ worst.level === 'error' ? '有问题' : '要留意' }`,
    headline: problems > 1 ? `${ worst.title.replace(/（.*）$/, '') }${ worst.level === 'error' ? '有问题' : '要留意' }，另有 ${ problems - 1 } 项` : `${ worst.title.replace(/（.*）$/, '') }：${ worst.text }`,
    basics,
    tasks
  };
}
