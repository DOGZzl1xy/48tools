import { useSyncExternalStore } from 'react';
import { getFFmpeg } from '../../utils/utils';
import { computeFeatures, type Features, type MachineFacts } from './capabilityCore';
import { probeMachine } from './capabilityProbe';

/**
 * 本机能力的探测结果（只记在内存里）。
 * 什么时候探测：启动后过几秒探一次（../shell/startup）；设置里换了 ffmpeg 以后，下一次要用时发现路径变了就重探；
 * 切片因为缺东西被拦下时，顺手再探一次（装好了 ffmpeg-full 不用重启，再点一次就行）；状态面板上的「重新检查」。
 * 读：currentFeatures()（不在 React 里）、useCapabilities()（React 里）。
 */
export interface CapabilityState {
  checking: boolean;
  ffmpeg?: string;         // 探测的是哪个 ffmpeg
  facts?: MachineFacts;
  features?: Features;
  checkedAt?: number;
  error?: string;          // 探测本身出错（不是「缺东西」）
}

const RECHECK_AFTER: number = 30_000; // 被拦下时，上次探测超过这么久才再探（直播抓取页渲染时也会问，不要太频繁）

let state: CapabilityState = { checking: false };
let running: Promise<Features | undefined> | null = null;
let scheduled: boolean = false;
const listeners: Set<() => void> = new Set();

function setState(patch: Partial<CapabilityState>): void {
  state = { ...state, ...patch };

  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);

  return (): void => {
    listeners.delete(listener);
  };
}

function getSnapshot(): CapabilityState {
  return state;
}

/* 重新探测（正在探测时等那一次的结果） */
export function refreshCapabilities(): Promise<Features | undefined> {
  if (running) return running;

  const ffmpeg: string = getFFmpeg();

  setState({ checking: true });
  running = probeMachine(ffmpeg)
    .then((facts: MachineFacts): Features => {
      const features: Features = computeFeatures(facts);

      setState({ checking: false, ffmpeg, facts, features, checkedAt: Date.now(), error: undefined });

      return features;
    })
    .catch((err: unknown): undefined => {
      console.error('[本机能力] 探测出错', err);
      setState({ checking: false, error: err instanceof Error ? err.message : String(err), checkedAt: Date.now() });

      return undefined;
    })
    .finally((): void => {
      running = null;
    });

  return running;
}

/*
 * 稍后在后台探测。currentFeatures / recheckSoon 会在界面渲染的过程中被调用（直播抓取页渲染时就看能不能切片），
 * 那时马上改状态会让别的组件在渲染中途更新（React 会报警告），所以放到这一轮渲染之后
 */
function refreshLater(): void {
  if (scheduled || running) return;

  scheduled = true;
  setTimeout((): void => {
    scheduled = false;
    void refreshCapabilities();
  }, 0);
}

/**
 * 现在的功能开关。还没探测完、或者设置里换了 ffmpeg（结果是旧的）时返回 undefined，并在后台开始探测：
 * 这时不拦，真缺东西 ffmpeg 会自己报错
 */
export function currentFeatures(): Features | undefined {
  if (state.features && state.ffmpeg === getFFmpeg()) return state.features;

  refreshLater();

  return undefined;
}

/* 被拦下了：如果上次探测有一阵子了，后台再探一次（用户可能刚装好） */
export function recheckSoon(): void {
  if (!state.checkedAt || Date.now() - state.checkedAt > RECHECK_AFTER) refreshLater();
}

export function useCapabilities(): CapabilityState {
  return useSyncExternalStore(subscribe, getSnapshot);
}
