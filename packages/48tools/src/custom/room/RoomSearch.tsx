import { useEffect, useRef, useState, type ReactElement, type RefObject, type ChangeEvent, type Dispatch as D, type SetStateAction as S } from 'react';
import { Drawer, Empty, Input, Spin } from 'antd';
import { SearchOutlined as IconSearchOutlined } from '@ant-design/icons';
import type { Dayjs } from 'dayjs';
import type { CustomMessageV2 } from '@48tools-api/48';
import { mp4Source } from '../../utils/snh48';
import { getAllTranscripts, searchServerVoices } from '../transcribe/transcriptCache';
import { pickTranscript, type ServerVoiceRecord } from '../transcribe/serverVoiceCore';
import VoicePlayer from '../transcribe/VoicePlayer';
import { searchRoomCache, readRoomCacheBetween, firstCachedSince, type RoomStream } from './roomCache';
import { keyOf, type RoomMember } from './roomStore';
import { matchMessage, messageText, senderName, snippet, voiceReplyOf, type VoiceReply } from './roomSearchText';
import ZonedDatePicker from '../time/ZonedDatePicker';
import { dayStart } from '../time/timeZone';
import { roomClock, type RoomClock } from './roomTime';

/**
 * 在一个房间的本地消息里搜索，或者跳到某一天（从右边滑出的面板）。
 *   - 搜索：在本机已经存下来的消息里找（看的是「只看成员」就搜成员的消息，「全部消息」就连粉丝的一起搜），
 *     能搜文字、回复、翻牌的提问和回答、发送者的名字，还有语音转好的文字（本机转的，和服务器转好拉下来的）。
 *     从新到旧最多列 MAX_RESULTS 条。
 *   - 服务器转好的语音是全团所有房间的：这个房间里有一条语音说到了要找的词，而那段聊天本机没存下来，
 *     也列出来（标着「这段聊天本机没存」，可以直接在这里听）；本机存了的照常点了跳过去。
 *   - 跳到某一天：跳到那一天的第一条消息；那天没有消息就跳到之后最近的一条。
 * 点一条结果后由 ChatView 把那里的消息读出来并滚过去（onJump）。文字消息只搜本机有的：没存下来的更早的消息搜不到。
 */
const MAX_RESULTS: number = 200;
const VOICE_TIME_SLACK: number = 15_000; // 服务器记的时间和消息自己的时间差不到两秒，找的时候前后放宽一些

interface RoomSearchProps {
  open: boolean;
  member: RoomMember;
  serverId?: number; // 这个房间在口袋里的编号（服务器转好的语音按它分房间）；还不知道时不搜那一部分
  mode: RoomStream;
  zone: string; // 时间按哪个时区
  onJump: (raw: CustomMessageV2) => void;
  onClose: () => void;
}

/**
 * 语音消息在转写缓存里的标识（和 MessageBubble 里用的一致），后面跟着语音地址（服务器转好的字是按地址存的）；
 * 不是语音返回空
 */
export function voiceKeysOf(raw: CustomMessageV2): Array<string | undefined> {
  const reply: VoiceReply | undefined = voiceReplyOf(raw.msgType as string, raw.bodys); // 语音回复

  if (reply) return [reply.url];

  try {
    if (raw.msgType === 'AUDIO') {
      const body: { md5?: string; url?: string } = JSON.parse(raw.bodys);

      return [body.md5, body.url];
    }

    if ((raw.msgType as string) === 'FLIPCARD_AUDIO') {
      const body: any = JSON.parse(raw.bodys);
      const info: any = body.filpCardInfo ?? body.flipCardInfo ?? body.filpCardAudioInfo ?? body.flipCardAudioInfo;

      return [mp4Source(JSON.parse(info.answer).url)];
    }
  } catch { /* 不是预期的格式：当成没有 */ }

  return [];
}

/**
 * 服务器转好的语音里，说到了要找的词、而那条消息本机没存下来的（从新到旧）。
 * 本机存了那条消息的不要：搜本机消息时已经看过它了（没搜到是因为本机自己转的字里没有这个词，以本机的为准）
 */
async function uncachedVoices(
  serverId: number,
  ownerId: number,
  mode: RoomStream,
  word: string,
  found: Array<CustomMessageV2>
): Promise<Array<ServerVoiceRecord>> {
  const lower: string = word.toLowerCase();
  const listed: Set<string | undefined> = new Set(found.flatMap(voiceKeysOf));
  const voices: Array<ServerVoiceRecord> = (await searchServerVoices(
    serverId, (voice: ServerVoiceRecord): boolean => voice.text.toLowerCase().includes(lower), MAX_RESULTS))
    .filter((voice: ServerVoiceRecord): boolean => !listed.has(voice.url));
  const cached: Array<boolean> = await Promise.all(voices.map(async (voice: ServerVoiceRecord): Promise<boolean> => (
    (await readRoomCacheBetween(mode, ownerId, voice.t - VOICE_TIME_SLACK, voice.t + VOICE_TIME_SLACK))
      .some((raw: CustomMessageV2): boolean => voiceKeysOf(raw).includes(voice.url)))));

  return voices.filter((voice: ServerVoiceRecord, index: number): boolean => !cached[index]);
}

interface ResultRow {
  raw?: CustomMessageV2;     // 本机存着的消息：点了跳过去
  voice?: ServerVoiceRecord; // 本机没存那段聊天的语音（服务器转好的）：直接在这里听
  time: number;
  key: string;
  clock: RoomClock;
  name: string;
  text: string;
}

function RoomSearch(props: RoomSearchProps): ReactElement {
  const { open, member, serverId, mode, zone, onJump, onClose }: RoomSearchProps = props;
  const [keyword, setKeyword]: [string, D<S<string>>] = useState('');
  const [rows, setRows]: [Array<ResultRow> | null, D<S<Array<ResultRow> | null>>] = useState<Array<ResultRow> | null>(null);
  const [searching, setSearching]: [boolean, D<S<boolean>>] = useState(false);
  const [dateHint, setDateHint]: [string, D<S<string>>] = useState('');
  const searchId: RefObject<number> = useRef(0);

  // 输入停下 0.4 秒后搜索
  useEffect(function(): (() => void) | void {
    const word: string = keyword.trim();
    const id: number = ++searchId.current;

    if (word === '' || !open) {
      setRows(null);
      setSearching(false);

      return;
    }

    const timer: number = window.setTimeout(async (): Promise<void> => {
      setSearching(true);

      const transcripts: Map<string, string> = await getAllTranscripts();

      function transcriptOf(raw: CustomMessageV2): string | undefined {
        return pickTranscript(transcripts, voiceKeysOf(raw));
      }

      const found: Array<CustomMessageV2> = await searchRoomCache(
        mode, member.ownerId, (raw: CustomMessageV2): boolean => matchMessage(raw, word, transcriptOf(raw)), MAX_RESULTS);
      const voices: Array<ServerVoiceRecord> = serverId === undefined ? [] : await uncachedVoices(serverId, member.ownerId, mode, word, found);

      if (id !== searchId.current) return;

      const messageRows: Array<ResultRow> = found.map((raw: CustomMessageV2): ResultRow => ({
        raw,
        time: raw.msgTime,
        key: keyOf(raw),
        clock: roomClock(raw.msgTime, zone),
        name: senderName(raw),
        text: snippet(messageText(raw, transcriptOf(raw)) || `[${ raw.msgType }]`, word)
      }));
      const voiceRows: Array<ResultRow> = voices.map((voice: ServerVoiceRecord): ResultRow => ({
        voice,
        time: voice.t,
        key: `voice:${ voice.url }`,
        clock: roomClock(voice.t, zone),
        name: member.name,
        text: snippet(voice.text, word)
      }));

      setRows([...messageRows, ...voiceRows].sort((a: ResultRow, b: ResultRow): number => b.time - a.time).slice(0, MAX_RESULTS));
      setSearching(false);
    }, 400);

    return (): void => window.clearTimeout(timer);
  }, [keyword, open, mode, member.ownerId, member.name, serverId, zone]);

  async function handleDateChange(value: Dayjs | null): Promise<void> {
    setDateHint('');

    if (!value) return;

    const dateText: string = value.format('YYYY-MM-DD');
    const raw: CustomMessageV2 | undefined = await firstCachedSince(mode, member.ownerId, dayStart(dateText, zone));

    if (!raw) {
      setDateHint('这一天和之后，本机都没有存下来的消息。');

      return;
    }

    const found: string = roomClock(raw.msgTime, zone).date;

    setDateHint(found === dateText ? '' : `${ dateText } 没有消息，已经跳到之后最近的一条（${ found }）。`);
    onJump(raw);
  }

  return (
    <Drawer title={ `在 ${ member.name } 的房间里查找` }
      open={ open }
      width={ 400 }
      mask={ false }
      destroyOnHidden={ true }
      onClose={ onClose }
    >
      <div className="room-find">
        <div className="room-find-label">跳到某一天</div>
        <ZonedDatePicker className="w-full" allowClear={ true } placeholder="选择日期" onChange={ handleDateChange } />
        { dateHint ? <p className="room-find-hint">{ dateHint }</p> : null }
        <div className="room-find-label">搜索消息</div>
        <Input allowClear={ true }
          autoFocus={ true }
          placeholder={ mode === 'all' ? '搜索内容或发送者（成员和粉丝的消息）' : '搜索内容（成员的消息、转好的语音）' }
          prefix={ <IconSearchOutlined /> }
          value={ keyword }
          onChange={ (event: ChangeEvent<HTMLInputElement>): void => setKeyword(event.target.value) }
        />
        <p className="room-find-hint">
          在本机已经存下来的消息里找；服务器转好的语音，那段聊天本机没存也找得到。
          { rows ? (rows.length >= MAX_RESULTS ? `只列出最新的 ${ MAX_RESULTS } 条。` : `找到 ${ rows.length } 条。`) : '' }
          { searching ? <Spin className="ml-[8px]" size="small" /> : null }
        </p>
        <div className="room-find-list">
          {
            (rows ?? []).map((row: ResultRow): ReactElement => (row.raw ? (
              <button key={ row.key } className="room-find-item" type="button" onClick={ (): void => onJump(row.raw!) }>
                <small>
                  <b>{ row.name }</b>
                  { row.clock.date } { row.clock.time }
                </small>
                <span>{ row.text }</span>
              </button>
            ) : (
              <div key={ row.key } className="room-find-item is-voice">
                <small>
                  <b>{ row.name }</b>
                  { row.clock.date } { row.clock.time }
                  <i title="这条语音所在的那段聊天本机没有存下来，所以不能跳过去；字是服务器转的">这段聊天本机没存</i>
                </small>
                <span>{ row.text }</span>
                <VoicePlayer src={ row.voice!.url } duration={ row.voice!.duration ? row.voice!.duration * 1_000 : undefined } />
              </div>
            )))
          }
          { rows && rows.length === 0 && !searching ? <Empty className="pt-[32px]" description="没有找到" /> : null }
        </div>
      </div>
    </Drawer>
  );
}

export default RoomSearch;
