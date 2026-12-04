import * as path from 'node:path';
import { useEffect, useState, useSyncExternalStore, type ReactElement, type Dispatch as D, type SetStateAction as S } from 'react';
import { Link } from 'react-router';
import { App, Button, Checkbox, Switch, Tooltip } from 'antd';
import type { useAppProps } from 'antd/es/app/context';
import { ReloadOutlined as IconReloadOutlined } from '@ant-design/icons';
import '../settings/settings.global.sass'; // 页面的边距、标题、小标题和设置页一样
import '../room/room.global.sass';         // 队伍的小标签（.room-team）
import './gongyan.global.sass';
import { showTime } from '../time/appTime';
import { useTimeZone } from '../time/appTime';
import { setSetting, useSettingOverrides, type CustomSettings } from '../settings/settingsStore';
import { useQueueTasks, type QueueTask } from '../downloadQueue/downloadQueue';
import { highlightTaskId } from '../highlight/highlightTask';
import { findKeys, pickKey } from '../highlight/highlightShow';
import { SNH48_GROUP_ID, stageRoomOf, venueOf, type ShowInfo, type StageVenue } from './gongyanSchedule';
import { requestStageShows } from './gongyanList';
import { STAGE_TEAMS, onStagePicksChange, setStagePick, stagePicks, stageRule, wantOf, type StageRule, type StageWant } from './gongyanPlan';
import { MANIFEST, findRecordingDir, recordingState, type RecordingState } from './gongyanFiles';
import { gongyanBaseDir } from './gongyanWatcher';
import { isGongyanRecording, type GongyanManifest } from './gongyanRecorder';
import { startGongyanHighlight } from './gongyanHighlight';
import { startStageReplayHighlight } from './gongyanReplay';
import RecapPanel from '../recap/RecapPanel';
import { clipsDone, useRecapVersion } from '../recap/recapTask';
import { readRecapSync } from '../recap/recapFiles';

/**
 * 「公演排期」页面：SNH48 接下来的公演和最近演完的公演（加上在别的剧场开的巡演，见 ./gongyanList），每一场切不切在这里定（用户 2026-11-28 定的）。
 *   - 上面：哪些队「必须切」、不属于哪个队的特殊公演切不切（./gongyanPlan 的规矩，存在设置里）
 *   - 接下来的：每一场一个开关，默认照规矩，可以单独改。开着的开播时录 B 站的视频和弹幕、录完自动找爆点；关着的只抓弹幕
 *   - 最近演完的：本机有什么（找过爆点了、有录像、只有弹幕、什么都没有）和能做什么（切片、用口袋48 的录播补切）
 * 列表是口袋48 的公演列表（SNH48 的全部，别的团只要巡演），名字原样显示，不去理解它；别的剧场的标出是哪个剧场（录那个团的 B 站直播间），
 * 杭州剧场没有直播，标「没有直播」、不能切。
 * 接入点：pages/48/Index.tsx 的 Gongyan 路由；入口是侧边栏的「公演排期」。
 */
type StageShow = ShowInfo & { stime: string };

const reasonText: Record<StageWant['reason'], string> = {
  team: '必须切的队',
  special: '特殊公演',
  picked: '你勾上的',
  unpicked: '你取消的',
  none: '不切，只抓弹幕'
};

const stateText: Record<RecordingState | 'none', string> = {
  clips: '找过爆点了',
  video: '有录像，还没切',
  danmu: '只有弹幕，没有视频',
  empty: '本机没有录像',
  none: '本机没有录像'
};

let picksVersion: number = 0;

onStagePicksChange((): void => {
  picksVersion += 1;
});

function usePicksVersion(): number {
  return useSyncExternalStore(onStagePicksChange, (): number => picksVersion);
}

/* 这一场是不是正在下载、找爆点、切片 */
function busyTask(tasks: Array<QueueTask>, liveId: string): QueueTask | undefined {
  const ids: Array<string> = [...findKeys({ liveId }), pickKey({ liveId })].map(highlightTaskId);

  return tasks.find((task: QueueTask): boolean => task.status === 'running' && ids.includes(task.id));
}

function ShowText(props: { readonly show: StageShow; readonly want: StageWant }): ReactElement {
  const { show, want }: { readonly show: StageShow; readonly want: StageWant } = props;
  const venue: StageVenue = venueOf(show);

  return (
    <div className="gongyan-show">
      <time>{ showTime(show.stime, 'MM-DD HH:mm') }</time>
      <div className="gongyan-show-text">
        <b>
          { show.title }
          { want.team ? <span className="room-team">{ want.team }</span> : null }
          { want.special ? <span className="room-team gongyan-special">特殊</span> : null }
          { venue.groupId === SNH48_GROUP_ID ? null : <span className="room-team gongyan-special">{ venue.name } 剧场</span> }
        </b>
        <small>{ show.subTitle }</small>
      </div>
    </div>
  );
}

/* 还没演、正在演的一行 */
function ComingRow(props: { readonly show: StageShow; readonly want: StageWant }): ReactElement {
  const { show, want }: { readonly show: StageShow; readonly want: StageWant } = props;
  const live: boolean = Number(show.status) === 2;
  const capturing: boolean = live && isGongyanRecording(show.liveId);
  const venue: StageVenue = venueOf(show);

  if (stageRoomOf(show) === undefined) {
    return (
      <li className="gongyan-row">
        <ShowText show={ show } want={ want } />
        <span className="gongyan-note">没有直播（杭州剧场），录不了</span>
        <Switch checked={ false } disabled={ true } checkedChildren="切" unCheckedChildren="不切" aria-label={ `${ show.title } 没有直播` } />
      </li>
    );
  }

  return (
    <li className="gongyan-row">
      <ShowText show={ show } want={ want } />
      <span className="gongyan-note">
        { live ? <i className="gongyan-live">直播中</i> : null }
        { live && capturing ? '已经开始了，这一场不能再改' : reasonText[want.reason] }
      </span>
      <Tooltip title={ capturing ? undefined : (want.cut ? `开播时录 B 站 ${ venue.name } 直播间的视频和弹幕，录完自动找爆点` : `开播时只抓 B 站 ${ venue.name } 直播间的弹幕，演完可以用口袋48 的录播补切`) }>
        <Switch checked={ want.cut }
          disabled={ capturing }
          checkedChildren="切"
          unCheckedChildren="不切"
          aria-label={ `${ show.title } 切不切` }
          onChange={ (checked: boolean): void => setStagePick(show.liveId, checked) }
        />
      </Tooltip>
    </li>
  );
}

/* 演完了的一行 */
function PastRow(props: {
  readonly show: StageShow; readonly want: StageWant; readonly task: QueueTask | undefined; onDone(): void;
}): ReactElement {
  const { show, want, task, onDone }: {
    readonly show: StageShow; readonly want: StageWant; readonly task: QueueTask | undefined; onDone(): void;
  } = props;
  const { message: messageApi }: useAppProps = App.useApp();
  const baseDir: string | undefined = gongyanBaseDir();
  const recorded: { dir: string; manifest: GongyanManifest } | undefined = baseDir ? findRecordingDir(baseDir, show.liveId) : undefined;
  const state: RecordingState | 'none' = recorded ? recordingState(recorded.dir, recorded.manifest) : 'none';
  const [recapOpen, setRecapOpen]: [boolean, D<S<boolean>>] = useState(false);

  useRecapVersion();

  function start(reason: string | undefined, ok: string): void {
    reason ? messageApi.warning(reason) : messageApi.success(ok);
    onDone();
  }

  async function handleCutClick(): Promise<void> {
    if (!recorded) return;

    start(await startGongyanHighlight(path.join(recorded.dir, MANIFEST)), '加到队列了：找完爆点在「切片」页面挑');
  }

  function handleReplayClick(): void {
    start(startStageReplayHighlight(show), state === 'danmu'
      ? '加到队列了：先下载口袋48 的公演录播，配上 B 站抓的弹幕，再找爆点'
      : '加到队列了：先下载口袋48 的公演录播，再找爆点（这一场没有弹幕）');
  }

  let action: ReactElement | null;

  if (!recorded && !task && stageRoomOf(show) === undefined) {
    action = null; // 杭州剧场：没有直播，也没有录播
  } else if (task) {
    action = <span className="gongyan-note is-running">{ Math.floor(task.percent ?? 0) }%　{ task.detail }</span>;
  } else if (state === 'clips') {
    // 公演切片做完了：可以做速报（../recap）；没做完就只有去切片页
    const recapStatus: string | undefined = recorded ? readRecapSync(recorded.dir)?.status : undefined;
    const canRecap: boolean = Boolean(recorded && clipsDone(recorded.dir));

    action = (
      <span className="gongyan-actions">
        <Link to="/48/Highlights"><Button>去切片页</Button></Link>
        { canRecap && (
          <Tooltip title="公演日速报：公演集锦 + 演完后的直播 + 当天的口袋房间">
            <Button type={ recapStatus === 'waiting' ? 'primary' : 'default' } onClick={ (): void => setRecapOpen(true) }>
              { recapStatus === 'done' ? '速报 ✓' : (recapStatus === 'waiting' ? '挑速报' : '速报') }
            </Button>
          </Tooltip>
        ) }
      </span>
    );
  } else if (state === 'video') {
    action = <Button type={ want.cut ? 'primary' : 'default' } onClick={ handleCutClick }>切片</Button>;
  } else {
    action = (
      <Tooltip title={ state === 'danmu' ? '下载口袋48 的公演录播，配上 B 站抓的弹幕' : '下载口袋48 的公演录播；这一场没抓弹幕，成片里没有弹幕' }>
        <Button onClick={ handleReplayClick }>补切</Button>
      </Tooltip>
    );
  }

  return (
    <li className="gongyan-row">
      <ShowText show={ show } want={ want } />
      <span className="gongyan-note">{ task ? null : (action ? stateText[state] : '没有直播（杭州剧场）') }</span>
      { action }
      { recapOpen && recorded && <RecapPanel showDir={ recorded.dir } title={ `${ show.title }` } onClose={ (): void => setRecapOpen(false) } /> }
    </li>
  );
}

function GongyanPage(props: {}): ReactElement {
  const { message: messageApi }: useAppProps = App.useApp();
  const overrides: CustomSettings = useSettingOverrides();
  const tasks: Array<QueueTask> = useQueueTasks();
  const [coming, setComing]: [Array<StageShow>, D<S<Array<StageShow>>>] = useState([]);
  const [past, setPast]: [Array<StageShow>, D<S<Array<StageShow>>>] = useState([]);
  const [loading, setLoading]: [boolean, D<S<boolean>>] = useState(false);
  const [loaded, setLoaded]: [boolean, D<S<boolean>>] = useState(false);
  const [, setTick]: [number, D<S<number>>] = useState(0); // 点了切片、补切以后重新看一遍本机有什么

  usePicksVersion();
  useTimeZone();

  const rule: StageRule = stageRule(); // 设置变了会重新渲染（useSettingOverrides）
  const picks: Record<string, boolean> = stagePicks();

  async function load(): Promise<void> {
    setLoading(true);

    try {
      // 已经按开演时间排好了（./gongyanSchedule 的 mergeStageLists）
      const [next, done]: [Array<ShowInfo>, Array<ShowInfo>] = await Promise.all([requestStageShows(false), requestStageShows(true)]);

      setComing(next as Array<StageShow>);
      setPast([...(done as Array<StageShow>)].reverse());
      setLoaded(true);
    } catch (err) {
      console.error(err);
      messageApi.error('公演列表取不到（口袋48 的接口连不上时，看一下左下角的代理状态）');
    } finally {
      setLoading(false);
    }
  }

  useEffect(function(): void {
    void load();
  }, []);

  function handleTeamsChange(teams: Array<string>): void {
    setSetting('gongyanTeams', STAGE_TEAMS.filter((team: string): boolean => teams.includes(team)));
  }

  void overrides;

  return (
    <div className="settings gongyan">
      <header className="gongyan-head">
        <h1>公演排期</h1>
        <Button icon={ <IconReloadOutlined /> } loading={ loading } onClick={ (): unknown => load() }>刷新</Button>
      </header>
      <p className="gongyan-lead">
        SNH48 的公演（加上在别的剧场开的巡演）切不切在这里定。要切的场次开播时录 B 站的视频和弹幕（别的剧场的录那个团的直播间），录完自动找爆点；不切的只抓弹幕，演完以后想切可以用口袋48 的录播补。
      </p>

      <section>
        <h2>规矩</h2>
        <div className="settings-row">
          <div className="settings-row-label">
            <b>必须切的队伍</b>
            <small>这些队的场次都切，包括它们的生日、季度 MVP、首演、周年庆。</small>
          </div>
          <div className="settings-row-control">
            <Checkbox.Group options={ STAGE_TEAMS } value={ rule.teams } onChange={ handleTeamsChange } />
          </div>
        </div>
        <div className="settings-row">
          <div className="settings-row-label">
            <b>特殊公演也切</b>
            <small>不属于哪一个队的场次：主题公演、巡演、几个队一起演的、新生公演的首秀和千秋乐。平常的新生公演不算。</small>
          </div>
          <div className="settings-row-control">
            <Switch checked={ rule.special } onChange={ (checked: boolean): void => setSetting('gongyanSpecial', checked ? undefined : false) } />
          </div>
        </div>
      </section>

      <section>
        <h2>接下来的</h2>
        <ul className="gongyan-list">
          { coming.map((show: StageShow): ReactElement => <ComingRow key={ show.liveId } show={ show } want={ wantOf(show, rule, picks) } />) }
        </ul>
        { loaded && coming.length === 0 ? <div className="gongyan-empty">口袋48 还没放出接下来的排期（一般提前几天才有）。</div> : null }
      </section>

      <section>
        <h2>最近演完的</h2>
        <ul className="gongyan-list">
          {
            past.map((show: StageShow): ReactElement => (
              <PastRow key={ show.liveId }
                show={ show }
                want={ wantOf(show, rule, picks) }
                task={ busyTask(tasks, show.liveId) }
                onDone={ (): void => setTick((tick: number): number => tick + 1) }
              />
            ))
          }
        </ul>
        { loaded && past.length === 0 ? <div className="gongyan-empty">没有演完的场次。</div> : null }
      </section>
    </div>
  );
}

export default GongyanPage;
