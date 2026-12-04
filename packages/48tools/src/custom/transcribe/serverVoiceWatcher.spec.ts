/* eslint-disable require-await */ // 假的接口函数要返回 Promise，但里面没有什么可等的
/**
 * 定时拉服务器转好的语音文字（serverVoiceWatcher）：接口、缓存都换成假的，只测一轮怎么拉：
 * 存成一页游标才往前走、没拉成时游标不动、游标服务器不认了就从头拿。名字、地址都是编的。
 */
jest.mock('../room/presenceApi', (): object => {
  class FakeApiError extends Error {
    statusCode?: number;

    constructor(message: string, statusCode?: number) {
      super(message);
      this.statusCode = statusCode;
    }
  }

  return { PresenceApiError: FakeApiError, getPresenceConfig: (): undefined => undefined, requestPresenceJson: jest.fn() };
});
jest.mock('./transcriptCache', (): object => ({ putServerVoices: jest.fn(), countServerVoices: jest.fn() }));
jest.mock('./transcribeStore', (): object => ({ applyServerVoices: jest.fn() }));

import { PresenceApiError } from '../room/presenceApi';
import type { ServerVoiceRecord, ServerVoicesPage } from './serverVoiceCore';
import {
  pollServerVoices,
  getServerVoiceStatusForTest,
  resetServerVoiceWatcherForTest,
  type ServerVoiceDeps
} from './serverVoiceWatcher';

function voice(n: number): object {
  return { url: `https://example.com/voice/${ n }`, text: `第 ${ n } 条`, kind: 'audio', serverId: 100, member: '测试成员甲', t: 1_000 + n, duration: 5, doneAt: 2_000 + n };
}

interface Fake {
  deps: ServerVoiceDeps;
  stored: Map<string, ServerVoiceRecord>;
  applied: Array<string>;
  asked: Array<string | undefined>;
  cursor: { value: string | undefined };
}

function fake(pages: Record<string, ServerVoicesPage | Error>, start?: string): Fake {
  const stored: Map<string, ServerVoiceRecord> = new Map();
  const applied: Array<string> = [];
  const asked: Array<string | undefined> = [];
  const cursor: { value: string | undefined } = { value: start };

  return {
    stored,
    applied,
    asked,
    cursor,
    deps: {
      async fetchPage(at: string | undefined): Promise<ServerVoicesPage> {
        asked.push(at);

        const page: ServerVoicesPage | Error = pages[at ?? 'start'];

        if (page instanceof Error) throw page;

        return page;
      },
      async save(voices: Array<ServerVoiceRecord>): Promise<boolean> {
        for (const item of voices) stored.set(item.url, item);

        return true;
      },
      count: async (): Promise<number> => stored.size,
      apply(voices: Array<ServerVoiceRecord>): void {
        applied.push(...voices.map((item: ServerVoiceRecord): string => item.url));
      },
      readCursor: (): string | undefined => cursor.value,
      writeCursor(value: string | undefined): void {
        cursor.value = value;
      },
      now: (): number => 5_000
    }
  };
}

describe('serverVoiceWatcher', function(): void {
  beforeEach(resetServerVoiceWatcherForTest);

  test('the first round pulls every page, stores them and remembers the last cursor', async function(): Promise<void> {
    const f: Fake = fake({
      start: { cursor: 'a', more: true, voices: [voice(1), voice(2)] },
      a: { cursor: 'b', more: false, voices: [voice(3)] }
    });

    expect(await pollServerVoices(f.deps)).toBe(true);
    expect(f.asked).toEqual([undefined, 'a']);
    expect([...f.stored.keys()]).toHaveLength(3);
    expect(f.applied).toHaveLength(3);
    expect(f.cursor.value).toBe('b');
    expect(getServerVoiceStatusForTest()).toMatchObject({ total: 3, lastOkAt: 5_000, error: undefined });
  });

  test('later rounds only ask for what came after the saved cursor', async function(): Promise<void> {
    const f: Fake = fake({ b: { cursor: 'b', more: false, voices: [] } }, 'b');

    expect(await pollServerVoices(f.deps)).toBe(true);
    expect(f.asked).toEqual(['b']);
    expect(f.cursor.value).toBe('b');
  });

  test('when a later page fails, what was stored stays and the next round continues from there', async function(): Promise<void> {
    const warn: jest.SpyInstance = jest.spyOn(console, 'warn').mockImplementation((): void => undefined);
    const f: Fake = fake({
      start: { cursor: 'a', more: true, voices: [voice(1)] },
      a: new PresenceApiError('服务在重启', 502)
    });

    expect(await pollServerVoices(f.deps)).toBe(false);
    warn.mockRestore();

    expect(f.stored.size).toBe(1);
    expect(f.cursor.value).toBe('a');
    expect(getServerVoiceStatusForTest().error).toBe('服务器返回 502');
  });

  test('a page that cannot be stored does not move the cursor', async function(): Promise<void> {
    const f: Fake = fake({ start: { cursor: 'a', more: false, voices: [voice(1)] } });

    f.deps.save = async (): Promise<boolean> => false;

    expect(await pollServerVoices(f.deps)).toBe(false);
    expect(f.cursor.value).toBeUndefined();
    expect(f.applied).toEqual([]);
  });

  test('a cursor the server no longer accepts is dropped and everything is pulled again', async function(): Promise<void> {
    const f: Fake = fake({
      old: new PresenceApiError('bad cursor', 400),
      start: { cursor: 'n', more: false, voices: [voice(1)] }
    }, 'old');

    expect(await pollServerVoices(f.deps)).toBe(true);
    expect(f.asked).toEqual(['old', undefined]);
    expect(f.cursor.value).toBe('n');
    expect(f.stored.size).toBe(1);
  });
});
