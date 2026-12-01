import { PresenceApiError } from '../room/presenceApi';
import type {
  OpinionDetail,
  OpinionHealth,
  OpinionIncident,
  OpinionListResponse,
  OpinionMessage,
  OpinionQuery,
  OpinionSegment
} from './opinionCore';
import {
  applyOpinionPage,
  enterOpinionPage,
  getOpinionState,
  leaveOpinionPage,
  resetOpinionStoreForTest,
  setOpinionDetail,
  setOpinionMinor,
  setOpinionOpen
} from './opinionStore';
import { loadOpinionDetail, pollOpinion, resetOpinionWatcherForTest, type OpinionDeps } from './opinionWatcher';

/* 测试数据里的名字、队伍、原话都是编的；接口用假的代替，不发请求 */
const HOUR: number = 3_600_000;
const T0: number = Date.UTC(2026, 10, 30, 9, 0, 0);
const NOW: number = T0 + HOUR;

function incident(id: number, patch: Partial<OpinionIncident> = {}): OpinionIncident {
  return {
    id,
    severity: 3,
    firstSeverity: 3,
    category: '粉丝关系',
    summary: `第 ${ id } 件事`,
    quote: '',
    members: [{ serverId: 2000 + id, name: `李四${ id }`, team: 'TEAM B' }],
    startAt: T0,
    startBj: '2026-11-30 17:00:00',
    lastAt: T0 + 600_000,
    lastBj: '2026-11-30 17:10:00',
    active: true,
    activeUntil: T0 + 600_000 + (12 * HOUR),
    episodes: 1,
    alertAt: T0 + 1_200_000,
    lastAlertAt: T0 + 1_200_000,
    updatedAt: T0 + 1_200_000,
    rev: id,
    updates: [],
    ...patch
  };
}

function page(incidents: Array<OpinionIncident>, cursor: number, more: boolean = false): OpinionListResponse {
  return { serverTime: NOW, cursor, more, minSeverity: 2, incidents };
}

const health: OpinionHealth = { ok: true, connected: true, today: { judged: 3, alerts: 1, deepseekCalls: 2, waiting: 0 }, activeIncidents: 1 };

/* 假的接口：按顺序给出每一次请求的回答，记下问了什么、提醒了什么 */
function fake(answers: Array<OpinionListResponse | Error>): OpinionDeps & { asked: Array<OpinionQuery>; notified: Array<Array<number>> } {
  const asked: Array<OpinionQuery> = [];
  const notified: Array<Array<number>> = [];

  return {
    asked,
    notified,
    fetchIncidents(query: OpinionQuery): Promise<OpinionListResponse> {
      const answer: OpinionListResponse | Error | undefined = answers[asked.length];

      asked.push(query);

      if (!answer) return Promise.resolve(page([], getOpinionState().cursor ?? 0));

      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    },
    fetchHealth: (): Promise<OpinionHealth> => Promise.resolve(health),
    notify(alerts: Array<OpinionIncident>): void {
      notified.push(alerts.map((item: OpinionIncident): number => item.id));
    },
    now: (): number => NOW
  };
}

beforeEach((): void => {
  resetOpinionStoreForTest();
  resetOpinionWatcherForTest();
  jest.spyOn(console, 'warn').mockImplementation((): void => undefined);
});

afterEach((): void => {
  jest.restoreAllMocks();
});

describe('拉一轮', (): void => {
  test('第一次拉最近 24 小时的：存下 cursor，到了提醒线的提醒一次', async (): Promise<void> => {
    const deps: ReturnType<typeof fake> = fake([page([incident(1), incident(2, { severity: 2, alertAt: null, lastAlertAt: null })], 2)]);

    expect(await pollOpinion(deps)).toBe(true);
    expect(deps.asked).toEqual([{ hours: 24 }]);
    expect(deps.notified).toEqual([[1]]);
    expect(getOpinionState().cursor).toBe(2);
    expect(getOpinionState().incidents.map((item: OpinionIncident): number => item.id)).toEqual([1, 2]);
    expect(getOpinionState().unread).toEqual([1]);
    expect(getOpinionState().lastOkAt).toBe(NOW);
    expect(getOpinionState().error).toBeUndefined();
    expect(getOpinionState().health).toEqual(health);
    expect(getOpinionState().polling).toBe(false);
  });

  test('之后带着 cursor 拉：延续的只更新显示，升级的才提醒', async (): Promise<void> => {
    await pollOpinion(fake([page([incident(1), incident(2)], 2)]));

    const deps: ReturnType<typeof fake> = fake([page([
      incident(1, { summary: '她又说了几句', episodes: 2, lastAt: T0 + HOUR }),
      incident(2, { summary: '闹大了', severity: 5, lastAlertAt: T0 + HOUR })
    ], 4)]);

    await pollOpinion(deps);
    expect(deps.asked).toEqual([{ cursor: 2 }]);
    expect(deps.notified).toEqual([[2]]);
    expect(getOpinionState().incidents.find((item: OpinionIncident): boolean => item.id === 1)?.summary).toBe('她又说了几句');
    expect(getOpinionState().cursor).toBe(4);
  });

  test('没有变化：不提醒，cursor 不变', async (): Promise<void> => {
    await pollOpinion(fake([page([incident(1)], 1)]));

    const deps: ReturnType<typeof fake> = fake([page([], 1)]);

    expect(await pollOpinion(deps)).toBe(true);
    expect(deps.notified).toEqual([]);
    expect(getOpinionState().cursor).toBe(1);
    expect(getOpinionState().incidents).toHaveLength(1);
  });

  test('一次拉不完：接着拉，好几页里该提醒的合成一次提醒', async (): Promise<void> => {
    const deps: ReturnType<typeof fake> = fake([page([incident(1)], 1, true), page([incident(2)], 2, true), page([incident(3)], 3)]);

    await pollOpinion(deps);
    expect(deps.asked).toEqual([{ hours: 24 }, { cursor: 1 }, { cursor: 2 }]);
    expect(deps.notified).toEqual([[1, 2, 3]]);
    expect(getOpinionState().cursor).toBe(3);
  });

  test('服务正在重启（502）：页面上看得出来，已经有的事件留着，下次从原来的地方接着拉', async (): Promise<void> => {
    await pollOpinion(fake([page([incident(1)], 1)]));

    const deps: ReturnType<typeof fake> = fake([new PresenceApiError('在线状态服务返回 502', 502)]);

    expect(await pollOpinion(deps)).toBe(false);
    expect(getOpinionState().error?.statusCode).toBe(502);
    expect(getOpinionState().error?.text).toContain('正在重启');
    expect(getOpinionState().error?.at).toBe(NOW);
    expect(getOpinionState().incidents).toHaveLength(1);
    expect(getOpinionState().cursor).toBe(1);
    expect(getOpinionState().polling).toBe(false);

    // 再拉成了，错误就没了
    await pollOpinion(fake([page([], 1)]));
    expect(getOpinionState().error).toBeUndefined();
  });

  test('key 不对（401）', async (): Promise<void> => {
    await pollOpinion(fake([new PresenceApiError('在线状态服务返回 401: {"error":"unauthorized"}', 401)]));
    expect(getOpinionState().error?.text).toContain('presenceKey');
    expect(getOpinionState().lastOkAt).toBeUndefined();
  });

  test('拉到一半断了：前面拉到的留着、照样提醒，下次从断的地方接着拉', async (): Promise<void> => {
    const deps: ReturnType<typeof fake> = fake([page([incident(1)], 1, true), new Error('socket hang up')]);

    expect(await pollOpinion(deps)).toBe(false);
    expect(deps.notified).toEqual([[1]]);
    expect(getOpinionState().cursor).toBe(1);
    expect(getOpinionState().error?.text).toContain('socket hang up');

    const next: ReturnType<typeof fake> = fake([page([incident(2)], 2)]);

    await pollOpinion(next);
    expect(next.asked).toEqual([{ cursor: 1 }]);
    expect(next.notified).toEqual([[2]]);
  });

  test('服务器那边的数据重来过（返回的 cursor 比本机的小）：重新拉最近 24 小时的', async (): Promise<void> => {
    resetOpinionStoreForTest({ cursor: 500, incidents: [] });

    const deps: ReturnType<typeof fake> = fake([page([], 3), page([incident(1), incident(2)], 3)]);

    await pollOpinion(deps);
    expect(deps.asked).toEqual([{ cursor: 500 }, { hours: 24 }]);
    expect(getOpinionState().cursor).toBe(3);
    expect(getOpinionState().incidents).toHaveLength(2);
  });

  test('正在拉的时候再点刷新：不重复拉', async (): Promise<void> => {
    const deps: ReturnType<typeof fake> = fake([page([incident(1)], 1)]);
    const first: Promise<boolean> = pollOpinion(deps);

    expect(getOpinionState().polling).toBe(true);
    expect(await pollOpinion(deps)).toBe(false);
    expect(await first).toBe(true);
    expect(deps.asked).toHaveLength(1);
  });

  test('服务的状况取不到：不算这一轮失败', async (): Promise<void> => {
    const deps: ReturnType<typeof fake> = fake([page([incident(1)], 1)]);

    deps.fetchHealth = (): Promise<OpinionHealth> => Promise.reject(new Error('断了'));
    expect(await pollOpinion(deps)).toBe(true);
    expect(getOpinionState().error).toBeUndefined();
    expect(getOpinionState().polling).toBe(false);
  });
});

describe('本机的状态', (): void => {
  test('重启后接着用：cursor、事件、还没看的提醒都在；没看的里指向不存在的事件的去掉', (): void => {
    resetOpinionStoreForTest({ cursor: 9, incidents: [incident(1), incident(2)], unread: [2, 77], minor: true });
    expect(getOpinionState().cursor).toBe(9);
    expect(getOpinionState().incidents).toHaveLength(2);
    expect(getOpinionState().unread).toEqual([2]);
    expect(getOpinionState().minor).toBe(true);

    // 本机已经有的事件，重启后再拉到同样的内容不会再提醒一遍
    expect(applyOpinionPage(page([incident(1)], 9), NOW)).toEqual([]);
  });

  test('存的东西坏了：当成什么都没有', (): void => {
    resetOpinionStoreForTest({ cursor: Number.NaN, incidents: [null, { id: 'x' }] as unknown as Array<OpinionIncident>, unread: 'x' as unknown as Array<number> });
    expect(getOpinionState().cursor).toBeUndefined();
    expect(getOpinionState().incidents).toEqual([]);
    expect(getOpinionState().unread).toEqual([]);
  });

  test('打开页面：侧边栏的数字清掉，这些事件标成新的；离开以后不再标', (): void => {
    applyOpinionPage(page([incident(1), incident(2)], 2), NOW);
    expect(getOpinionState().unread).toEqual([1, 2]);

    enterOpinionPage(NOW);
    expect(getOpinionState().unread).toEqual([]);
    expect(getOpinionState().fresh).toEqual([1, 2]);

    // 页面开着的时候来的提醒直接标成新的，不往侧边栏上加数字
    applyOpinionPage(page([incident(3)], 3), NOW);
    expect(getOpinionState().unread).toEqual([]);
    expect(getOpinionState().fresh).toEqual([1, 2, 3]);

    setOpinionOpen(2);
    leaveOpinionPage(NOW + 60_000);
    expect(getOpinionState().fresh).toEqual([]);
    expect(getOpinionState().openId).toBeUndefined();

    // 离开以后来的提醒又算没看的
    applyOpinionPage(page([incident(4)], 4), NOW);
    expect(getOpinionState().unread).toEqual([4]);
  });

  test('刚挂上马上又卸掉（开发模式下页面会挂载两次）：不算看完', (): void => {
    applyOpinionPage(page([incident(1)], 1), NOW);
    setOpinionOpen(1);
    enterOpinionPage(NOW);
    leaveOpinionPage(NOW + 5);
    enterOpinionPage(NOW + 6);
    expect(getOpinionState().fresh).toEqual([1]);
    expect(getOpinionState().openId).toBe(1);
  });

  test('点开看过详情的事件又有了变化：详情标成过时的', (): void => {
    applyOpinionPage(page([incident(1), incident(2)], 2), NOW);
    setOpinionDetail(1, { loading: false, data: { ...incident(1), segments: [] } });
    setOpinionDetail(2, { loading: false, data: { ...incident(2), segments: [] } });
    applyOpinionPage(page([incident(1, { summary: '有新进展' })], 3), NOW);
    expect(getOpinionState().details[1].stale).toBe(true);
    expect(getOpinionState().details[1].data?.id).toBe(1); // 重新取到之前先显示原来的
    expect(getOpinionState().details[2].stale).toBeUndefined();
  });

  test('详情每次点开都现取：图片、语音的地址是服务器后补的，补上以后这件事不会在列表里再出现', async (): Promise<void> => {
    const voice: OpinionMessage = { t: T0, bj: '2026-11-30 17:00:00', serverId: 2001, member: '李四1', type: '音频', text: '[音频消息]', media: null };
    const segment: (message: OpinionMessage) => OpinionSegment = (message: OpinionMessage): OpinionSegment => ({
      id: 9, kind: 'member', key: '2001', member: '李四1', startAt: T0, endAt: T0, startBj: '', endBj: '', count: 1, severity: 3, messages: [message]
    });
    const answers: Array<OpinionDetail | Error> = [
      { ...incident(1), segments: [segment(voice)] },
      { ...incident(1), segments: [segment({ ...voice, text: '[语音 6秒] 对不起', media: { kind: 'audio', url: 'https://media.example/voice-1', duration: 6 } })] },
      new PresenceApiError('在线状态服务返回 502', 502)
    ];
    let asked: number = 0;
    const fetchDetail: (id: number) => Promise<OpinionDetail> = (id: number): Promise<OpinionDetail> => {
      const answer: OpinionDetail | Error = answers[asked++];

      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    };

    await loadOpinionDetail(1, fetchDetail);
    expect(getOpinionState().details[1].data?.segments[0].messages[0].media).toBeNull();

    // 再点开：虽然取过、也没有标成过时，还是重新取，这回地址和转出来的字补上了
    const again: Promise<void> = loadOpinionDetail(1, fetchDetail);

    expect(getOpinionState().details[1]).toMatchObject({ loading: true, data: { id: 1 } }); // 重新取的时候上次的先显示着
    await loadOpinionDetail(1, fetchDetail); // 正在取的不重复取
    await again;
    expect(asked).toBe(2);
    expect(getOpinionState().details[1].data?.segments[0].messages[0]).toMatchObject({ text: '[语音 6秒] 对不起', media: { kind: 'audio', duration: 6 } });

    // 这一次没取成：上次取到的留着，写着为什么
    await loadOpinionDetail(1, fetchDetail);
    expect(asked).toBe(3);
    expect(getOpinionState().details[1]).toMatchObject({ loading: false, data: { id: 1 } });
    expect(getOpinionState().details[1].error).toContain('502');
  });

  test('太久以前的事件不留，跟着它的提醒也去掉', (): void => {
    const old: OpinionIncident = incident(1, { lastAt: T0 - (30 * 24 * HOUR), activeUntil: T0 - (29 * 24 * HOUR) });

    applyOpinionPage(page([old, incident(2)], 2), NOW);
    expect(getOpinionState().incidents.map((item: OpinionIncident): number => item.id)).toEqual([2]);
    expect(getOpinionState().unread).toEqual([2]);
  });

  test('要不要显示没到提醒线的', (): void => {
    expect(getOpinionState().minor).toBe(false);
    setOpinionMinor(true);
    expect(getOpinionState().minor).toBe(true);
  });
});
