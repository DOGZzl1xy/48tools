/**
 * 到处都用得到的小函数：等一会儿、从 localStorage 读写 JSON（读不到或格式不对时用默认值，写失败不报错）。
 */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve: () => void): unknown => setTimeout(resolve, ms));
}

export function readJson<T>(key: string, fallback: T): T {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');

    return (value ?? fallback) as T;
  } catch {
    return fallback;
  }
}

export function writeJson(key: string, value: unknown): void {
  try {
    if (value === undefined) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, JSON.stringify(value));
    }
  } catch { /* 存不进去（比如空间满了）不影响使用 */ }
}

/**
 * 这次回车是不是输入法在确认候选字（打拼音时按回车上屏英文字母）：这种回车不能当成「确定」。
 * Chrome 在 Mac 和 Windows 上都会把这个回车也报成 key === 'Enter'，只能看 isComposing / keyCode 229 区分。
 */
export function isImeEnter(event: { nativeEvent: KeyboardEvent } | KeyboardEvent): boolean {
  const native: KeyboardEvent = 'nativeEvent' in event ? event.nativeEvent : event;

  return native.isComposing || native.keyCode === 229;
}
