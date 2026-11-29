/**
 * 爆点清单的备份：挑过的清单保存时在本机再存一份一模一样的；没挑过的、单元测试里默认不存。
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { SHOW_FILE, readShowInfo, writeShowInfo, type ShowInfo, type ShowItem } from './highlightShow';
import { backupShowInfo, hasChoices, setShowBackupDirForTest, showBackupDir, showBackupName } from './showBackup';
import type { ClipDraft } from './highlightTypes';

function item(change: Partial<ShowItem>): ShowItem {
  return { start: 100, end: 160, title: '标题', cover: '', quote: '原话', reason: '说明', score: 9, recommended: true, cut: true, ...change } as ShowItem;
}

function show(items: Array<ShowItem>, change: Partial<ShowInfo> = {}): ShowInfo {
  return { version: 2, status: 'naming', liveId: 'live/1', member: 'SNH48 测试成员', title: '测试直播', date: '2026.11.26', model: 'm', foundAt: 0, duration: 600, summaries: [], notes: [], items, ...change };
}

const draft: ClipDraft = { titles: ['一', '二', '三'], title: '二', points: ['看点'], lines: [] } as unknown as ClipDraft;

describe('爆点清单的备份', (): void => {
  let dir: string;
  let backup: string;

  beforeEach((): void => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'show-backup-'));
    backup = path.join(dir, 'backup');
    setShowBackupDirForTest(backup);
  });

  afterEach((): void => {
    setShowBackupDirForTest(undefined);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('单元测试里默认不存（指定了文件夹才存）', async (): Promise<void> => {
    setShowBackupDirForTest(undefined);
    expect(showBackupDir()).toBeUndefined();
    await backupShowInfo(show([item({ draft })]));
    expect(fs.existsSync(backup)).toBe(false);
  });

  test('挑过了才算：写过字幕或者做成过切片的；文件名是 日期_种类_liveId', (): void => {
    expect(hasChoices(show([item({}), item({ cut: false })]))).toBe(false);
    expect(hasChoices(show([item({}), item({ draft })]))).toBe(true);
    expect(hasChoices(show([item({ clip: { index: 1 } as ShowItem['clip'] })]))).toBe(true);
    expect(showBackupName(show([]))).toBe('20261126_live_live_1.json');
    expect(showBackupName(show([], { radio: true }))).toBe('20261126_radio_live_1.json');
    expect(showBackupName(show([], { stage: { team: 'X', teamColor: '#a9ca27', show: '《示例》', date: '2026.11.21' } }))).toBe('20261126_stage_live_1.json');
  });

  test('保存清单时跟着存一份一样的；同一场再存是覆盖；还没挑的不存', async (): Promise<void> => {
    const out: string = path.join(dir, '切片');

    await writeShowInfo(out, show([item({})], { status: 'waiting' }));
    expect(fs.existsSync(backup)).toBe(false);

    await writeShowInfo(out, show([item({ draft })]));
    expect(fs.readdirSync(backup)).toEqual(['20261126_live_live_1.json']);
    expect(fs.readFileSync(path.join(backup, '20261126_live_live_1.json'), 'utf8')).toBe(fs.readFileSync(path.join(out, SHOW_FILE), 'utf8'));

    await writeShowInfo(out, show([item({ draft: { ...draft, title: '我自己写的' } })], { status: 'done' }));
    expect(fs.readdirSync(backup)).toEqual(['20261126_live_live_1.json']);
    expect(JSON.parse(fs.readFileSync(path.join(backup, '20261126_live_live_1.json'), 'utf8'))).toMatchObject({ status: 'done', items: [{ draft: { title: '我自己写的' } }] });

    // 切片文件夹没了，备份还在，拷回去就能接着用
    fs.rmSync(out, { recursive: true, force: true });
    fs.mkdirSync(out);
    fs.copyFileSync(path.join(backup, '20261126_live_live_1.json'), path.join(out, SHOW_FILE));
    expect(await readShowInfo(out)).toMatchObject({ liveId: 'live/1', status: 'done' });
  });

  test('备份存不上不影响保存清单', async (): Promise<void> => {
    const out: string = path.join(dir, '切片');
    const error: jest.SpyInstance = jest.spyOn(console, 'error').mockImplementation((): void => undefined);

    fs.writeFileSync(backup, '占着位置的文件'); // 备份的文件夹建不出来

    await writeShowInfo(out, show([item({ draft })]));
    expect(fs.existsSync(path.join(out, SHOW_FILE))).toBe(true);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});
