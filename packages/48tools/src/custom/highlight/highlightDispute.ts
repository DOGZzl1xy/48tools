/**
 * 争议内容（用户 2026-11-29 要的合规检查）：找爆点时让模型顺便看一下这个片段有没有特别容易引起争议的内容，
 * 有的照样放进候选名单、照样打分，但在名单和切片说明里明确标出「争议内容」这几个字，让挑片的人自己决定。
 * 只标这几个字，不写具体是什么（用户 2026-11-30 定的）。
 * 要标的：谈政治；直白地、成片地攻击一大群人（别的队伍、别的团体、某一群粉丝，例如「除了 N 队以外的公演都是狗屎」）。
 * 不标的：阴阳怪气、玩梗；针对某一个人的吐槽、锐评。
 * 判断在提示词里（../basic/highlightPrompts、内容包的提示词）；模型在爆点的 dispute 里写 true / false（./highlightTypes 的 Highlight 里只记 true）。
 * 这里只管这几个字怎么写、模型给的结果怎么读。显示在 ./HighlightPickItem 和切片说明（./highlightShow）里。
 */
export const DISPUTE_TAG: string = '争议内容';

/* 走 agy 时模型不受格式约束，可能把 true 写成字 */
const YES: RegExp = /^(true|yes|是|有|有争议)$/i;

/* 读模型标的：明确说有才算 */
export function readDispute(value: unknown): boolean {
  return value === true || (typeof value === 'string' && YES.test(value.trim()));
}
