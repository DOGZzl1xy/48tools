import * as path from 'node:path';
import { shell } from 'electron';
import { useEffect, useRef, useState, type ReactElement, type Dispatch as D, type SetStateAction as S } from 'react';
import { App, Button, Checkbox, Drawer, Empty, Input, Space, Tag, Tooltip, Typography } from 'antd';
import type { useAppProps } from 'antd/es/app/context';
import { useQueueTasks, type QueueTask } from '../downloadQueue/downloadQueue';
import { readRecapSync, writeRecap, recapDir, recapTitle, pickedInOrder } from './recapFiles';
import { startRecapPrepare, startRecapRender, recapNote, recapTaskIds, useRecapVersion, clipsDone } from './recapTask';
import { roomMessageOf } from './recapRender';
import { BLOCK_NAME, type RecapInfo, type RecapCandidate, type RecapBlock } from './recapTypes';
import './recap.global.sass';

/**
 * 「公演排期」里一场公演的速报：备料、挑（勾选、改标题、改封面看点）、渲染。照切片页的习惯：推荐的默认勾上，标题都能改，改了马上存。
 * 接入点：../bilibili/GongyanPage 的「速报」按钮。
 */
const BLOCKS: Array<RecapBlock> = ['stage', 'live', 'room', 'news'];

function mmss(seconds: number): string {
  const s: number = Math.max(0, Math.round(seconds));

  return `${ Math.floor(s / 60) }:${ String(s % 60).padStart(2, '0') }`;
}

function Row(props: { readonly item: RecapCandidate; onChange(next: Partial<RecapCandidate>): void }): ReactElement {
  const { item, onChange }: { readonly item: RecapCandidate; onChange(next: Partial<RecapCandidate>): void } = props;
  const [open, setOpen]: [boolean, D<S<boolean>>] = useState(false);
  const detail: string = item.block === 'live'
    ? `${ item.live!.name } 的直播「${ item.live!.title }」${ mmss(item.live!.from) }–${ mmss(item.live!.to) }`
    : item.block === 'stage' ? `切片「${ item.clip?.title }」` : '';

  return (
    <li className={ `recap-row${ item.picked ? ' is-picked' : '' }` }>
      <Checkbox checked={ item.picked } onChange={ (e: { target: { checked: boolean } }): void => onChange({ picked: e.target.checked }) } />
      <div className="recap-row-main">
        <div className="recap-row-head">
          { item.block !== 'stage' && <span className="recap-member">{ item.member }<span className="room-team">{ item.team }</span></span> }
          <Input size="small"
            value={ item.title }
            maxLength={ 40 }
            onChange={ (e: { target: { value: string } }): void => onChange({ title: e.target.value }) }
          />
          <Tooltip title="速报分（统一打分）">
            <Tag color={ item.score >= 8 ? 'orange' : undefined }>{ item.score }</Tag>
          </Tooltip>
          { item.ending && <Tag color="blue">收尾</Tag> }
          { item.dupOf && <Tag>同 { item.dupOf }</Tag> }
        </div>
        <div className="recap-row-text">
          { detail && <span className="recap-detail">{ detail }　</span> }
          { item.summary }
          { item.why && <span className="recap-why">　{ item.why }</span> }
          { item.messages?.length ? <a className="recap-more" onClick={ (): void => setOpen(!open) }>{ open ? '收起原话' : `原话 ${ item.messages.length } 条` }</a> : null }
        </div>
        { open && item.messages && (
          <ul className="recap-messages">
            { item.messages.map((m: NonNullable<RecapCandidate['messages']>[number]): ReactElement => {
              const parts: ReturnType<typeof roomMessageOf> = roomMessageOf(m);

              return (
                <li key={ m.id }>
                  <span className="recap-time">{ parts.time } { m.member }</span>
                  { parts.reply && <span className="recap-reply">粉丝：{ parts.reply }</span> }
                  { parts.voice ? `（语音 ${ parts.voice }″）` : '' }{ parts.text }
                </li>
              );
            }) }
          </ul>
        ) }
      </div>
    </li>
  );
}

function RecapPanel(props: { readonly showDir: string; readonly title: string; onClose(): void }): ReactElement {
  const { showDir, title, onClose }: { readonly showDir: string; readonly title: string; onClose(): void } = props;
  const { message: messageApi }: useAppProps = App.useApp();
  const version: number = useRecapVersion();
  const tasks: Array<QueueTask> = useQueueTasks();
  const [info, setInfo]: [RecapInfo | undefined, D<S<RecapInfo | undefined>>] = useState(readRecapSync(showDir));
  const saving: { current: number | undefined } = useRef<number | undefined>(undefined);

  useEffect((): void => setInfo(readRecapSync(showDir)), [showDir, version]);

  const running: QueueTask | undefined = info
    ? tasks.find((task: QueueTask): boolean => task.status === 'running' && recapTaskIds(info.liveId).includes(task.id))
    : undefined;

  function update(next: RecapInfo): void {
    setInfo(next);
    window.clearTimeout(saving.current);
    saving.current = window.setTimeout((): void => void writeRecap(showDir, next).catch((err: unknown): void => {
      messageApi.error(`存不上：${ err instanceof Error ? err.message : String(err) }`);
    }), 400);
  }

  function change(id: string, next: Partial<RecapCandidate>): void {
    if (!info) return;

    update({ ...info, candidates: info.candidates.map((c: RecapCandidate): RecapCandidate => (c.id === id ? { ...c, ...next } : c)) });
  }

  async function handleRender(): Promise<void> {
    if (!info) return;

    window.clearTimeout(saving.current);
    await writeRecap(showDir, info);

    const reason: string | undefined = startRecapRender(showDir);

    reason ? messageApi.warning(reason) : messageApi.success('加到队列了：渲染好在「速报」文件夹里');
  }

  function handlePrepare(): void {
    const reason: string | undefined = startRecapPrepare(showDir);

    reason ? messageApi.warning(reason) : messageApi.success('加到队列了：备好素材会通知你');
  }

  let body: ReactElement;

  if (!info || info.status === 'preparing') {
    const note: string | undefined = recapNote(showDir);

    body = (
      <div className="recap-empty">
        <Empty description={ running ? `${ Math.floor(running.percent ?? 0) }%　${ running.detail ?? '' }` : (note ?? (clipsDone(showDir) ? '还没有备料' : '公演切片还没做完')) } />
        { !running && <Button type="primary" disabled={ !clipsDone(showDir) } onClick={ handlePrepare }>{ info ? '接着备料' : '备料' }</Button> }
      </div>
    );
  } else {
    const picked: Array<RecapCandidate> = pickedInOrder(info);

    body = (
      <div className="recap-body">
        <div className="recap-title">{ recapTitle(info) }</div>
        <Space className="recap-points" wrap={ true }>
          <span>封面看点</span>
          { [0, 1].map((k: number): ReactElement => (
            <Input key={ k }
              size="small"
              value={ info.coverPoints[k] ?? '' }
              maxLength={ 14 }
              placeholder={ k === 0 ? '第一句' : '第二句（可以不写）' }
              onChange={ (e: { target: { value: string } }): void => {
                const points: Array<string> = [info.coverPoints[0] ?? '', info.coverPoints[1] ?? ''];

                points[k] = e.target.value;
                update({ ...info, coverPoints: points.filter((p: string, i: number): boolean => i === 0 || p.trim() !== '') });
              } }
            />
          )) }
        </Space>
        { BLOCKS.map((block: RecapBlock): ReactElement | null => {
          const list: Array<RecapCandidate> = info.candidates
            .filter((c: RecapCandidate): boolean => c.block === block)
            .sort((a: RecapCandidate, b: RecapCandidate): number => (Number(b.picked) - Number(a.picked)) || (a.picked ? a.order - b.order : b.score - a.score));

          if (list.length === 0) return null;

          return (
            <section key={ block } className="recap-block">
              <h3>{ BLOCK_NAME[block] }<span>勾了 { list.filter((c: RecapCandidate): boolean => c.picked).length } / { list.length }</span></h3>
              <ul>
                { list.map((item: RecapCandidate): ReactElement => <Row key={ item.id } item={ item } onChange={ (next: Partial<RecapCandidate>): void => change(item.id, next) } />) }
              </ul>
            </section>
          );
        }) }
        <div className="recap-footer">
          <span>放 { picked.length } 段{ running ? `　${ Math.floor(running.percent ?? 0) }%　${ running.detail ?? '' }` : '' }</span>
          <Space>
            { info.output && (
              <Button onClick={ (): void => void shell.openPath(recapDir(showDir)) }>打开文件夹</Button>
            ) }
            <Button type="primary" disabled={ Boolean(running) || picked.length === 0 } onClick={ handleRender }>
              { info.status === 'done' ? '重新渲染' : '渲染' }
            </Button>
          </Space>
        </div>
      </div>
    );
  }

  return (
    <Drawer title={ `公演日速报　${ title }` } open={ true } width={ 880 } onClose={ onClose } destroyOnHidden={ true }>
      { body }
      <Typography.Paragraph type="secondary" className="recap-tip">
        素材放在「{ path.basename(showDir) }/速报」里；改了的标题、勾选马上存。成品四样：视频、两张封面、说明.txt。
      </Typography.Paragraph>
    </Drawer>
  );
}

export default RecapPanel;
