import { requestOpenLiveList, type OpenLiveList } from '@48tools-api/48';
import { SNH48_GROUP_ID, STAGE_VENUES, mergeStageLists, recentStageShows, type ShowInfo, type StageVenue } from './gongyanSchedule';

/**
 * 公演排期的列表：SNH48 的场次，加上别的剧场（BEJ48、GNZ48、CKG48、CGT48）的巡演（规则见 ./gongyanSchedule 的 mergeStageLists）。
 * 按团分开取：不传 groupId 的「全团」列表只给最近 20 场，后面的巡演会漏掉，也看不出是在哪个剧场演的。
 * SNH48 的取不到算失败；别的团的取不到只少几场巡演，不影响 SNH48 的。
 * 接入点：./gongyanWatcher（每分钟看有没有开播）、./GongyanPage（排期）。
 */
export async function requestStageShows(record: boolean): Promise<Array<ShowInfo>> {
  const results: Array<PromiseSettledResult<OpenLiveList>> = await Promise.allSettled(
    STAGE_VENUES.map((venue: StageVenue): Promise<OpenLiveList> => requestOpenLiveList({ groupId: venue.groupId, record })));
  const lists: Array<{ groupId: number; list: Array<ShowInfo> }> = [];

  results.forEach((result: PromiseSettledResult<OpenLiveList>, index: number): void => {
    const { groupId, name }: StageVenue = STAGE_VENUES[index];
    const list: Array<ShowInfo> | undefined = result.status === 'fulfilled'
      ? (result.value?.content?.liveList as Array<ShowInfo> | undefined) : undefined;

    if (list) {
      lists.push({ groupId, list });
    } else if (groupId === SNH48_GROUP_ID) {
      throw result.status === 'rejected' ? result.reason : new Error('公演列表取不到');
    } else {
      console.warn(`公演排期：${ name } 的列表取不到，这次不看它的巡演`, result.status === 'rejected' ? result.reason : result.value);
    }
  });

  return record ? recentStageShows(mergeStageLists(lists)) : mergeStageLists(lists);
}
