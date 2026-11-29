import { promises as fsP } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as process from 'node:process';
import { getLocalConfigRoot } from '../pocket48Proxy/pocket48Proxy';
import type { ShowInfo, ShowItem } from './highlightShow';

/**
 * 爆点清单的备份：挑过片的清单，每次保存时在本机再存一份一模一样的（用户 2026-11-28 要的）。
 * 清单本来只在这一场的输出文件夹里，文件夹删了、挪了，找到过哪些爆点、挑了哪些、定了什么标题就都没了。
 *   - 位置：有 local/ 文件夹时在 local/show-backup/，否则在 AppData 的 48tools-custom/show-backup/
 *   - 一场一个文件（日期_种类_liveId.json），再存就是覆盖，内容就是那一刻的 爆点.json
 *   - 只找完爆点、还没挑的不存；单元测试和测试窗口里不存（除非测试自己指定了文件夹）
 * 只存不读：程序不会从这里恢复，要用时手动拷回那一场的切片文件夹、改名叫 爆点.json。
 * 接入点：./highlightShow（writeShowInfo）。
 */
let dirForTest: string | undefined;

export function setShowBackupDirForTest(dir: string | undefined): void {
  dirForTest = dir;
}

/* 存在哪个文件夹；不该存的时候（单元测试、测试窗口）是 undefined */
export function showBackupDir(): string | undefined {
  if (dirForTest) return dirForTest;

  if (process.env.JEST_WORKER_ID !== undefined || process.env.TEST === 'true') return undefined;

  const root: string | undefined = getLocalConfigRoot();

  return root ? path.join(root, 'local', 'show-backup') : path.join(process.env.APPDATA || os.homedir(), '48tools-custom', 'show-backup');
}

/* 挑过了没有：写过字幕（挑完以后的那一步）或者做成过切片的才算 */
export function hasChoices(info: Pick<ShowInfo, 'items'>): boolean {
  return info.items.some((item: ShowItem): boolean => item.draft !== undefined || item.clip !== undefined);
}

/* 文件名：日期在前面，按名字排就是按时间排 */
export function showBackupName(info: Pick<ShowInfo, 'date' | 'liveId' | 'radio' | 'stage'>): string {
  const kind: string = info.stage ? 'stage' : (info.radio ? 'radio' : 'live');

  return `${ info.date.replace(/[^\d]/g, '') }_${ kind }_${ info.liveId.replace(/[^\w-]/g, '_') }.json`;
}

/* 存一份。先写到旁边再换过去；存不上只记一笔，不影响切片 */
export async function backupShowInfo(info: ShowInfo): Promise<void> {
  const dir: string | undefined = showBackupDir();

  if (!dir || !hasChoices(info)) return;

  try {
    const file: string = path.join(dir, showBackupName(info));

    await fsP.mkdir(dir, { recursive: true });
    await fsP.writeFile(`${ file }.part`, JSON.stringify(info, null, 2), { encoding: 'utf8' });
    await fsP.rename(`${ file }.part`, file);
  } catch (err) {
    console.error('爆点清单的备份没存上', err);
  }
}
