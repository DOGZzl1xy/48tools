/* 保存的 API key 解不开时（macOS 钥匙串点了「拒绝」）不能丢 */
const stored: Map<string, string> = new Map();
let mockCanOpen: boolean = true;

Object.assign(globalThis, {
  localStorage: {
    getItem: (key: string): string | null => stored.get(key) ?? null,
    setItem: (key: string, value: string): void => void stored.set(key, String(value)),
    removeItem: (key: string): void => void stored.delete(key)
  }
});

jest.mock('./secretBox', (): object => ({
  sealSecret: (text: string): string => (text === '' || text.startsWith('enc:v1:') ? text : `enc:v1:${ text }`),
  openSecret: (text: string): { text?: string; sealed: boolean } => {
    if (!text.startsWith('enc:v1:')) return { text, sealed: false };

    return mockCanOpen ? { text: text.slice('enc:v1:'.length), sealed: true } : { sealed: true };
  }
}));

jest.mock('../pocket48Proxy/pocket48Proxy', (): object => ({ getPocket48LocalConfig: (): object => ({}) }));

type Store = typeof import('./settingsStore');

/* 按 localStorage 里现在的内容重新加载设置（相当于重启程序） */
function load(): Store {
  let store: Store | undefined;

  jest.isolateModules((): void => {
    store = jest.requireActual<Store>('./settingsStore');
  });

  return store!;
}

function saved(): Record<string, unknown> {
  return JSON.parse(stored.get('CUSTOM_SETTINGS') ?? '{}');
}

describe('API key 解不开的时候', function(): void {
  beforeEach(function(): void {
    stored.clear();
    stored.set('CUSTOM_SETTINGS', JSON.stringify({ sttGeminiKey: 'enc:v1:my-key', downloadDir: '/a' }));
    mockCanOpen = true;
  });

  test('解得开：内存里是明文', function(): void {
    const store: Store = load();

    expect(store.getSettingOverrides().sttGeminiKey).toBe('my-key');
    expect(store.isSecretUnreadable('sttGeminiKey')).toBe(false);
  });

  test('解不开：先当成没填，改别的设置时加密的那份原样存回去；下次解得开就回来了', function(): void {
    mockCanOpen = false;

    const store: Store = load();

    expect(store.getSettingOverrides().sttGeminiKey).toBeUndefined();
    expect(store.isSecretUnreadable('sttGeminiKey')).toBe(true);

    store.setSetting('downloadDir', '/b'); // 以前就是这一步把 key 弄丢的
    expect(saved()).toEqual({ sttGeminiKey: 'enc:v1:my-key', downloadDir: '/b' });

    mockCanOpen = true;
    expect(load().getSettingOverrides().sttGeminiKey).toBe('my-key');
  });

  test('解不开以后重新填了：用新的', function(): void {
    mockCanOpen = false;

    const store: Store = load();

    store.setSetting('sttGeminiKey', 'new-key');
    expect(saved().sttGeminiKey).toBe('enc:v1:new-key');
    expect(store.isSecretUnreadable('sttGeminiKey')).toBe(false);
  });

  test('解不开以后自己清空了：真的删掉', function(): void {
    mockCanOpen = false;

    const store: Store = load();

    store.setSetting('sttGeminiKey', undefined);
    expect(saved().sttGeminiKey).toBeUndefined();
  });
});
