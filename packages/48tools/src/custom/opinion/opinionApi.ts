import { requestPresenceJson, type PresenceClientConfig } from '../room/presenceApi';
import { incidentsEndpoint, type OpinionDetail, type OpinionHealth, type OpinionListResponse, type OpinionQuery } from './opinionCore';

/**
 * 舆情服务的接口（只有 GET，全是只读）。入口是「在线状态服务的地址 + /opinion/…」，连接方式和在线状态服务完全一样：
 * 地址、key、证书指纹都从本机 local/pocket48.json 读（presenceUrl / presenceKey / presenceCertPin），
 * 直接用 ../room/presenceApi 的 requestPresenceJson（先核对证书指纹，再带上 Authorization: Bearer <key>）。
 * 这些值不写进代码，也不打印。
 */

/* 拉有变化的事件：带 cursor 就只拿那之后变过的，不带就拿最近几小时的 */
export function fetchOpinionIncidents(query: OpinionQuery, config?: PresenceClientConfig): Promise<OpinionListResponse> {
  return requestPresenceJson<OpinionListResponse>('GET', incidentsEndpoint(query), { config, auth: true });
}

/* 一件事的详情：完整的时间线，加上每一段的原话 */
export function fetchOpinionIncident(id: number, config?: PresenceClientConfig): Promise<OpinionDetail> {
  return requestPresenceJson<OpinionDetail>('GET', `/opinion/incidents/${ encodeURIComponent(String(id)) }`, { config, auth: true });
}

/* 服务是不是在线、今天判了多少、提醒了多少（带 key 才有这些数） */
export function fetchOpinionHealth(config?: PresenceClientConfig): Promise<OpinionHealth> {
  return requestPresenceJson<OpinionHealth>('GET', '/opinion/health', { config, auth: true });
}
