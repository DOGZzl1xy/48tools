import { useEffect, useState, useSyncExternalStore, type ReactElement, type Dispatch as D, type SetStateAction as S } from 'react';
import { useNavigate, type NavigateFunction } from 'react-router';
import { useSelector } from 'react-redux';
import { Button, Drawer } from 'antd';
import './status.global.sass';
import { useShellState, setStatusOpen, type ShellState } from '../shell/shellStore';
import { useProxyState } from '../pocket48Proxy/useProxyState';
import type { ProxyState } from '../pocket48Api/apiErrorText';
import { getServerConfig } from '../server/serverClient';
import { useServerHealth, type ServerHealth } from '../server/serverHealth';
import { getPackStatus, onPackStatus, type PackStatus } from '../sync/packSync';
import { useLoginHealth, type LoginHealth } from './loginHealth';
import { useTasks, type TaskStatus } from './taskRegistry';
import { summarize, type StatusRow, type StatusSummary } from './statusSummary';
import { useSettingOverrides, resolveSetting, type CustomSettings } from '../settings/settingsStore';
import { capabilityRows } from '../capability/capabilityCore';
import { useCapabilities, refreshCapabilities, type CapabilityState } from '../capability/capabilityStore';

/**
 * 状态面板：一处看清「现在什么在跑、什么坏了」。
 * 以前这些分散在侧边栏的代理状态、各个页面自己的提示、控制台里，登录失效、服务器连不上时界面上什么都看不出来。
 *   - 上半：口袋48 登录、代理、服务器、个性化设置
 *   - 中间：本机能力（ffmpeg、显卡编码、本地打轴模型、agy，见 ../capability），可以重新检查
 *   - 下半：每个后台任务上一次什么时候成功、失败的原因（./taskRegistry）
 * 入口是侧边栏底部的状态行（useStatusSummary 给出那一行的颜色和一句话）；由 custom/shell/AppShell 渲染。
 * 怎么算出每一行的在 ./statusSummary。
 */
const REFRESH_MS: number = 20_000; // 「几分钟前」要跟着时间走

/* 现在的整体状态（侧边栏的状态行和面板用的是同一份） */
export function useStatusSummary(): StatusSummary {
  const login: LoginHealth = useLoginHealth();
  const proxy: ProxyState | undefined = useProxyState();
  const server: ServerHealth = useServerHealth();
  const pack: PackStatus = useSyncExternalStore(onPackStatus, getPackStatus);
  const tasks: Array<TaskStatus> = useTasks();
  const grabbing: boolean = useSelector(
    (s: { pocket48?: { autoGrabTimer?: number | null } }): boolean => typeof s.pocket48?.autoGrabTimer === 'number');
  const [now, setNow]: [number, D<S<number>>] = useState(Date.now);

  useEffect(function(): () => void {
    const timer: number = window.setInterval((): void => setNow(Date.now()), REFRESH_MS);

    return (): void => window.clearInterval(timer);
  }, []);

  return summarize({ login, proxy, serverConfigured: getServerConfig() !== undefined, server, pack, tasks, grabbing, now: Math.max(now, Date.now()) });
}

function Row(props: { row: StatusRow; onAction: (action: NonNullable<StatusRow['action']>) => void }): ReactElement {
  const { row, onAction }: { row: StatusRow; onAction: (action: NonNullable<StatusRow['action']>) => void } = props;

  return (
    <li className={ `status-row is-${ row.level }` }>
      <span className="status-row-dot" aria-hidden="true" />
      <div className="status-row-body">
        <div className="status-row-line">
          <span className="status-row-title">{ row.title }</span>
          <span className="status-row-text">{ row.text }</span>
        </div>
        { row.hint ? <div className="status-row-hint">{ row.hint }</div> : null }
      </div>
      {
        row.action ? (
          <Button size="small" type={ row.level === 'error' ? 'primary' : 'default' } onClick={ (): void => onAction(row.action!) }>
            { row.action === 'login' ? '去登录' : '去设置' }
          </Button>
        ) : null
      }
    </li>
  );
}

/* 本机能力：探测结果的几行，和一个「重新检查」 */
function CapabilitySection(props: { onAction: (action: NonNullable<StatusRow['action']>) => void }): ReactElement {
  const capability: CapabilityState = useCapabilities();
  const overrides: CustomSettings = useSettingOverrides();
  const rows: Array<StatusRow> = capability.features
    ? capabilityRows(capability.features, resolveSetting(overrides, 'highlightVia') === 'agy' ? 'agy' : 'api')
    : [{ key: 'capability-none', title: '本机能力', level: capability.error ? 'error' : 'off', text: capability.error ?? '还没有检查' }];

  return (
    <>
      <div className="status-section-head">
        <h3 className="status-section">本机能力</h3>
        <Button size="small" type="link" loading={ capability.checking } onClick={ (): unknown => refreshCapabilities() }>重新检查</Button>
      </div>
      <ul className="status-list">
        { rows.map((row: StatusRow): ReactElement => <Row key={ row.key } row={ row } onAction={ props.onAction } />) }
      </ul>
    </>
  );
}

function StatusPanel(): ReactElement {
  const { statusOpen }: ShellState = useShellState();
  const summary: StatusSummary = useStatusSummary();
  const navigate: NavigateFunction = useNavigate();

  function handleAction(): void {
    setStatusOpen(false);
    navigate('/Settings');
  }

  return (
    <Drawer title="状态" open={ statusOpen } width={ 460 } onClose={ (): void => setStatusOpen(false) }>
      <p className={ `status-headline is-${ summary.level }` }>{ summary.headline }</p>
      <ul className="status-list">
        { summary.basics.map((row: StatusRow): ReactElement => <Row key={ row.key } row={ row } onAction={ handleAction } />) }
      </ul>
      <CapabilitySection onAction={ handleAction } />
      <h3 className="status-section">后台任务</h3>
      <ul className="status-list">
        { summary.tasks.map((row: StatusRow): ReactElement => <Row key={ row.key } row={ row } onAction={ handleAction } />) }
      </ul>
      <p className="status-note">程序开着这些就一直在跑，不用停在对应的页面。灰色的是没在用的（没配置或者设置里关了），不算问题。</p>
    </Drawer>
  );
}

export default StatusPanel;
