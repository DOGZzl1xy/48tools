import { useSyncExternalStore } from 'react';
import { requestRoomId, type RoomIdObj, type RoomItem } from '@48tools-api/48/jsdelivrCDN';
import { readJson, writeJson } from '../common/util';
import { teamLabel, type DirectoryMember } from './memberSearch';
import { canSyncMembers } from '../sync/memberSource';

/**
 * 成员名单：每个成员的队伍、所属团、拼音。用来在房间里显示成员是哪个队的（沈馨 → NII），以及按拼音、ID、队伍搜索成员。
 * 数据经过 services/48/jsdelivrCDN 的 requestRoomId 取（录播下载页的搜索也用它）：配置了同步服务时来自它维护的那份名单
 * （见 ../sync/memberSource），否则是原版就在用的公开名单 roomId.json。
 * 取到后存在本机（localStorage 的 ROOM_MEMBER_DIRECTORY），一天更新一次；取不到时用本机存的，都没有就不显示队伍。
 * 配了同步服务、拿到的却是公开名单（服务连不上，或者密钥没有 members 权限）时，一小时最多再试一次：
 * 公开名单每次都整份重新下载（地址带时间戳，不走缓存），在线状态每一轮都会要名单，不能每次都下。
 * 内容没变时不重写本机存的那一份，也不通知界面。
 */
interface SavedDirectory {
  fetchedAt: number;
  synced?: boolean; // 这一份是不是从同步服务取的
  members: Array<DirectoryMember>;
}

export interface DirectoryState {
  members: Array<DirectoryMember>;
  byId: Record<number, DirectoryMember>;
}

const STORAGE_KEY: string = 'ROOM_MEMBER_DIRECTORY';
const REFRESH_AFTER: number = 24 * 3_600_000;
const RETRY_AFTER: number = 3_600_000;        // 手上有名单、但该换（过期、没带 serverId、该用同步服务的却是公开名单）：一小时最多试一次
const RETRY_EMPTY_AFTER: number = 5 * 60_000; // 手上一份都没有：5 分钟后再试
const listeners: Set<() => void> = new Set();
let fetchedAt: number = 0;
let attemptedAt: number = -Infinity; // 上一次去取的时间（不管取没取到），只记在内存里
let fromSync: boolean = false;
let loading: Promise<void> | undefined;
let state: DirectoryState = { members: [], byId: {} };

function setMembers(members: Array<DirectoryMember>): void {
  const byId: Record<number, DirectoryMember> = {};

  for (const member of members) byId[member.id] = member;

  state = { members, byId };

  for (const listener of listeners) listener();
}

function fromSaved(): void {
  const saved: SavedDirectory | null = readJson<SavedDirectory | null>(STORAGE_KEY, null);

  if (!saved || !Array.isArray(saved.members)) return;

  fetchedAt = Number(saved.fetchedAt) || 0;
  fromSync = saved.synced === true;
  setMembers(saved.members.filter((item: DirectoryMember): boolean => typeof item?.id === 'number' && typeof item.name === 'string'));
}

if (typeof localStorage !== 'undefined') fromSaved();

async function refresh(): Promise<void> {
  try {
    const res: RoomIdObj | null = await requestRoomId();
    const members: Array<DirectoryMember> = (res?.roomId ?? [])
      .filter((item: RoomItem): boolean => typeof item.id === 'number' && typeof item.ownerName === 'string')
      .map((item: RoomItem): DirectoryMember => ({
        id: item.id,
        name: item.ownerName,
        team: item.team,
        group: item.groupName,
        pinyin: item.pinyin,
        account: item.account,
        serverId: item.serverId
      }));

    if (members.length === 0) return;

    const synced: boolean = (res as { synced?: boolean } | null)?.synced === true;
    const membersChanged: boolean = JSON.stringify(members) !== JSON.stringify(state.members);
    const changed: boolean = membersChanged || synced !== fromSync;

    fetchedAt = Date.now();
    fromSync = synced;

    // 该用同步服务却只拿到公开名单（一小时试一次）、内容又没变：不重写本机存的那一份（几百 KB）。
    // 正常的一天一次更新照样存，记下这次的时间，重启后不用再取
    if (changed || synced || !canSyncMembers()) writeJson(STORAGE_KEY, { fetchedAt, synced, members } satisfies SavedDirectory);

    if (membersChanged) setMembers(members);
  } catch (err) {
    console.error('成员名单更新失败', err);
  }
}

/**
 * 需要时更新名单（一天一次）；旧缓存还没带 serverId 字段、或者配了同步服务而存着的还是公开名单时，也要更新，
 * 但离上一次去取不到一小时（手上一份都没有时是 5 分钟）就先用手上的。同时有几处要名单时共用同一次请求。
 */
export function loadMemberDirectory(): Promise<void> {
  if (loading) return loading;

  const now: number = Date.now();
  const hasMembers: boolean = state.members.length > 0;
  const hasServerIds: boolean = state.members.some((item: DirectoryMember): boolean => typeof item.serverId === 'number');
  const sourceOk: boolean = fromSync || !canSyncMembers();

  if (hasMembers && hasServerIds && sourceOk && now - fetchedAt < REFRESH_AFTER) return Promise.resolve();

  if (now - attemptedAt < (hasMembers ? RETRY_AFTER : RETRY_EMPTY_AFTER)) return Promise.resolve();

  attemptedAt = now;
  loading = refresh().finally((): void => {
    loading = undefined;
  });

  return loading;
}

export function getMemberDirectory(): DirectoryState {
  return state;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);

  return (): void => {
    listeners.delete(listener);
  };
}

export function useMemberDirectory(): DirectoryState {
  return useSyncExternalStore(subscribe, getMemberDirectory);
}

function teamOfMember(member: DirectoryMember | undefined): { label: string; title: string } | undefined {
  const label: string = teamLabel(member?.team);

  if (!member || !label) return undefined;

  return { label, title: member.group && member.group !== member.team ? `${ member.group } ${ member.team }` : label };
}

/* 界面上显示的队伍：短写法和完整说明（鼠标放上去时显示）；名单里没有这个成员时是 undefined */
export function teamOf(directory: DirectoryState, ownerId: number): { label: string; title: string } | undefined {
  return teamOfMember(directory.byId[ownerId]);
}

/* 只知道名字时（切片的清单里只有名字）；同名的不止一个人时不猜 */
export function teamOfName(directory: DirectoryState, name: string): { label: string; title: string } | undefined {
  const same: Array<DirectoryMember> = directory.members.filter((member: DirectoryMember): boolean => member.name === name);

  return same.length === 1 ? teamOfMember(same[0]) : undefined;
}

/* 测试用：忘掉名单和上一次去取的时间 */
export function resetMemberDirectoryForTest(): void {
  fetchedAt = 0;
  attemptedAt = -Infinity;
  fromSync = false;
  loading = undefined;
  state = { members: [], byId: {} };
}
