import type { ReactElement } from 'react';
import { badgeText } from './opinionCore';
import { useOpinionState, type OpinionState } from './opinionStore';

/**
 * 侧边栏「舆情监测」上的提示：
 *   - 数字（主题色）：提醒过、还没在页面上看过的事有几件
 *   - 红点：上一次没拉成（服务在重启、网络不通、key 不对），鼠标放上去写着为什么；再拉成了就没了
 * 都没有时不显示。接入点：custom/shell/AppShell.tsx 的 NavLinkItem。
 */
function OpinionBadge(props: {}): ReactElement | null {
  const { unread, error }: OpinionState = useOpinionState();

  if (unread.length === 0 && !error) return null;

  return (
    <>
      { error ? <span className="shell-item-live is-down" role="img" aria-label="舆情服务这一次没拉成" title={ error.text } /> : null }
      { unread.length > 0 ? <span className="shell-item-badge" aria-label={ `${ unread.length } 件舆情提醒还没看` }>{ badgeText(unread.length) }</span> : null }
    </>
  );
}

export default OpinionBadge;
