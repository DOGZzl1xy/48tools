// @ts-expect-error
import got, { type Got, type Options } from 'got';
import { pocket48Agent } from './pocket48Proxy';
import { notePocket48Response } from '../status/loginHealth';

/**
 * 给口袋48服务用的 got 实例：只对 pocketapi.48.cn 的请求生效，其他请求（视频、弹幕文件等）保持原样。
 *   1. 配置了口袋48代理时，请求走代理（见 ./pocket48Proxy）
 *   2. 没有单独设置超时的接口请求，默认 20 秒超时，避免网络卡住时界面一直转圈
 *   3. 带着 token 的请求回来以后，把返回的内容交给 ../status/loginHealth 看一眼登录还有没有效（只看，不改返回的内容）
 * 接入点：services/48/index.ts 和 services/48/login/index.ts 把 got 换成这个实例。
 */
const POCKET48_API_HOST: string = 'pocketapi.48.cn';
const API_TIMEOUT: number = 20_000;

function isPocket48Api(url: URL | string | undefined): boolean {
  if (!url) return false;

  try {
    return new URL(String(url)).hostname === POCKET48_API_HOST;
  } catch {
    return false;
  }
}

/* 请求回来的内容：按 json 取的已经是对象；按文字、二进制取的小内容试着解析一下 */
function parsedBody(body: unknown): unknown {
  if (body && typeof body === 'object' && !Buffer.isBuffer(body)) return body;

  const text: string | undefined = typeof body === 'string' ? body : (Buffer.isBuffer(body) && body.length < 4_096 ? body.toString('utf8') : undefined);

  if (!text || text.length > 4_096 || !text.startsWith('{')) return undefined;

  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

interface ResponseLike {
  url?: string;
  body?: unknown;
  request?: { options?: { headers?: Record<string, unknown> } };
}

const pocket48Got: Got = got.extend({
  hooks: {
    beforeRequest: [
      function(options: Options): void {
        if (!isPocket48Api(options.url)) return;

        const agent: ReturnType<typeof pocket48Agent> = pocket48Agent();

        if (agent) options.agent = agent;

        // got 的默认 timeout 对象带有各个键，但值都是 undefined
        if (Object.values(options.timeout ?? {}).every((value: unknown): boolean => value === undefined)) {
          options.timeout = { request: API_TIMEOUT };
        }
      }
    ],
    afterResponse: [
      function<T extends ResponseLike>(response: T): T {
        try {
          const token: unknown = response.request?.options?.headers?.token;

          if (typeof token === 'string' && token && isPocket48Api(response.url)) notePocket48Response(token, parsedBody(response.body));
        } catch { /* 只是顺便看一眼，出什么错都不能影响请求本身 */ }

        return response;
      }
    ]
  }
});

export default pocket48Got;
