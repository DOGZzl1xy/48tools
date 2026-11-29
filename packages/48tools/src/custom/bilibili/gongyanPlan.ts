import { readJson, writeJson } from '../common/util';
import { getSetting } from '../settings/settingsStore';
import { pack } from '../sync/packRegistry';
import { isSpecialShow, showTeam, type ShowInfo } from './gongyanSchedule';

/**
 * 哪些公演要切片（用户 2026-11-28 定的）：
 *   - 「必须切」的队（设置里勾，默认是配置里的那几个队）：这个队的场次都切，包括它的生日、季度 MVP、首演、周年庆
 *   - 特殊公演：不属于哪一个队、又不是平常场次的（主题公演、巡演、几个队一起演的、新生公演的首秀和千秋乐）也切，设置里可以关。
 *     带队名的特殊场次（生日、季度 MVP、首演）不算在这里，照它的队算：没勾的队就不切（用户 2026-11-29 定的）
 *   - 其余的不切，只把 B 站的弹幕抓下来（很小），以后想切可以用口袋48 的公演录播补
 *   - 每一场都能单独改（「公演排期」页面的开关），改过的记在本机，比上面的规矩优先
 * 这里只算「要不要」，不联网（方便测试）；用在 ./gongyanWatcher（开播时录不录）和 ./GongyanPage（排期清单）。
 */
export const STAGE_TEAMS: Array<string> = ['SII', 'NII', 'HII', 'X'];

export interface StageRule {
  teams: Array<string>;   // 必须切的队
  special: boolean;       // 特殊公演也切
}

export type WantReason = 'team' | 'special' | 'picked' | 'unpicked' | 'none';

export interface StageWant {
  cut: boolean;
  reason: WantReason;
  team?: string;          // 认出来的队（SII / NII / HII / X）
  special: boolean;
}

type PlanShow = Pick<ShowInfo, 'liveId' | 'title' | 'subTitle' | 'teamList'>;

const PICKS_KEY: string = 'GONGYAN_PICKS';
const PICKS_MAX: number = 300;
const listeners: Set<() => void> = new Set();

/* 现在生效的规矩：设置里选过就用设置的，没选过用配置里的队；特殊公演默认也切 */
export function stageRule(): StageRule {
  const teams: Array<string> | undefined = getSetting('gongyanTeams');

  return {
    teams: (Array.isArray(teams) ? teams : pack().config.gongyanTeams).filter((team: string): boolean => STAGE_TEAMS.includes(team)),
    special: getSetting('gongyanSpecial') !== false
  };
}

/* 单独改过的场次：liveId → 切不切（[liveId, 切不切]，新的在前，只留最近的一些） */
function readPickList(): Array<[string, boolean]> {
  const saved: unknown = readJson<unknown>(PICKS_KEY, []);

  if (!Array.isArray(saved)) return [];

  return saved.filter((item: unknown): item is [string, boolean] =>
    Array.isArray(item) && typeof item[0] === 'string' && typeof item[1] === 'boolean');
}

export function stagePicks(): Record<string, boolean> {
  return Object.fromEntries(readPickList());
}

/* 单独改一场；cut 传 undefined 是不单独定了，照规矩来 */
export function setStagePick(liveId: string, cut: boolean | undefined): void {
  const rest: Array<[string, boolean]> = readPickList().filter(([id]: [string, boolean]): boolean => id !== liveId);

  writeJson(PICKS_KEY, (cut === undefined ? rest : [[liveId, cut] as [string, boolean], ...rest]).slice(0, PICKS_MAX));

  for (const listener of listeners) listener();
}

export function onStagePicksChange(listener: () => void): () => void {
  listeners.add(listener);

  return (): void => {
    listeners.delete(listener);
  };
}

/* 这一场切不切，为什么 */
export function wantOf(show: PlanShow, rule: StageRule, picks: Record<string, boolean>): StageWant {
  const team: string | undefined = showTeam(show);
  const special: boolean = team === undefined && isSpecialShow(show); // 认得出队的照队伍算，不算特殊公演
  const byTeam: boolean = team !== undefined && rule.teams.includes(team);
  const byRule: boolean = byTeam || (rule.special && special);
  const picked: boolean | undefined = picks[show.liveId];

  if (picked !== undefined && picked !== byRule) return { cut: picked, reason: picked ? 'picked' : 'unpicked', team, special };

  return { cut: byRule, reason: byTeam ? 'team' : (byRule ? 'special' : 'none'), team, special };
}

/* 按现在的设置和单独改过的：这一场切不切 */
export function stageWant(show: PlanShow): StageWant {
  return wantOf(show, stageRule(), stagePicks());
}
