import { useSyncExternalStore } from 'react';
import { getPocket48LocalConfig } from '../pocket48Proxy/pocket48Proxy';
import { readJson, writeJson } from '../common/util';
import { sealSecret, openSecret } from './secretBox';

/**
 * 「设置」页面里可以改的选项。
 * 值保存在 localStorage（CUSTOM_SETTINGS）；没有在界面上改过的选项，用 local/pocket48.json 里的值，再没有就用默认值。
 * 也就是：界面上的设置 > local/pocket48.json > 默认值。
 * API key（SECRET_KEYS）存进 localStorage 之前会用系统的加密功能加密（./secretBox），内存里用的是明文。
 */
export type LiveRecordFormat = 'flv' | 'mp4' | 'mp4-compress';
export type SttProvider = 'gemini' | 'openai'; // 语音转文字用哪种接口（见 custom/transcribe）

export interface CustomSettings {
  downloadDir?: string;               // 保存文件时默认打开的文件夹
  liveRecordDir?: string;             // 直播自动录制保存的文件夹（不设置就用 downloadDir）
  liveRecordFormat?: LiveRecordFormat; // 直播录完后的格式
  accentColor?: string;               // 主题色（颜色的名字，可选的颜色见 custom/theme/accent）
  sttProvider?: SttProvider;          // 语音转文字：接口类型
  sttGeminiKey?: string;              // 语音转文字：Google Gemini 的 API key（两种接口各存各的，切换类型时不会把 key 发给别的服务商）
  sttGeminiModel?: string;
  sttGeminiBaseUrl?: string;
  sttOpenaiKey?: string;              // 语音转文字：OpenAI 兼容接口的 API key
  sttOpenaiModel?: string;
  sttOpenaiBaseUrl?: string;
  sttHints?: boolean;                 // 语音转文字：把语音前后的文字一起发给接口当参考（默认开，只有关掉时才保存成 false）
  timeZone?: string;                  // 整个程序的时间按哪个时区（IANA 的名字，或者 'system' 跟随这台电脑；默认北京时间，见 custom/time）
  autoGrabAutoStart?: boolean;        // 程序启动后自动开始「自动抓取」（默认开，只有关掉时才保存成 false）
  autoGrabMode?: AutoGrabMode;        // 旧版：自动抓取用哪种方式录。现在只在没有 autoGrabActions 时用来换算（「录制并切片」→ 只切片，别的 → 只要完整直播）
  autoGrabActions?: { full: boolean; clip: boolean }; // 自动抓取：直播结束后要完整录播、切片，还是都要（上次开始时勾的，见 custom/live/replayGrabCore）
  highlightModel?: string;            // 录播切片：用哪个 Gemini 模型（key 和接口地址用语音转文字里 Gemini 的那一份）
  highlightDir?: string;              // 录播切片：保存的文件夹（不设置就用 downloadDir 下面的「录播切片」）
  highlightVia?: 'api' | 'agy';       // 录播切片：Gemini 走按量付费的接口（默认），还是本机的 agy（Antigravity 的订阅额度）
  highlightAgyModel?: string;         // 录播切片：走 agy 时用的模型名（不填用 gemini-4-hydrogen-medium）
  highlightAutoScore?: number;        // 录播切片：选「自动」时，爆点分不低于它的才做（不设置用默认的 8.5）
  highlightCount?: number;            // 录播切片：上次选的数量（没选过或选了「自动」时不保存）
  gongyanAuto?: boolean;              // B 站公演自动录制并切片（默认开，只有关掉时才保存成 false）
  gongyanTeams?: Array<string>;       // 公演：哪些队的场次必须切（SII、NII、HII、X 里挑；没选过用配置里的，见 custom/bilibili/gongyanPlan）
  gongyanSpecial?: boolean;           // 公演：别的队的特殊公演也切（默认开，只有关掉时才保存成 false）
}

export type AutoGrabMode = 'flv' | 'ts' | 'backup' | 'clip'; // 旧版的录制方式（现在自动抓取不录直播流了，只用来换算 autoGrabActions）

/* 需要加密保存的选项 */
const SECRET_KEYS: Array<keyof CustomSettings> = ['sttGeminiKey', 'sttOpenaiKey'];

const STORAGE_KEY: string = 'CUSTOM_SETTINGS';
const listeners: Set<() => void> = new Set();

/*
 * 保存着、但这次解不开的 key（加密后的原样）。macOS 的钥匙串会弹框问能不能用，点了「拒绝」或者关掉弹框就解不开；
 * 本机临时签名的程序每次重新打包后还会再问一次。以前解不开就当没填，下一次改任何设置时写回去的内容里没有它，key 就永久丢了。
 * 2026-12-04 改成原样留着、写回去时照旧带上，直到用户重新填写或者清空这一项。Windows 的 DPAPI 不弹框，一般走不到这里
 */
let unopened: Partial<Record<keyof CustomSettings, string>> = {};

/* 存进 localStorage 的样子：API key 换成加密后的内容 */
function seal(settings: CustomSettings): CustomSettings {
  const sealed: Record<string, unknown> = { ...settings };

  for (const key of SECRET_KEYS) {
    if (typeof sealed[key] === 'string') {
      sealed[key] = sealSecret(sealed[key] as string);
    } else if (unopened[key] !== undefined) {
      sealed[key] = unopened[key]; // 解不开的那份原样存回去
    }
  }

  return sealed as CustomSettings;
}

function read(): CustomSettings {
  const saved: unknown = readJson<unknown>(STORAGE_KEY, {});

  if (!saved || typeof saved !== 'object') return {};

  const settings: Record<string, unknown> = { ...saved as CustomSettings };
  let migrate: boolean = false;

  for (const key of SECRET_KEYS) {
    const value: unknown = settings[key];

    if (typeof value !== 'string') continue;

    const opened: { text?: string; sealed: boolean } = openSecret(value);

    if (opened.text === undefined) {
      delete settings[key]; // 解不开（换了电脑或用户、钥匙串没有允许）：先当成没填，但加密的内容留着（见 unopened）
      unopened[key] = value;
    } else {
      settings[key] = opened.text;
      migrate ||= !opened.sealed; // 以前明文保存的：这次加密后存回去
    }
  }

  migrate && writeJson(STORAGE_KEY, seal(settings as CustomSettings));

  return settings as CustomSettings;
}

let overrides: CustomSettings = typeof localStorage === 'undefined' ? {} : read();

/* 界面上保存的设置（不含 local/pocket48.json 的值） */
export function getSettingOverrides(): CustomSettings {
  return overrides;
}

/**
 * 根据界面上保存的设置算出某个选项生效的值。
 * 界面组件里用这个（把 useSettingOverrides() 的结果传进来），这样设置变化时会重新计算
 */
export function resolveSetting<K extends keyof CustomSettings>(saved: CustomSettings, key: K): CustomSettings[K] {
  const value: CustomSettings[K] = saved[key];

  if (value !== undefined && value !== '') return value;

  if (key === 'accentColor') return undefined;

  return (getPocket48LocalConfig() as CustomSettings)[key];
}

/* 保存着、但这次解不开的 key（界面上提示「原来的还在」）；见 unopened */
export function isSecretUnreadable(key: keyof CustomSettings): boolean {
  return unopened[key] !== undefined;
}

/* 测试用：清掉解不开的记录 */
export function resetUnopenedForTest(): void {
  unopened = {};
}

/* 某个选项当前生效的值（界面以外的代码用） */
export function getSetting<K extends keyof CustomSettings>(key: K): CustomSettings[K] {
  return resolveSetting(overrides, key);
}

/* 修改设置；传 undefined 表示恢复成 local/pocket48.json 的值或默认值 */
export function setSetting<K extends keyof CustomSettings>(key: K, value: CustomSettings[K]): void {
  const next: CustomSettings = { ...overrides };

  if (value === undefined || value === '') {
    delete next[key];
  } else {
    next[key] = value;
  }

  overrides = next;

  if (SECRET_KEYS.includes(key)) delete unopened[key]; // 重新填了或者清空了：不再留着解不开的那份

  writeJson(STORAGE_KEY, seal(next));

  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);

  return (): void => {
    listeners.delete(listener);
  };
}

/* React 里读取设置（设置变化时重新渲染） */
export function useSettingOverrides(): CustomSettings {
  return useSyncExternalStore(subscribe, getSettingOverrides);
}
