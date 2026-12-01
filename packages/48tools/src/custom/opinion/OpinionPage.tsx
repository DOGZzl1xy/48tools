import { useEffect, useState, type ReactElement, type Dispatch as D, type SetStateAction as S } from 'react';
import { Button, Image, Spin, Switch, Tooltip } from 'antd';
import { ReloadOutlined as IconReloadOutlined, LoadingOutlined as IconLoadingOutlined } from '@ant-design/icons';
import '../room/room.global.sass'; // 队伍的小标签、标题栏、消息气泡和房间消息用同一套（.room-team、.room-chat-header、.room-bubble……）
import './opinion.global.sass';
import { BEIJING, formatInZone } from '../time/timeZone';
import { formatLastSeen } from '../room/presenceStore';
import { emojiText } from '../room/emojiText';
import VoicePlayer from '../transcribe/VoicePlayer';
import {
  healthParts,
  isActive,
  listIncidents,
  memberNames,
  messageParts,
  segmentTitle,
  shortNames,
  updateKindText,
  type OpinionDetail,
  type OpinionIncident,
  type OpinionMedia,
  type OpinionMember,
  type OpinionMessage,
  type OpinionMessageParts,
  type OpinionSegment,
  type OpinionUpdate
} from './opinionCore';
import {
  enterOpinionPage,
  leaveOpinionPage,
  setOpinionMinor,
  setOpinionOpen,
  useOpinionState,
  type OpinionDetailEntry,
  type OpinionState
} from './opinionStore';
import { loadOpinionDetail, pollOpinion } from './opinionWatcher';

/**
 * 「舆情监测」页面：成员在口袋48 自己房间里说的话里，服务器判出来的事（成员之间的矛盾、对公司不满、道歉澄清、
 * 情绪崩溃、去留、和粉丝起冲突）。
 * 左右两栏，尺寸、选中和悬停的样子和房间消息、切片页面一致：
 *   - 左边：服务现在怎么样、上次什么时候拉的、「刷新」（马上拉一次）；下面是事件，分「进行中」「已了结」，
 *     每一件前面的方块是严重度（主题色越实越严重），刚提醒过的右上角有一个点
 *   - 右边：选中的那一件。最新进展、时间线、每一段的原话（原话像房间消息一样用气泡显示）；进页面时默认选最近有动静的那件。
 *     图片直接显示，语音有播放条和服务器转出来的字（见 MessageBody）；详情每次点开都现取（地址和转出来的字是服务器后补的）
 * 时间一律按北京时间（用户定的），不跟着设置里的时区变。
 * 数据由 ./opinionWatcher 每 30 分钟拉一次，这个页面只是显示。
 * 接入点：pages/48/Index.tsx 的 Opinion 路由；入口是侧边栏的「舆情监测」。
 */
const NOW_EVERY_MS: number = 30_000;

/* 现在几点（半分钟更新一次）：进行中还是已了结、今天还是昨天都按它算 */
function useNow(): number {
  const [now, setNow]: [number, D<S<number>>] = useState((): number => Date.now());

  useEffect(function(): () => void {
    const timer: number = window.setInterval((): void => setNow(Date.now()), NOW_EVERY_MS);

    return (): void => window.clearInterval(timer);
  }, []);

  return now;
}

function bj(ms: number, format: string = 'MM-DD HH:mm'): string {
  return formatInZone(ms, BEIJING, format);
}

function level(value: number): number {
  return Math.max(1, Math.min(5, Math.round(value) || 1));
}

/* 严重度的方块：主题色越实越严重 */
function SeverityTile(props: { readonly value: number; readonly fresh?: boolean }): ReactElement {
  return (
    <span className={ `opinion-tile is-${ level(props.value) }` } role="img" aria-label={ `严重度 ${ level(props.value) }` }>
      { level(props.value) }
      { props.fresh ? <i className="opinion-fresh" title="刚提醒过，还没看" /> : null }
    </span>
  );
}

function SeverityChip(props: { readonly value: number }): ReactElement {
  return <span className={ `opinion-sev is-${ level(props.value) }` }>严重度 { level(props.value) }</span>;
}

/* 左边的一行 */
function IncidentItem(props: {
  readonly incident: OpinionIncident; readonly now: number; readonly fresh: boolean; readonly open: boolean; onOpen(id: number): void;
}): ReactElement {
  const { incident, now, fresh, open, onOpen }: {
    readonly incident: OpinionIncident; readonly now: number; readonly fresh: boolean; readonly open: boolean; onOpen(id: number): void;
  } = props;
  const single: OpinionMember | undefined = incident.members.length === 1 ? incident.members[0] : undefined;

  return (
    <button className={ `opinion-item${ open ? ' is-active' : '' }${ isActive(incident, now) ? '' : ' is-ended' }` }
      type="button"
      aria-current={ open ? 'true' : undefined }
      onClick={ (): void => onOpen(incident.id) }
    >
      <SeverityTile value={ incident.severity } fresh={ fresh } />
      <span className="opinion-item-text">
        <span className="opinion-item-head">
          <b>{ shortNames(incident) }</b>
          { single?.team ? <span className="room-team">{ single.team }</span> : null }
          <time title={ `最近一次动静：${ incident.lastBj }（北京时间）` }>{ formatLastSeen(incident.lastAt, now, BEIJING) }</time>
        </span>
        <span className="opinion-item-summary">
          <em>{ incident.category }</em>
          { incident.summary }
        </span>
      </span>
    </button>
  );
}

/* 时间线上的一条；和上面「最新进展」一样的话不再写一遍 */
function TimelineItem(props: { readonly update: OpinionUpdate; readonly headline: string }): ReactElement {
  const { update, headline }: { readonly update: OpinionUpdate; readonly headline: string } = props;

  return (
    <li className={ `opinion-update${ update.alert ? ' is-alert' : '' }` }>
      <span className="opinion-update-head">
        <b>{ updateKindText(update.kind) }</b>
        <SeverityChip value={ update.severity } />
        <span>{ update.category }</span>
        { update.alert ? <span className="opinion-alerted">提醒了</span> : null }
        <time title={ `${ update.bj }（北京时间）` }>{ bj(update.t) }</time>
      </span>
      { update.summary && update.summary !== headline ? <span className="opinion-update-text">{ update.summary }</span> : null }
      { update.quote && update.summary !== headline ? <span className="opinion-update-quote">「{ emojiText(update.quote) }」</span> : null }
    </li>
  );
}

/**
 * 一句原话的气泡。图片直接显示（点开看大图），看图的描述和图里的字是下面的小字；
 * 语音是和房间消息一样的播放条，下面是服务器转出来的字（机器转的，可能有同音错字）；语音回复上面还有粉丝的那一句。
 * 图片、语音加载不出来时退回显示原来的文字。
 */
function MessageBody(props: { readonly message: OpinionMessage }): ReactElement {
  const { message }: { readonly message: OpinionMessage } = props;
  const parts: OpinionMessageParts = messageParts(message);
  const [failedUrl, setFailedUrl]: [string | undefined, D<S<string | undefined>>] = useState<string | undefined>(undefined);
  const media: OpinionMedia | undefined = parts.media && parts.media.url !== failedUrl ? parts.media : undefined; // 地址换了（服务器补上了新的）就再试
  const typeTag: ReactElement | null = message.type && message.type !== 'TEXT' && !parts.quote ? <i className="opinion-type">{ message.type }</i> : null;
  const quote: ReactElement | null = parts.quote ? <blockquote className="room-quote">{ emojiText(parts.quote) }</blockquote> : null;

  if (media?.kind === 'image') {
    return (
      <div className="room-plain opinion-image">
        { quote }
        <Image className="room-image" src={ media.url } loading="lazy" alt={ parts.text || '图片' } onError={ (): void => setFailedUrl(media.url) } />
        {
          parts.text || parts.words ? (
            <p className="opinion-caption" title="看图模型写的描述，图里的字是从图上抄下来的，不一定是她自己说的话">
              { parts.text ? <span>{ parts.text }</span> : null }
              { parts.words ? <span className="opinion-caption-words">图里的字：「{ parts.words }」</span> : null }
            </p>
          ) : null
        }
      </div>
    );
  }

  if (media?.kind === 'audio') {
    return (
      <div className="room-bubble">
        { quote }
        <div className="room-voice">
          <VoicePlayer src={ media.url } duration={ media.duration ? media.duration * 1_000 : undefined } onError={ (): void => setFailedUrl(media.url) } />
          {
            parts.text ? (
              <div className="room-voice-result">
                <div className="room-voice-text" title="机器转出来的字，可能有同音错字">
                  { parts.machine ? <i className="opinion-type">转写</i> : null }
                  { emojiText(parts.text) }
                </div>
              </div>
            ) : null
          }
        </div>
      </div>
    );
  }

  // 文字；或者图片、语音的地址还没拿到、加载不出来：显示原来的文字
  return (
    <div className="room-bubble">
      { quote }
      <p className="room-text">
        { typeTag }
        { emojiText(parts.media ? parts.fallback : parts.text) }
        { parts.media ? <small className="opinion-media-failed">（{ parts.media.kind === 'image' ? '图片' : '语音' }没加载出来）</small> : null }
      </p>
    </div>
  );
}

/* 一段原话：上面一条写这一段是什么，下面像房间消息一样一句一个气泡 */
function SegmentBlock(props: { readonly segment: OpinionSegment }): ReactElement {
  const { segment }: { readonly segment: OpinionSegment } = props;
  const sameDay: boolean = bj(segment.startAt, 'MM-DD') === bj(segment.endAt, 'MM-DD');
  const several: boolean = segment.kind !== 'member'; // 好几位成员的段：换人说话时写上名字
  const count: string = segment.messages.length < segment.count ? `${ segment.count } 条，这里是前 ${ segment.messages.length } 条` : `${ segment.count } 条`;

  return (
    <section className="opinion-segment">
      <div className="room-day" title={ `${ segment.startBj } ～ ${ segment.endBj }（北京时间）` }>
        <span>{ segmentTitle(segment) } · { bj(segment.startAt) }～{ bj(segment.endAt, sameDay ? 'HH:mm' : 'MM-DD HH:mm') } · { count }</span>
      </div>
      {
        segment.messages.map((message: OpinionMessage, index: number): ReactElement => {
          const first: boolean = index === 0 || segment.messages[index - 1].serverId !== message.serverId;

          return (
            <div key={ `${ message.t }-${ index }` } className={ `room-message${ first ? ' is-first' : '' }` }>
              <div className="room-message-main">
                { several && first ? <div className="room-sender">{ message.member }</div> : null }
                <div className="room-message-row">
                  <MessageBody message={ message } />
                  <time title={ `${ message.bj }（北京时间）` }>{ bj(message.t, 'HH:mm') }</time>
                </div>
              </div>
            </div>
          );
        })
      }
    </section>
  );
}

/* 右边：选中的那一件 */
function DetailPane(props: {
  readonly incident: OpinionIncident; readonly entry: OpinionDetailEntry | undefined; readonly now: number;
}): ReactElement {
  const { incident, entry, now }: {
    readonly incident: OpinionIncident; readonly entry: OpinionDetailEntry | undefined; readonly now: number;
  } = props;
  const detail: OpinionDetail | undefined = entry?.data;
  const shown: OpinionIncident = detail ?? incident;
  const active: boolean = isActive(shown, now);
  const segments: Array<OpinionSegment> = [...(detail?.segments ?? [])].sort((a: OpinionSegment, b: OpinionSegment): number => a.startAt - b.startAt);

  return (
    <section className="room-chat">
      <header className="room-chat-header">
        <SeverityTile value={ shown.severity } />
        <div className="room-chat-title">
          <b className="opinion-title-names" title={ memberNames(shown) }>
            {
              shown.members.length === 0 ? <span>成员</span> : shown.members.map((member: OpinionMember): ReactElement => (
                <span key={ member.serverId } className="opinion-title-member">
                  { member.name }
                  { member.team ? <span className="room-team">{ member.team }</span> : null }
                </span>
              ))
            }
          </b>
          <small>
            <span className={ `room-chat-status ${ active ? 'is-online' : 'is-offline' }` }>{ active ? '进行中' : '已了结' }</span>
            <span className="opinion-title-meta">{ shown.category } · { bj(shown.startAt) } 开始 · { shown.episodes } 段</span>
          </small>
        </div>
      </header>
      <div className="room-scroll">
        <div className="opinion-detail">
          <div className="opinion-headline">
            <p>{ shown.summary }</p>
            { shown.quote ? <blockquote className="room-quote">{ emojiText(shown.quote) }</blockquote> : null }
            <small>
              最近一次动静 { formatLastSeen(shown.lastAt, now, BEIJING) }。
              { active ? `到 ${ bj(shown.activeUntil) } 还没有新的动静就算了结，之后再有人说起来会记成新的一件。` : `${ bj(shown.activeUntil) } 了结。` }
            </small>
          </div>

          <h3>时间线</h3>
          <ol className="opinion-timeline">
            {
              shown.updates.map((update: OpinionUpdate, index: number): ReactElement => (
                <TimelineItem key={ `${ update.t }-${ index }` } update={ update } headline={ shown.summary } />
              ))
            }
          </ol>

          <h3>
            原话
            { detail && entry?.loading ? <IconLoadingOutlined className="opinion-reloading" aria-label="正在重新取" /> : null }
          </h3>
          {
            entry?.error ? (
              <div className="opinion-error" role="alert">
                { detail ? '这一次没取到最新的，下面是上次取的' : '原话没取到' }：{ entry.error }
                <Button size="small" onClick={ (): unknown => loadOpinionDetail(incident.id) }>再取一次</Button>
              </div>
            ) : null
          }
          { detail ? segments.map((segment: OpinionSegment): ReactElement => <SegmentBlock key={ segment.id } segment={ segment } />) : null }
          { !detail && !entry?.error ? <div className="room-status"><Spin size="small" />正在取原话</div> : null }
          { detail && segments.length === 0 ? <div className="room-status">这件事没有挂着的段。</div> : null }
        </div>
      </div>
    </section>
  );
}

function OpinionPage(props: {}): ReactElement {
  const state: OpinionState = useOpinionState();
  const now: number = useNow();
  const { configured, incidents, fresh, minor, polling, lastOkAt, error, health, openId, details }: OpinionState = state;
  const shown: Array<OpinionIncident> = listIncidents(incidents, minor);
  const active: Array<OpinionIncident> = shown.filter((item: OpinionIncident): boolean => isActive(item, now));
  const ended: Array<OpinionIncident> = shown.filter((item: OpinionIncident): boolean => !isActive(item, now));
  const hidden: number = incidents.length - listIncidents(incidents, false).length;
  const currentId: number | undefined = openId ?? shown[0]?.id; // 没点过就看最近有动静的那件
  const opened: OpinionIncident | undefined = currentId === undefined ? undefined : incidents.find((item: OpinionIncident): boolean => item.id === currentId);
  const openEntry: OpinionDetailEntry | undefined = currentId === undefined ? undefined : details[currentId];
  const hasOpened: boolean = opened !== undefined;
  const staleDetail: boolean = Boolean(openEntry?.stale) && !openEntry?.loading;
  const down: boolean = health?.connected === false;
  const statusTip: Array<string> = [
    ...healthParts(health),
    ...(health?.lastMessageAt ? [`最近一条消息 ${ formatLastSeen(health.lastMessageAt, now, BEIJING) }`] : []),
    '每 30 分钟自动拉一次，到了提醒线（严重度 3）弹一次提醒',
    '时间都是北京时间'
  ];

  // 打开页面就算看过了：侧边栏上的数字清掉
  useEffect(function(): () => void {
    enterOpinionPage();

    return (): void => leaveOpinionPage();
  }, []);

  // 选中一件（包括进页面时默认选中的那件）：每次都现取。图片、语音的地址和转出来的字是服务器后补的，
  // 补上以后这件事不会在列表里再出现一次，所以不能一直用上次取的；重新取的时候上次的先显示着
  useEffect(function(): void {
    if (hasOpened && currentId !== undefined) void loadOpinionDetail(currentId);
  }, [hasOpened, currentId]);

  // 开着的时候这件事又有了变化（定时拉到了新的）：重新取
  useEffect(function(): void {
    if (staleDetail && currentId !== undefined) void loadOpinionDetail(currentId);
  }, [staleDetail, currentId]);

  // 再点一下已经开着的那件：也重新取一次
  function handleOpen(id: number): void {
    setOpinionOpen(id);

    if (id === currentId) void loadOpinionDetail(id);
  }

  if (!configured) {
    return (
      <div className="opinion">
        <div className="opinion-center opinion-unconfigured">
          <b>舆情监测没有启用</b>
          <p>
            这个功能要连自己搭的舆情服务，这台电脑上还没有配置。
            配置写在本机的 local/pocket48.json 里（presenceUrl、presenceKey、presenceCertPin，和成员在线状态用的是同一份），写好以后重启程序。
          </p>
        </div>
      </div>
    );
  }

  function renderGroup(title: string, list: Array<OpinionIncident>): ReactElement | null {
    if (list.length === 0) return null;

    return (
      <>
        <div className="room-side-title">
          { title }
          <span>{ list.length }</span>
        </div>
        {
          list.map((item: OpinionIncident): ReactElement => (
            <IncidentItem key={ item.id }
              incident={ item }
              now={ now }
              fresh={ fresh.includes(item.id) }
              open={ item.id === currentId }
              onOpen={ handleOpen }
            />
          ))
        }
      </>
    );
  }

  return (
    <div className="opinion">
      <aside className="opinion-side">
        <div className="opinion-side-top">
          <b>舆情监测</b>
          <Tooltip title={ polling ? '正在拉取' : '马上拉一次' } placement="bottom" mouseEnterDelay={ 0.4 }>
            <button className="room-side-toggle opinion-refresh" type="button" aria-label="刷新" disabled={ polling } onClick={ (): unknown => pollOpinion() }>
              { polling ? <IconLoadingOutlined /> : <IconReloadOutlined /> }
            </button>
          </Tooltip>
        </div>
        <Tooltip placement="bottomLeft"
          mouseEnterDelay={ 0.3 }
          title={ <span className="opinion-tip">{ statusTip.map((text: string): ReactElement => <span key={ text }>{ text }</span>) }</span> }
        >
          <div className={ `opinion-status${ error || down ? ' is-down' : '' }` }>
            <i />
            <span>
              { error ? '这一次没拉成' : (down ? '服务没连上口袋48' : (health ? '服务在线' : (polling ? '正在拉取' : '还没有拉到过'))) }
              { lastOkAt ? ` · 上次拉取 ${ formatLastSeen(lastOkAt, now, BEIJING) }` : '' }
            </span>
          </div>
        </Tooltip>
        {
          error ? (
            <div className="opinion-error" role="alert">
              { error.text }
              <small>{ formatLastSeen(error.at, now, BEIJING) } 没拉成，下面是之前拉到的。</small>
            </div>
          ) : null
        }
        <div className="room-side-list">
          { renderGroup('进行中', active) }
          { renderGroup('已了结', ended) }
          {
            shown.length === 0
              ? <div className="room-side-empty">{ lastOkAt || incidents.length > 0 ? '最近没有到提醒线的事。' : (polling ? '正在拉取…' : '还没有拉到过数据。') }</div>
              : null
          }
        </div>
        <label className="opinion-minor">
          <Switch size="small" checked={ minor } aria-label="也显示没到提醒线的" onChange={ setOpinionMinor } />
          <span>也显示没到提醒线的{ hidden > 0 ? `（${ hidden } 件）` : '' }</span>
        </label>
      </aside>
      {
        opened
          ? <DetailPane incident={ opened } entry={ openEntry } now={ now } />
          : <section className="room-chat opinion-center"><p>{ incidents.length > 0 ? '左边选一件看时间线和原话。' : '有事了会列在左边。' }</p></section>
      }
    </div>
  );
}

export default OpinionPage;
