/**
 * 公演日速报：一个队一场公演出一期，三块——公演集锦（从做好的公演切片里截）、上场成员演完后的直播、当天全团口袋房间（好玩的和风波）。
 * 程序备好素材、打好分 → 用户挑、改标题 → 只渲染一次（照切片的流程）。这里是存在「速报/速报.json」里的东西，和内容包要给出的提示词、画面。
 */
export type RecapBlock = 'stage' | 'live' | 'room' | 'news';

export const BLOCK_NAME: Record<RecapBlock, string> = {
  stage: '公演集锦',
  live: '演完之后的直播',
  room: '口袋房间',
  news: '今日风波'
};

/* 房间里的一条消息（服务器 /opinion/picks、/opinion/incidents/{id} 给的，粉丝昵称已经换成「粉丝」） */
export interface RecapMessage {
  id: number;
  t: number;
  bj: string;      // 北京时间 YYYY-MM-DD HH:mm:ss
  member: string;
  type: string;    // TEXT、音频、图片、回复、礼物回复 …
  text: string;
  media: { kind: 'image' | 'audio'; url: string; duration: number | null } | null;
}

/* 公演切片成片里的一句字幕（成片里的时间） */
export interface ClipLine {
  start: number;
  end: number;
  text: string;
}

export interface RecapLiveRef {
  liveId: string;
  userId: string;
  name: string;
  start: number;   // 开播时间（毫秒）
  title: string;
  from: number;    // 这一段在直播里的时间（秒）
  to: number;
}

export interface RecapCandidate {
  id: string;            // S1、L3-1、R12、N5
  block: RecapBlock;
  member: string;        // 成员名字；公演集锦写队名
  team: string;          // HII、SII、NIII 这样的写法
  title: string;         // 标题卡和时间轴上的标题（可以改）
  summary: string;       // 发生了什么
  score: number;         // 速报分（统一打分；还没打的是初筛分）
  why: string;
  picked: boolean;       // 放进这一期
  order: number;         // 推荐顺序（越小越前）
  note?: string;         // 打分时给的剪辑建议
  dupOf?: string;        // 和哪一条是同一件事
  ending?: boolean;      // 放在最后收尾（轻松的一条）
  clip?: { file: string; title: string; lines: Array<ClipLine> }; // stage：切片成片（相对「切片」文件夹）和它的字幕
  live?: RecapLiveRef;   // live
  messages?: Array<RecapMessage>; // room、news
}

export interface RecapLiveInfo {
  liveId: string;
  userId: string;
  name: string;
  start: number;
  title: string;
  seconds: number;
  playStreamPath: string;
  msgFilePath: string;
}

export interface RecapOutput {
  video: string;
  cover: string;
  cover43: string;
  text: string;
  seconds: number;
}

export interface RecapInfo {
  version: 1;
  liveId: string;        // 公演的 liveId
  team: string;          // HII
  teamColor: string;
  show: string;          // 《Another Season》
  date: string;          // 2026.12.02（北京）
  day: string;           // 2026-12-02（北京）
  status: 'preparing' | 'waiting' | 'done';
  createdAt: number;
  updatedAt: number;
  onStage: Array<string>;          // 上场成员
  lives: Array<RecapLiveInfo>;     // 看过的直播
  candidates: Array<RecapCandidate>;
  coverPoints: Array<string>;      // 封面上的看点（可以改）
  coverFrame?: { file: string; at: number }; // 封面用公演切片里的哪一帧
  output?: RecapOutput;
}

/* ---------- 内容包要给出的 ---------- */

export interface LiveFindInput {
  member: string;
  team: string;
  show: string;
  date: string;
  startBj: string;     // 开播时间（北京）HH:mm
  title: string;
  onStage: Array<string>;
  script: string;      // 20 秒一行的识别稿 + 弹幕反应
}

export interface LiveScriptInput {
  member: string;
  team: string;
  date: string;
  seconds: number;
  onStage: Array<string>;
  summary: string;
  note: string;
  hint: string;        // 本机识别的参考稿
}

export interface StagePickInput {
  team: string;
  show: string;
  title: string;
  lines: string;       // 「[12.3-15.0] 字幕」一行一句
  seconds: number;     // 截多长（秒）
}

export interface RankInput {
  team: string;
  show: string;
  date: string;
  day: string;
  candidates: string;  // JSON
}

export interface RecapPrompts {
  liveFind(input: LiveFindInput): string;
  liveScript(input: LiveScriptInput): string;
  stagePick(input: StagePickInput): string;
  rank(input: RankInput): string;
}

export interface RecapCardInput {
  block: string;       // 块名
  index: number;       // 第几段（从 1 开始）
  total: number;
  kind: RecapBlock;
  member: string;
  team: string;
  teamColor: string;
  show: string;        // 公演集锦：公演名
  title: string;
  date: string;        // 12.02
}

export interface RecapCoverInput {
  frameFile: string | undefined; // 公演画面（png/jpg，1920×1080）
  width: number;                 // 1920 或 1440，高 1080
  team: string;
  teamColor: string;
  show: string;
  date: string;
  points: Array<string>;
}

export interface RecapRoomFrameInput {
  member: string;
  team: string;
  teamColor: string;
  messages: Array<{ id: number; time: string; text: string; reply?: string; voice?: number; member?: string }>; // 已经冒出来的消息，最后一条是新的
}

export interface RecapGraphics {
  card(input: RecapCardInput): Promise<Buffer>;               // 每段前面的标题卡（1920×1080 png）
  cover(input: RecapCoverInput): Promise<Buffer>;             // 封面（png）
  roomFrame(input: RecapRoomFrameInput): Promise<Buffer>;     // 房间卡片左边的手机（1920×1080 透明 png，只画左边 608 宽）
  tag(kind: RecapBlock, date: string): Promise<Buffer | null>; // 叠在画面上的标签（1920×1080 透明 png），不要就是 null
  end(input: { team: string; teamColor: string; date: string }): Promise<Buffer>; // 片尾
}

export interface RecapPack {
  prompts: RecapPrompts;
  graphics: RecapGraphics;
}
