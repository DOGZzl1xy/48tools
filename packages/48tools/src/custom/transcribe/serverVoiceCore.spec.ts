/* eslint-disable require-await */ // 假的接口函数要返回 Promise，但里面没有什么可等的
import {
  cleanCursor,
  cleanVoice,
  cleanVoices,
  drainVoices,
  pickTranscript,
  voicePollDue,
  voicesEndpoint,
  POLL_INTERVAL_MS,
  RETRY_INTERVAL_MS,
  type ServerVoiceRecord,
  type ServerVoicesPage
} from './serverVoiceCore';

/* 名字、地址都是编的 */
function voice(n: number, extra: object = {}): object {
  return {
    id: n,
    url: `https://example.com/voice/${ n }`,
    text: `第 ${ n } 条`,
    kind: 'audio',
    serverId: 100,
    channelId: 200,
    member: '测试成员甲',
    t: 1_000_000 + n,
    bj: '2026-01-01 00:00:00',
    duration: 9,
    doneAt: 2_000_000 + n,
    ...extra
  };
}

describe('serverVoiceCore', function(): void {
  test('the first request asks for everything, later ones send the cursor back as it is', function(): void {
    expect(voicesEndpoint(undefined)).toBe('/opinion/voices?cursor=0&limit=500');
    expect(voicesEndpoint('1796175770262.21822', 60)).toBe('/opinion/voices?cursor=1796175770262.21822&limit=60');
  });

  test('a cursor is kept as a string', function(): void {
    expect(cleanCursor('1796175770262.21822')).toBe('1796175770262.21822');
    expect(cleanCursor(12)).toBe('12');
    expect(cleanCursor('')).toBeUndefined();
    expect(cleanCursor(null)).toBeUndefined();
  });

  test('a voice keeps its address, room, time and text', function(): void {
    expect(cleanVoice(voice(1))).toEqual({
      url: 'https://example.com/voice/1',
      text: '第 1 条',
      kind: 'audio',
      serverId: 100,
      channelId: 200,
      member: '测试成员甲',
      t: 1_000_001,
      duration: 9,
      doneAt: 2_000_001
    });
  });

  test('an empty text (nobody spoke) is kept; a record without address, room or time is dropped', function(): void {
    expect(cleanVoice(voice(1, { text: '' }))?.text).toBe('');
    expect(cleanVoice(voice(1, { url: '' }))).toBeUndefined();
    expect(cleanVoice(voice(1, { text: undefined }))).toBeUndefined();
    expect(cleanVoice(voice(1, { serverId: undefined }))).toBeUndefined();
    expect(cleanVoice(voice(1, { t: 0 }))).toBeUndefined();
    expect(cleanVoice(null)).toBeUndefined();
    expect(cleanVoices({ voices: [voice(1), { url: 1 }, voice(2)] })).toHaveLength(2);
    expect(cleanVoices({})).toEqual([]);
  });

  test('a voice reply gets the same full address the room message gets', function(): void {
    expect(cleanVoice(voice(1, { kind: 'audio_reply', url: '/reply/a.aac' }))?.url).toBe('https://mp4.48.cn/reply/a.aac');
    expect(cleanVoice(voice(1, { kind: 'audio_reply', url: 'https://example.com/reply/a.aac' }))?.url).toBe('https://example.com/reply/a.aac');
    expect(cleanVoice(voice(1, { url: '/voice/a.aac' }))?.url).toBe('/voice/a.aac'); // 普通语音的地址原样用
  });

  test('a missing duration is null', function(): void {
    expect(cleanVoice(voice(1, { duration: null }))?.duration).toBeNull();
    expect(cleanVoice(voice(1, { doneAt: undefined }))?.doneAt).toBe(1_000_001);
  });

  test('it pulls right away the first time, after 5 minutes when the last try failed, otherwise after 30', function(): void {
    expect(voicePollDue(undefined, false, 0)).toBe(true);
    expect(voicePollDue(0, false, POLL_INTERVAL_MS - 1)).toBe(false);
    expect(voicePollDue(0, false, POLL_INTERVAL_MS)).toBe(true);
    expect(voicePollDue(0, true, RETRY_INTERVAL_MS - 1)).toBe(false);
    expect(voicePollDue(0, true, RETRY_INTERVAL_MS)).toBe(true);
  });

  test('pages are pulled until there are no more, each with the cursor of the page before', async function(): Promise<void> {
    const asked: Array<string | undefined> = [];
    const saved: Array<{ n: number; next: string | undefined }> = [];
    const pages: Record<string, ServerVoicesPage> = {
      start: { cursor: 'a', more: true, voices: [voice(1), voice(2)] },
      a: { cursor: 'b', more: true, voices: [voice(3)] },
      b: { cursor: 'c', more: false, voices: [voice(4)] }
    };
    const result: { cursor: string | undefined; count: number; pages: number; saved: boolean } = await drainVoices(
      async (cursor: string | undefined): Promise<ServerVoicesPage> => {
        asked.push(cursor);

        return pages[cursor ?? 'start'];
      },
      undefined,
      async (voices: Array<ServerVoiceRecord>, next: string | undefined): Promise<boolean> => {
        saved.push({ n: voices.length, next });

        return true;
      });

    expect(asked).toEqual([undefined, 'a', 'b']);
    expect(saved).toEqual([{ n: 2, next: 'a' }, { n: 1, next: 'b' }, { n: 1, next: 'c' }]);
    expect(result).toEqual({ cursor: 'c', count: 4, pages: 3, saved: true });
  });

  test('nothing new: the cursor comes back unchanged and it stops', async function(): Promise<void> {
    let calls: number = 0;
    const result: { cursor: string | undefined; count: number } = await drainVoices(
      async (): Promise<ServerVoicesPage> => {
        calls++;

        return { cursor: 'a', more: true, voices: [] }; // more 写错了也不会一直拉
      },
      'a',
      async (): Promise<boolean> => true);

    expect(calls).toBe(1);
    expect(result).toMatchObject({ cursor: 'a', count: 0 });
  });

  test('a page that could not be saved stops the pull and the cursor stays before it', async function(): Promise<void> {
    const pages: Record<string, ServerVoicesPage> = {
      start: { cursor: 'a', more: true, voices: [voice(1)] },
      a: { cursor: 'b', more: true, voices: [voice(2)] }
    };
    let n: number = 0;
    const result: { cursor: string | undefined; count: number; saved: boolean } = await drainVoices(
      async (cursor: string | undefined): Promise<ServerVoicesPage> => pages[cursor ?? 'start'],
      undefined,
      async (): Promise<boolean> => ++n < 2);

    expect(result).toMatchObject({ cursor: 'a', count: 1, saved: false });
  });

  test('a transcript is looked up by the voice id first, then by its address', function(): void {
    const texts: Map<string, string> = new Map([['md5-1', '本机转的'], ['https://example.com/voice/1', '服务器转的'], ['https://example.com/voice/2', '']]);

    expect(pickTranscript(texts, ['md5-1', 'https://example.com/voice/1'])).toBe('本机转的');
    expect(pickTranscript(texts, ['md5-9', 'https://example.com/voice/1'])).toBe('服务器转的');
    expect(pickTranscript(texts, [undefined, 'https://example.com/voice/2'])).toBe(''); // 没听到说话也算转过
    expect(pickTranscript(texts, ['md5-9', undefined])).toBeUndefined();
    expect(pickTranscript(texts, [])).toBeUndefined();
  });
});
