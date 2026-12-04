import * as process from 'node:process';
import { useEffect, useState, type ReactElement, type Dispatch as D, type SetStateAction as S } from 'react';
import { useNavigate, type NavigateFunction } from 'react-router';
import { Alert, Button } from 'antd';
import { useLoginHealth, type LoginHealth } from './loginHealth';

/**
 * 口袋48 的登录失效时，在每个页面顶上显示一条提示，并弹一次系统通知。
 * 登录失效以后接口不报错、只是没有内容，以前界面上完全看不出来（见 ./loginHealth）。
 * 关掉以后这一次失效不再显示；重新登录以后如果又失效，会再出现。
 * 由 custom/shell/AppShell 渲染在页面内容的上面。
 */
function isTestWindow(): boolean {
  const initial: { isTest?: boolean } | undefined = (globalThis as { __INITIAL_STATE__?: { isTest?: boolean } }).__INITIAL_STATE__;

  return Boolean(initial?.isTest) || process.env.TEST === 'true';
}

function LoginExpiredBanner(): ReactElement | null {
  const login: LoginHealth = useLoginHealth();
  const navigate: NavigateFunction = useNavigate();
  const [dismissedAt, setDismissedAt]: [number | undefined, D<S<number | undefined>>] = useState(undefined);
  const expired: boolean = login.state === 'expired';

  // 刚发现失效时弹一次系统通知（程序在后台、窗口收在托盘里时也看得到）
  useEffect(function(): void {
    if (!expired || isTestWindow()) return;

    try {
      if (typeof Notification === 'undefined') return;

      const notification: Notification = new Notification('口袋48 的登录失效了', {
        body: '房间消息、未读数、录播列表现在拿不到新内容。打开 48tools 重新登录后恢复。'
      });

      notification.onclick = (): void => {
        window.focus();
        navigate('/Settings');
      };
    } catch { /* 系统不让弹通知就算了，页面上的提示还在 */ }
  }, [expired, login.expiredAt]);

  if (!expired || dismissedAt === login.expiredAt) return null;

  return (
    <Alert className="status-login-banner"
      type="error"
      banner={ true }
      showIcon={ true }
      closable={ true }
      message="口袋48 的登录失效了"
      description="多半是这个账号在别的设备上重新登录过。房间消息、未读数、录播列表现在拿不到新内容，重新登录后恢复。"
      action={ <Button size="small" type="primary" onClick={ (): void | Promise<void> => navigate('/Settings') }>去登录</Button> }
      onClose={ (): void => setDismissedAt(login.expiredAt) }
    />
  );
}

export default LoginExpiredBanner;
