/**
 * 状态面板背后的几块：后台任务登记表、口袋48 登录有没有效、服务器连得怎么样、合成面板上的每一行。
 * 都是纯逻辑，不连任何真实的服务；token 都是编的。
 */
import { defineTask, getTasks, resetTasksForTest, taskFailed, taskOff, taskOk, trackTask, type TaskStatus } from './taskRegistry';
import {
  getLoginHealth, isLoginExpiredBody, notePocket48Response, resetLoginHealthForTest, setLoginTokenReader
} from './loginHealth';
import { getServerHealth, noteServerResult, resetServerHealthForTest, serverArea } from '../server/serverHealth';
import { agoText, summarize, type StatusInput, type StatusRow, type StatusSummary } from './statusSummary';

const T0: number = Date.UTC(2026, 11, 4, 4, 0, 0);

function task(key: string): TaskStatus {
  return getTasks().find((item: TaskStatus): boolean => item.key === key)!;
}

describe('taskRegistry', function(): void {
  beforeEach(resetTasksForTest);

  test('登记以后是「还没跑过」，成功、失败各记一笔', function(): void {
    defineTask({ key: 'unread', title: '房间新消息', every: '每 2 分钟' });
    expect(task('unread')).toMatchObject({ state: 'waiting', failures: 0 });

    taskOk('unread', '12 个房间', T0);
    expect(task('unread')).toMatchObject({ state: 'ok', lastOkAt: T0, lastRunAt: T0, note: '12 个房间' });

    taskFailed('unread', new Error('连不上'), T0 + 1_000);
    taskFailed('unread', '还是连不上', T0 + 2_000);
    expect(task('unread')).toMatchObject({ state: 'error', failures: 2, lastError: '还是连不上', lastOkAt: T0, lastRunAt: T0 + 2_000 });

    taskOk('unread', undefined, T0 + 3_000);
    expect(task('unread')).toMatchObject({ state: 'ok', failures: 0, lastError: undefined });
  });

  test('没在跑不算失败；重复登记不清掉已经记下的结果', function(): void {
    defineTask({ key: 'pack', title: '同步' });
    taskFailed('pack', 'x', T0);
    taskOff('pack', '没有配置');
    expect(task('pack')).toMatchObject({ state: 'off', note: '没有配置', failures: 0 });

    taskOk('pack', undefined, T0);
    defineTask({ key: 'pack', title: '个性化设置同步' });
    expect(task('pack')).toMatchObject({ state: 'ok', title: '个性化设置同步', lastOkAt: T0 });
  });

  test('trackTask：成功记成功（返回的文字当说明），抛错记失败并且照样抛出去', async function(): Promise<void> {
    defineTask({ key: 'grab', title: '自动抓取' });
    await expect(trackTask('grab', (): Promise<string> => Promise.resolve('盯着 3 个成员'))).resolves.toBe('盯着 3 个成员');
    expect(task('grab')).toMatchObject({ state: 'ok', note: '盯着 3 个成员' });

    await expect(trackTask('grab', (): Promise<void> => Promise.reject(new Error('接口返回 403')))).rejects.toThrow('403');
    expect(task('grab')).toMatchObject({ state: 'error', lastError: '接口返回 403', failures: 1 });
  });
});

describe('loginHealth', function(): void {
  let token: string | undefined;

  beforeEach(function(): void {
    token = 'token-a';
    setLoginTokenReader((): string | undefined => token);
    resetLoginHealthForTest();
  });

  test('没有 token 是没登录；有 token 还没请求过是「没验证过」', function(): void {
    expect(getLoginHealth().state).toBe('unknown');
    token = undefined;
    notePocket48Response('token-a', { status: 200, success: true }, T0); // 触发重新算
    expect(getLoginHealth().state).toBe('none');
  });

  test('401004 是登录失效；别的错误说明不了什么', function(): void {
    expect(isLoginExpiredBody({ status: 401004, success: false, message: '非法授权' })).toBe(true);
    expect(isLoginExpiredBody({ status: 500, success: false })).toBe(false);
    expect(isLoginExpiredBody({ status: 200, success: true, content: {} })).toBe(false);
    expect(isLoginExpiredBody('401004')).toBe(false);

    notePocket48Response('token-a', { status: 200, success: true }, T0);
    expect(getLoginHealth()).toMatchObject({ state: 'ok', okAt: T0 });

    notePocket48Response('token-a', { status: 500, success: false, message: '参数不对' }, T0 + 1);
    expect(getLoginHealth().state).toBe('ok');

    notePocket48Response('token-a', { status: 401004, success: false, message: '非法授权' }, T0 + 2);
    expect(getLoginHealth()).toMatchObject({ state: 'expired', expiredAt: T0 + 2, message: '非法授权' });

    // 之后每一次请求都会再说一遍失效：发现的时间不变
    notePocket48Response('token-a', { status: 401004, success: false }, T0 + 9);
    expect(getLoginHealth().expiredAt).toBe(T0 + 2);
  });

  test('重新登录以后 token 变了：旧 token 的「已失效」不算数，旧请求晚回来也不算', function(): void {
    notePocket48Response('token-a', { status: 401004, success: false }, T0);
    expect(getLoginHealth().state).toBe('expired');

    token = 'token-b';
    notePocket48Response('token-b', { status: 200, success: true }, T0 + 5);
    expect(getLoginHealth()).toMatchObject({ state: 'ok', okAt: T0 + 5 });

    notePocket48Response('token-a', { status: 401004, success: false }, T0 + 6);
    expect(getLoginHealth().state).toBe('ok');
  });
});

describe('serverHealth', function(): void {
  beforeEach(resetServerHealthForTest);

  test('接口属于哪一项功能', function(): void {
    expect(serverArea('/opinion/voices?cursor=1')).toBe('opinion');
    expect(serverArea('/presence?userId=1')).toBe('presence');
    expect(serverArea('/pack/manifest')).toBe('pack');
  });

  test('连不上、密钥不对、单项没有权限分开记', function(): void {
    noteServerResult('/presence', 200, undefined, T0);
    expect(getServerHealth()).toMatchObject({ link: 'ok', lastOkAt: T0, denied: [] });

    noteServerResult('/opinion/incidents', 403, '{"error":"forbidden"}', T0 + 1);
    expect(getServerHealth()).toMatchObject({ link: 'ok', denied: ['opinion'] });

    noteServerResult('/opinion/health', 200, undefined, T0 + 2); // 权限给上了
    expect(getServerHealth().denied).toEqual([]);

    noteServerResult('/presence', undefined, 'connect ETIMEDOUT', T0 + 3);
    expect(getServerHealth()).toMatchObject({ link: 'unreachable', lastError: 'connect ETIMEDOUT', lastOkAt: T0 + 2 });

    noteServerResult('/presence', 502, '<html>', T0 + 4);
    expect(getServerHealth()).toMatchObject({ link: 'unreachable', lastError: '服务器返回 502' });

    noteServerResult('/presence', 401, '{"error":"unauthorized"}', T0 + 5);
    expect(getServerHealth()).toMatchObject({ link: 'unauthorized', lastError: '密钥不对' });

    noteServerResult('/presence', 403, '{"error":"expired","expiresAt":1}', T0 + 6);
    expect(getServerHealth().lastError).toBe('这台设备的密钥过期了');
  });
});

describe('statusSummary', function(): void {
  function input(patch: Partial<StatusInput> = {}): StatusInput {
    return {
      login: { state: 'ok', okAt: T0 - 60_000 },
      proxy: 'ok',
      serverConfigured: true,
      server: { link: 'ok', lastOkAt: T0 - 30_000, denied: [] },
      pack: { state: 'verified', version: '2026.12.04', checkedAt: T0 - 120_000 },
      tasks: [],
      grabbing: true,
      now: T0,
      ...patch
    };
  }

  function row(summary: StatusSummary, key: string): StatusRow {
    return [...summary.basics, ...summary.tasks].find((item: StatusRow): boolean => item.key === key)!;
  }

  const unread: TaskStatus = { key: 'unread', title: '房间新消息', every: '每 2 分钟', everyMs: 120_000, group: 'pocket48', state: 'ok', lastOkAt: T0 - 60_000, lastRunAt: T0 - 60_000, note: '12 个房间', failures: 0 };

  test('多久以前', function(): void {
    expect(agoText(T0 - 5_000, T0)).toBe('刚刚');
    expect(agoText(T0 - 180_000, T0)).toBe('3 分钟前');
    expect(agoText(T0 - (5 * 3_600_000), T0)).toBe('5 小时前');
    expect(agoText(undefined, T0)).toBe('还没有过');
  });

  test('都好的时候', function(): void {
    const summary: StatusSummary = summarize(input({ tasks: [unread] }));

    expect(summary).toMatchObject({ level: 'ok', headline: '一切正常', short: '运行正常' });
    expect(row(summary, 'unread')).toMatchObject({ level: 'ok', text: '1 分钟前，12 个房间', title: '房间新消息（每 2 分钟）' });
  });

  test('登录失效：登录那一行报错并给「去登录」，靠登录的任务也标出来（它们自己看不出来）', function(): void {
    const summary: StatusSummary = summarize(input({ login: { state: 'expired', expiredAt: T0 - 600_000 }, tasks: [unread] }));

    expect(summary.level).toBe('error');
    expect(row(summary, 'login')).toMatchObject({ level: 'error', action: 'login', text: '已失效（10 分钟前发现）' });
    expect(row(summary, 'unread')).toMatchObject({ level: 'error', text: '登录失效，拿不到新内容' });
    expect(summary.headline).toBe('口袋48 登录有问题，另有 1 项');
    expect(summary.short).toBe('口袋48 登录有问题');
  });

  test('任务偶尔一次没成只是提醒，连着三次才算坏了；很久没跑也提醒', function(): void {
    const once: TaskStatus = { ...unread, state: 'error', failures: 1, lastError: '连服务器超时' };

    expect(row(summarize(input({ tasks: [once] })), 'unread')).toMatchObject({ level: 'warn', hint: '连服务器超时' });
    expect(row(summarize(input({ tasks: [{ ...once, failures: 3 }] })), 'unread').level).toBe('error');

    const stale: TaskStatus = { ...unread, lastRunAt: T0 - (20 * 60_000), lastOkAt: T0 - (20 * 60_000) };

    expect(row(summarize(input({ tasks: [stale] })), 'unread')).toMatchObject({ level: 'warn', text: '20 分钟前以后就没有再跑' });
  });

  test('没配置服务器、没开自动抓取：灰色，不算问题', function(): void {
    const presence: TaskStatus = { key: 'presence', title: '成员在线状态', group: 'server', state: 'off', note: '没有配置服务器', failures: 0 };
    const grab: TaskStatus = { key: 'autoGrab', title: '自动抓取', group: 'local', state: 'ok', lastOkAt: T0, lastRunAt: T0, failures: 0 };
    const summary: StatusSummary = summarize(input({
      serverConfigured: false, server: { link: 'unknown', denied: [] }, pack: { state: 'off' }, proxy: 'direct', tasks: [presence, grab], grabbing: false
    }));

    expect(summary.level).toBe('ok');
    expect(row(summary, 'server')).toMatchObject({ level: 'off', text: '没有配置' });
    expect(row(summary, 'autoGrab')).toMatchObject({ level: 'off', text: '没有开' });
    expect(row(summary, 'presence').level).toBe('off');
  });

  test('服务器：连不上和密钥不对是错误；只有某一项用不了是提醒，写明是哪一项', function(): void {
    expect(row(summarize(input({ server: { link: 'unreachable', lastOkAt: T0 - 3_600_000, lastError: 'ETIMEDOUT', denied: [] } })), 'server'))
      .toMatchObject({ level: 'error', text: '连不上（上次连上：1 小时前）', hint: 'ETIMEDOUT' });
    expect(row(summarize(input({ server: { link: 'unauthorized', lastError: '这台设备的密钥过期了', denied: [] } })), 'server'))
      .toMatchObject({ level: 'error', text: '这台设备的密钥过期了' });
    expect(row(summarize(input({ server: { link: 'ok', lastOkAt: T0, denied: ['opinion', 'live'] } })), 'server'))
      .toMatchObject({ level: 'warn', hint: '这台设备的密钥用不了：舆情监测、直播间进出。' });
  });

  test('代理没起来、内容包没通过校验', function(): void {
    const summary: StatusSummary = summarize(input({ proxy: 'down', pack: { state: 'rejected', message: '签名不对' } }));

    expect(row(summary, 'proxy')).toMatchObject({ level: 'error', action: 'settings' });
    expect(row(summary, 'pack')).toMatchObject({ level: 'error', hint: '签名不对' });
  });
});
