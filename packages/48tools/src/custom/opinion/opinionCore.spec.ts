import {
  KEEP_DAYS,
  KEEP_MAX,
  POLL_INTERVAL_MS,
  RETRY_INTERVAL_MS,
  alertNotice,
  badgeText,
  cleanIncident,
  drainPages,
  healthParts,
  incidentsEndpoint,
  isActive,
  listIncidents,
  memberNames,
  mergeIncidents,
  messageMedia,
  messageParts,
  opinionErrorText,
  pollDue,
  pruneIncidents,
  reachedAlertLine,
  segmentTitle,
  shortNames,
  shouldAlert,
  splitReply,
  updateKindText,
  type OpinionIncident,
  type OpinionListResponse,
  type OpinionQuery
} from './opinionCore';

/* 测试数据里的名字、队伍、原话都是编的 */
const HOUR: number = 3_600_000;
const T0: number = Date.UTC(2026, 10, 30, 9, 0, 0); // 北京时间 2026-11-30 17:00

function incident(id: number, patch: Partial<OpinionIncident> = {}): OpinionIncident {
  return {
    id,
    severity: 3,
    firstSeverity: 3,
    category: '对公司不满',
    summary: `第 ${ id } 件事的最新进展`,
    quote: '编的一句原话',
    members: [{ serverId: 1000 + id, name: `张三${ id }`, team: 'TEAM A' }],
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
    updates: [{
      t: T0 + 1_200_000, bj: '2026-11-30 17:20:00', kind: 'new', severity: 3, category: '对公司不满',
      summary: `第 ${ id } 件事的最新进展`, quote: '编的一句原话', alert: true, episodeId: 50 + id
    }],
    ...patch
  };
}

function page(incidents: Array<OpinionIncident>, cursor: number, more: boolean = false): OpinionListResponse {
  return { serverTime: T0, cursor, more, minSeverity: 2, incidents };
}

describe('要不要提醒', (): void => {
  test('本机还没有这一件，而它到了提醒线：提醒', (): void => {
    expect(shouldAlert(undefined, incident(1))).toBe(true);
  });

  test('本机没有，但它从来没到过提醒线（只有严重度 2）：不提醒', (): void => {
    expect(shouldAlert(undefined, incident(1, { severity: 2, alertAt: null, lastAlertAt: null }))).toBe(false);
  });

  test('只是延续（时间线多了一条、最新进展变了、最近动静往后推了）：不提醒', (): void => {
    const local: OpinionIncident = incident(1);
    const next: OpinionIncident = incident(1, {
      summary: '她又说了几句',
      lastAt: local.lastAt + HOUR,
      episodes: 2,
      rev: 9,
      updates: [{ ...local.updates[0], t: local.lastAt + HOUR, kind: 'continue', alert: false }, ...local.updates]
    });

    expect(shouldAlert(local, next)).toBe(false);
  });

  test('升级以后到了提醒线（lastAlertAt 比本机记的新）：提醒', (): void => {
    const local: OpinionIncident = incident(1);

    expect(shouldAlert(local, incident(1, { severity: 4, lastAlertAt: (local.lastAlertAt ?? 0) + HOUR }))).toBe(true);
    // 原来只有严重度 2、没提醒过，升到 3
    expect(shouldAlert(incident(1, { severity: 2, alertAt: null, lastAlertAt: null }), incident(1))).toBe(true);
  });

  test('同样的内容再来一次：不提醒', (): void => {
    expect(shouldAlert(incident(1), incident(1))).toBe(false);
  });
});

describe('把拉到的事件合进本机那份', (): void => {
  test('按 id 整条覆盖，没拉到的原样留着', (): void => {
    const local: Array<OpinionIncident> = [incident(1), incident(2)];
    const { incidents, alerts }: ReturnType<typeof mergeIncidents> = mergeIncidents(local, [
      incident(2, { summary: '新的进展', episodes: 3 }),
      incident(3)
    ]);

    expect(incidents.map((item: OpinionIncident): number => item.id)).toEqual([1, 2, 3]);
    expect(incidents[0]).toBe(local[0]);
    expect(incidents[1].summary).toBe('新的进展');
    expect(incidents[1].episodes).toBe(3);
    expect(alerts.map((item: OpinionIncident): number => item.id)).toEqual([3]); // 2 只是延续
    expect(local[1].summary).toBe('第 2 件事的最新进展');                        // 不改原来的对象
  });

  test('同一件在一批里出现两次：用后面那份，只提醒一次', (): void => {
    const first: OpinionIncident = incident(5);
    const second: OpinionIncident = incident(5, { summary: '后来的进展', severity: 4, lastAlertAt: (first.lastAlertAt ?? 0) + HOUR });
    const { incidents, alerts }: ReturnType<typeof mergeIncidents> = mergeIncidents([], [first, second]);

    expect(incidents).toHaveLength(1);
    expect(alerts).toHaveLength(1);
    expect(alerts[0].summary).toBe('后来的进展');
  });

  test('先延续、后升级的同一件：提醒', (): void => {
    const local: OpinionIncident = incident(5);
    const { alerts }: ReturnType<typeof mergeIncidents> = mergeIncidents([local], [
      incident(5, { summary: '延续' }),
      incident(5, { summary: '升级', severity: 5, lastAlertAt: (local.lastAlertAt ?? 0) + HOUR })
    ]);

    expect(alerts.map((item: OpinionIncident): string => item.summary)).toEqual(['升级']);
  });

  test('不像事件的东西跳过，缺的列表补成空的', (): void => {
    const broken: OpinionIncident = { ...incident(7), members: undefined, updates: undefined, lastAlertAt: undefined } as unknown as OpinionIncident;
    const { incidents, alerts }: ReturnType<typeof mergeIncidents> = mergeIncidents([], [
      null as unknown as OpinionIncident,
      { summary: '没有编号' } as unknown as OpinionIncident,
      broken
    ]);

    expect(incidents).toHaveLength(1);
    expect(incidents[0].members).toEqual([]);
    expect(incidents[0].updates).toEqual([]);
    expect(incidents[0].lastAlertAt).toBeNull();
    expect(alerts).toEqual([]);
    expect(cleanIncident(incident(1)).members).toHaveLength(1);
  });

  test('接口什么都没返回', (): void => {
    const local: Array<OpinionIncident> = [incident(1)];

    expect(mergeIncidents(local, [])).toEqual({ incidents: local, alerts: [] });
    expect(mergeIncidents(local, undefined as unknown as Array<OpinionIncident>).incidents).toEqual(local);
  });
});

describe('进行中还是已了结', (): void => {
  test('拿 activeUntil 和现在比，不看拉的那一刻的 active', (): void => {
    const item: OpinionIncident = incident(1, { active: true });

    expect(isActive(item, item.activeUntil - 1)).toBe(true);
    expect(isActive(item, item.activeUntil)).toBe(false);
    expect(isActive(item, item.activeUntil + HOUR)).toBe(false); // 拉的时候还在进行，过了时间就算了结
    expect(isActive(incident(1, { active: false }), T0)).toBe(true);
  });
});

describe('页面上列哪些、怎么排', (): void => {
  const list: Array<OpinionIncident> = [
    incident(1, { lastAt: T0 }),
    incident(2, { lastAt: T0 + (2 * HOUR), severity: 2, alertAt: null, lastAlertAt: null }),
    incident(3, { lastAt: T0 + HOUR }),
    incident(4, { lastAt: T0 + HOUR })
  ];

  test('最近有动静的在前；默认只列到过提醒线的', (): void => {
    expect(listIncidents(list, false).map((item: OpinionIncident): number => item.id)).toEqual([4, 3, 1]);
    expect(listIncidents(list, true).map((item: OpinionIncident): number => item.id)).toEqual([2, 4, 3, 1]);
    expect(list.map((item: OpinionIncident): number => item.id)).toEqual([1, 2, 3, 4]); // 不改原来的顺序
    expect(reachedAlertLine(list[0])).toBe(true);
    expect(reachedAlertLine(list[1])).toBe(false);
  });

  test('本机只留最近两周的，还在进行的不删', (): void => {
    const now: number = T0 + ((KEEP_DAYS + 1) * 24 * HOUR);
    const old: OpinionIncident = incident(1);
    const stillActive: OpinionIncident = incident(2, { activeUntil: now + HOUR });
    const recent: OpinionIncident = incident(3, { lastAt: now - HOUR, activeUntil: now + (11 * HOUR) });

    expect(pruneIncidents([old, stillActive, recent], now).map((item: OpinionIncident): number => item.id)).toEqual([2, 3]);
  });

  test('太多时留最近有动静的那些', (): void => {
    const many: Array<OpinionIncident> = Array.from({ length: KEEP_MAX + 5 }, (unused: unknown, index: number): OpinionIncident => (
      incident(index + 1, { lastAt: T0 + index })));
    const kept: Array<OpinionIncident> = pruneIncidents(many, T0 + HOUR);

    expect(kept).toHaveLength(KEEP_MAX);
    expect(kept.some((item: OpinionIncident): boolean => item.id <= 5)).toBe(false);
  });
});

describe('翻页', (): void => {
  test('请求的地址：第一次按小时数，之后按 cursor，都带上严重度 2', (): void => {
    expect(incidentsEndpoint({})).toBe('/opinion/incidents?hours=24&minSeverity=2');
    expect(incidentsEndpoint({ hours: 72 })).toBe('/opinion/incidents?hours=72&minSeverity=2');
    expect(incidentsEndpoint({ cursor: 23 })).toBe('/opinion/incidents?cursor=23&minSeverity=2');
    expect(incidentsEndpoint({ cursor: 0, hours: 24 })).toBe('/opinion/incidents?cursor=0&minSeverity=2'); // 带了 cursor，小时数不起作用
  });

  test('more 是 true 就用新的 cursor 接着拉，直到 false', async (): Promise<void> => {
    const asked: Array<OpinionQuery> = [];
    const pages: Array<OpinionListResponse> = [
      page([incident(1), incident(2)], 2, true),
      page([incident(3)], 3, true),
      page([incident(4)], 4, false)
    ];
    const got: Array<number> = [];
    const result: Awaited<ReturnType<typeof drainPages>> = await drainPages(
      (query: OpinionQuery): Promise<OpinionListResponse> => {
        asked.push(query);

        return Promise.resolve(pages[asked.length - 1]);
      },
      { hours: 24 },
      (item: OpinionListResponse): void => {
        got.push(...item.incidents.map((one: OpinionIncident): number => one.id));
      }
    );

    expect(asked).toEqual([{ hours: 24 }, { cursor: 2 }, { cursor: 3 }]);
    expect(got).toEqual([1, 2, 3, 4]);
    expect(result).toEqual({ cursor: 4, serverTime: T0, pages: 3 });
  });

  test('没有新的：拉一页就停，cursor 不变', async (): Promise<void> => {
    let calls: number = 0;
    const result: Awaited<ReturnType<typeof drainPages>> = await drainPages(
      (): Promise<OpinionListResponse> => {
        calls += 1;

        return Promise.resolve(page([], 23, false));
      },
      { cursor: 23 },
      (): void => undefined
    );

    expect(calls).toBe(1);
    expect(result.cursor).toBe(23);
  });

  test('服务器一直说还有、cursor 却不往前走：不会没完没了地拉', async (): Promise<void> => {
    let calls: number = 0;

    await drainPages((): Promise<OpinionListResponse> => {
      calls += 1;

      return Promise.resolve(page([incident(1)], 7, true));
    }, { cursor: 7 }, (): void => undefined);
    expect(calls).toBe(1);

    calls = 0;
    await drainPages((query: OpinionQuery): Promise<OpinionListResponse> => {
      calls += 1;

      return Promise.resolve(page([incident(1)], (query.cursor ?? 0) + 1, true));
    }, { cursor: 0 }, (): void => undefined, 6);
    expect(calls).toBe(6); // 最多拉这么多页
  });

  test('拉到一半出错：前面几页已经交出去了', async (): Promise<void> => {
    const got: Array<number> = [];
    let calls: number = 0;

    await expect(drainPages((): Promise<OpinionListResponse> => {
      calls += 1;

      return calls === 1 ? Promise.resolve(page([incident(1)], 1, true)) : Promise.reject(new Error('断了'));
    }, { hours: 24 }, (item: OpinionListResponse): void => {
      got.push(item.cursor);
    })).rejects.toThrow('断了');
    expect(got).toEqual([1]);
  });
});

describe('多久拉一次', (): void => {
  test('没拉过马上拉；拉成了等 30 分钟；没拉成等 5 分钟', (): void => {
    expect(pollDue(undefined, false, T0)).toBe(true);
    expect(pollDue(T0, false, T0 + POLL_INTERVAL_MS - 1)).toBe(false);
    expect(pollDue(T0, false, T0 + POLL_INTERVAL_MS)).toBe(true);
    expect(pollDue(T0, true, T0 + RETRY_INTERVAL_MS - 1)).toBe(false);
    expect(pollDue(T0, true, T0 + RETRY_INTERVAL_MS)).toBe(true);
    expect(pollDue(T0, false, T0 + (8 * HOUR))).toBe(true); // 电脑休眠醒来
    expect(POLL_INTERVAL_MS).toBe(30 * 60_000);
  });
});

describe('写给人看的文字', (): void => {
  test('出错时说清楚是什么、要不要管', (): void => {
    expect(opinionErrorText(401, '')).toContain('presenceKey');
    expect(opinionErrorText(502, '')).toContain('正在重启');
    expect(opinionErrorText(500, '')).toContain('内部出错');
    expect(opinionErrorText(404, '')).toContain('404');
    expect(opinionErrorText(418, '')).toContain('418');
    expect(opinionErrorText(undefined, '证书指纹不匹配（收到 无）')).toContain('presenceCertPin');
    expect(opinionErrorText(undefined, '在线状态服务请求超时')).toContain('超时');
    expect(opinionErrorText(undefined, 'connect ECONNREFUSED')).toContain('ECONNREFUSED');
    expect(opinionErrorText(undefined, '')).toContain('网络不通');
  });

  test('提醒：一件写它的最新进展', (): void => {
    const item: OpinionIncident = incident(1, { severity: 4, category: '去留', summary: '她说想休息一段时间' });

    expect(alertNotice([item])).toEqual({ title: '舆情提醒：张三1（去留 · 严重度 4）', body: '她说想休息一段时间' });
    expect(alertNotice([])).toBeUndefined();
  });

  test('提醒：好几件合成一条，严重的在前，最多列三件', (): void => {
    const notice: { title: string; body: string } | undefined = alertNotice([
      incident(1, { severity: 3 }),
      incident(2, { severity: 5, category: '情绪崩溃' }),
      incident(3, { severity: 4 }),
      incident(4, { severity: 3, lastAlertAt: T0 }),
      incident(5, { severity: 3, lastAlertAt: T0 - 1 })
    ]);

    expect(notice?.title).toBe('舆情提醒：5 件事到了提醒线');
    expect(notice?.body.split('\n')).toEqual([
      '张三2：情绪崩溃（严重度 5）',
      '张三3：对公司不满（严重度 4）',
      '张三1：对公司不满（严重度 3）',
      '还有 2 件'
    ]);
  });

  test('成员的名字', (): void => {
    expect(memberNames(incident(1, {
      members: [{ serverId: 1, name: '张三三', team: 'TEAM A' }, { serverId: 2, name: '李四四', team: 'TEAM B' }]
    }))).toBe('张三三、李四四');
    expect(memberNames(incident(1, { members: [] }))).toBe('成员');
    // 列表里一行放不下：三位以上只写前两位
    expect(shortNames(incident(1))).toBe('张三1');
    expect(shortNames(incident(1, {
      members: [{ serverId: 1, name: '张三三', team: 'TEAM A' }, { serverId: 2, name: '李四四', team: 'TEAM B' }]
    }))).toBe('张三三、李四四');
    expect(shortNames(incident(1, {
      members: [1, 2, 3, 4].map((id: number): { serverId: number; name: string; team: string } => ({ serverId: id, name: `王五${ id }`, team: 'TEAM A' }))
    }))).toBe('王五1、王五2 等 4 人');
  });

  test('时间线上的一条是什么、一段是什么', (): void => {
    expect(['new', 'continue', 'escalate', 'rejudge', 'other'].map(updateKindText)).toEqual(['新出现', '延续', '升级', '重新判了一次', 'other']);
    expect(segmentTitle({ kind: 'member', key: '1001', member: '张三三' })).toBe('张三三连续发言');
    expect(segmentTitle({ kind: 'mention', key: '1002', member: '李四四' })).toBe('几位成员提到李四四');
    expect(segmentTitle({ kind: 'topic', key: '对不起', member: null })).toBe('几位成员说到「对不起」');
    expect(segmentTitle({ kind: 'other', key: 'k', member: null })).toBe('k');
  });

  test('回复类的原话拆成引用的那一句和成员自己说的', (): void => {
    expect(splitReply('回复「小粉丝: 不要难过」 好的')).toEqual({ quote: '小粉丝: 不要难过', text: '好的' });
    expect(splitReply('回复「小粉丝: 第一行\n第二行」 知道啦\n谢谢')).toEqual({ quote: '小粉丝: 第一行\n第二行', text: '知道啦\n谢谢' });
    expect(splitReply('回复「小粉丝: 只有引用」')).toEqual({ quote: '小粉丝: 只有引用', text: '' });
    expect(splitReply('我回复「好的」了')).toEqual({ text: '我回复「好的」了' });
    expect(splitReply('回复「」 空的')).toEqual({ text: '回复「」 空的' });
    expect(splitReply('普通的一句话')).toEqual({ text: '普通的一句话' });
  });
});

describe('图片和语音', (): void => {
  const image: { kind: 'image'; url: string; duration: null } = { kind: 'image', url: 'https://media.example/pic-1', duration: null };
  const audio: { kind: 'audio'; url: string; duration: number | null } = { kind: 'audio', url: 'https://media.example/voice-1', duration: 12 };

  test('media 只认图片和语音，地址只认 http(s)', (): void => {
    expect(messageMedia(image)).toEqual(image);
    expect(messageMedia(audio)).toEqual(audio);
    expect(messageMedia({ kind: 'audio', url: 'http://media.example/v', duration: 0 })).toEqual({ kind: 'audio', url: 'http://media.example/v', duration: null });
    expect(messageMedia(null)).toBeUndefined();
    expect(messageMedia(undefined)).toBeUndefined();
    expect(messageMedia({ kind: 'video', url: 'https://media.example/v', duration: 3 })).toBeUndefined();
    expect(messageMedia({ kind: 'image', url: ['javascript', 'alert(1)'].join(':'), duration: null })).toBeUndefined();
    expect(messageMedia({ kind: 'image', url: 'data:image/png;base64,AAAA', duration: null })).toBeUndefined();
    expect(messageMedia({ kind: 'image', url: 'file:///C:/a.png', duration: null })).toBeUndefined();
    expect(messageMedia({ kind: 'image', duration: null })).toBeUndefined();
  });

  test('没有 media 的照旧按文字显示，一个字不改', (): void => {
    expect(messageParts({ type: 'TEXT', text: '今天好累' })).toEqual({ quote: undefined, text: '今天好累', machine: false, fallback: '今天好累' });
    expect(messageParts({ type: '回复', text: '回复「小粉丝: 不要难过」 好的', media: null }))
      .toEqual({ quote: '小粉丝: 不要难过', text: '好的', machine: false, fallback: '好的' });
    // 服务器还没拿到地址：占位和转出来的字都原样显示
    expect(messageParts({ type: '图片', text: '[图片消息]', media: null }).text).toBe('[图片消息]');
    expect(messageParts({ type: '音频', text: '[语音 5秒] 等一下', media: null })).toEqual({ quote: undefined, text: '[语音 5秒] 等一下', machine: false, fallback: '[语音 5秒] 等一下' });
    // 不认识的 media 当作没有
    expect(messageParts({ type: '视频', text: '[视频消息]', media: { kind: 'video', url: 'https://media.example/v', duration: 3 } as never }).media).toBeUndefined();
  });

  test('图片：描述和图里的字分开，只有占位的不显示文字', (): void => {
    expect(messageParts({ type: '图片', text: '[图片消息]', media: image })).toEqual({ media: image, quote: undefined, text: '', machine: false, fallback: '[图片消息]' });
    expect(messageParts({ type: '图片', text: '[图片，没看出来]', media: image }).text).toBe('');
    expect(messageParts({ type: '图片', text: '[图片] 一只白色小狗的特写', media: image }))
      .toEqual({ media: image, quote: undefined, text: '一只白色小狗的特写', words: undefined, machine: true, fallback: '[图片] 一只白色小狗的特写' });
    expect(messageParts({ type: '图片', text: '[图片] 聊天记录截图；图里的字：「甲：在吗 乙：「在」的」', media: image }))
      .toMatchObject({ text: '聊天记录截图', words: '甲：在吗 乙：「在」的', machine: true });
  });

  test('语音消息：去掉前面的标签，剩下的是转出来的字', (): void => {
    expect(messageParts({ type: '音频', text: '[语音 12秒] 再次跟大家说一声对不起', media: audio }))
      .toEqual({ media: audio, text: '再次跟大家说一声对不起', machine: true, fallback: '[语音 12秒] 再次跟大家说一声对不起' });
    expect(messageParts({ type: '音频', text: '[语音 12秒]（没听到说话）', media: audio })).toMatchObject({ text: '（没听到说话）', machine: true });
    // 还没转好：只有播放条
    expect(messageParts({ type: '音频', text: '[音频消息]', media: audio })).toMatchObject({ text: '', machine: false });
    // media 里没有秒数时从标签里读
    expect(messageParts({ type: '音频', text: '[语音 8秒] 等一下', media: { ...audio, duration: null } }).media?.duration).toBe(8);
    expect(messageParts({ type: '音频', text: '[语音] 等一下', media: { ...audio, duration: null } })).toMatchObject({ text: '等一下', media: { duration: null } });
  });

  test('语音回复：粉丝的话放进引用，她说的只有转出来的那段', (): void => {
    expect(messageParts({ type: '回复', text: '回复「小粉丝: 今天开心吗」 [语音 6秒] ／ 她的语音：开心呀', media: audio }))
      .toEqual({ media: audio, quote: '小粉丝: 今天开心吗', text: '开心呀', machine: true, fallback: '[语音 6秒] ／ 她的语音：开心呀' });
    // 没有补全出粉丝那句的
    expect(messageParts({ type: '回复', text: '[语音回复] ／ 她的语音：（没听到说话）', media: audio })).toMatchObject({ quote: undefined, text: '（没听到说话）', machine: true });
    // 不是「回复「…」」样子的文字也算粉丝的，不当成她说的
    expect(messageParts({ type: '回复', text: '小粉丝问：今天开心吗 ／ 她的语音：开心呀', media: audio })).toMatchObject({ quote: '小粉丝问：今天开心吗', text: '开心呀' });
    // 还没转好：引用和播放条
    expect(messageParts({ type: '回复', text: '回复「小粉丝: 今天开心吗」 [语音 6秒]', media: audio })).toMatchObject({ quote: '小粉丝: 今天开心吗', text: '', machine: false });
  });
});

describe('服务和侧边栏', (): void => {

  test('服务现在怎么样', (): void => {
    expect(healthParts(undefined)).toEqual([]);
    expect(healthParts({ ok: true })).toEqual(['服务在线']);
    expect(healthParts({ ok: true, connected: true, today: { judged: 12, alerts: 3, deepseekCalls: 9, waiting: 0 } }))
      .toEqual(['服务在线', '今天判了 12 段，提醒 3 次']);
    expect(healthParts({ ok: true, connected: false, today: { judged: 1, alerts: 0, deepseekCalls: 1, waiting: 2 } }))
      .toEqual(['服务没连上口袋48，现在收不到新消息', '今天判了 1 段，提醒 0 次', '2 段等着判']);
  });

  test('侧边栏上的数字', (): void => {
    expect(badgeText(3)).toBe('3');
    expect(badgeText(120)).toBe('99+');
  });
});
