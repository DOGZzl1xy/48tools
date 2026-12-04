import { useEffect, type ReactElement } from 'react';
import { Alert } from 'antd';
import { clipBlocked } from './capabilityCore';
import { useCapabilities, refreshCapabilities, type CapabilityState } from './capabilityStore';

/**
 * 设置页「录播切片」最上面：这台电脑现在做不了切片时说清楚缺什么（ffmpeg 缺字幕滤镜、选了 agy 但找不到 agy）。
 * 打开设置页时重新检查一次（刚装好东西，不用重启）。
 * 接入点：../highlight/HighlightOption。
 */
function ClipCapabilityNotice(props: { via: 'api' | 'agy' }): ReactElement | null {
  const capability: CapabilityState = useCapabilities();
  const blocked: string | undefined = clipBlocked(capability.features, props.via);

  useEffect(function(): void {
    void refreshCapabilities();
  }, []);

  if (!blocked) return null;

  return <Alert className="mb-[12px]" type="warning" showIcon={ true } message="这台电脑现在做不了切片" description={ blocked } />;
}

export default ClipCapabilityNotice;
