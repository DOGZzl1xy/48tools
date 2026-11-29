/**
 * 争议内容：模型找爆点时标的怎么读、候选名单和切片说明里怎么标、两种找爆点的请求都问了没有。
 */
import { DISPUTE_TAG, readDispute } from './highlightDispute';
import { findRequest, readFound } from './highlightGemini';
import { stageFindRequest } from './highlightStage';
import { candidateLine, clipInfoLines, type ShowClip } from './highlightShow';
import type { Highlight } from './highlightTypes';

const clip: ShowClip = {
  index: 1, title: '标题', postTitle: '【成员甲】标题 | 20261129 直播切片', otherTitles: [], description: '简介。', start: 100, end: 180, duration: 70, score: 9
};

describe('争议内容', (): void => {
  test('标出来的就是这几个字', (): void => {
    expect(DISPUTE_TAG).toBe('争议内容');
  });

  test('模型明确说有才算', (): void => {
    for (const yes of [true, 'true', ' True ', '是', '有']) expect(readDispute(yes)).toBe(true);

    for (const no of [false, 'false', '', '无', '没有', '否', undefined, null, 0, 1, '攻击别的队伍']) expect(readDispute(no)).toBe(false);
  });

  test('两种找爆点的请求都要求填，提示里说了怎么填', (): void => {
    const live: ReturnType<typeof findRequest> = findRequest({ member: '测试成员', title: '测试直播' }, { start: 0, length: 1_800 }, 'QUJD', []);
    const stage: ReturnType<typeof stageFindRequest> = stageFindRequest(
      { member: 'SNH48 TEAM X', title: '《示例公演》' }, { start: 0, length: 1_200 }, 'AAAA', [], false,
      { team: 'X', teamColor: '#a9ca27', show: '《示例公演》', date: '2026.11.29' });

    for (const ask of [live, stage]) {
      const items: any = (ask.schema as any).properties.highlights.items;
      const prompt: string = (ask.parts[0] as { text: string }).text;

      expect(items.properties.dispute).toEqual({ type: 'BOOLEAN' });
      expect(items.required).toContain('dispute');
      expect(prompt).toContain('dispute');
      expect(prompt).toContain('写 true');
      expect(prompt).toContain('政治');
      expect(prompt).toContain('别的队伍');
      expect(prompt).toContain('阴阳怪气');   // 这种不标
      expect(prompt).toContain('某一个人');   // 针对个人的不标
      expect(prompt).toContain('照样选');     // 只是提醒，不影响选不选、打几分
    }
  });

  test('读结果：标了的带上，没标的没有这一项', (): void => {
    const found: Array<Highlight> = readFound({
      summary: '',
      highlights: [
        { start: '01:00', end: '02:00', title: '一', score: 9, dispute: true },
        { start: '03:00', end: '04:00', title: '二', score: 8, dispute: false },
        { start: '05:00', end: '06:00', title: '三', score: 8, dispute: 'true' },
        { start: '07:00', end: '08:00', title: '四', score: 8 }
      ]
    }, { start: 0, length: 1_800 }).highlights;

    expect(found.map((item: Highlight): boolean | undefined => item.dispute)).toEqual([true, undefined, true, undefined]);
    expect('dispute' in found[1]).toBe(false);
  });

  test('切片说明：只标这几个字。没切的标在标题前面，做好的切片多一行', (): void => {
    const item: Pick<Highlight, 'start' | 'end' | 'title' | 'score' | 'reason'> = { start: 300, end: 380, title: '标题', score: 8, reason: '说明' };

    expect(candidateLine(item)).toBe('    05:00 ~ 06:20 标题（8 分）说明');
    expect(candidateLine({ ...item, dispute: true })).toBe('    05:00 ~ 06:20 【争议内容】标题（8 分）说明');
    expect(clipInfoLines(clip)).not.toContain('    【争议内容】');
    expect(clipInfoLines(clip, true)).toEqual([
      '01. 【成员甲】标题 | 20261129 直播切片（01:40 ~ 03:00，70 秒，9 分）', '    简介。', '    【争议内容】', ''
    ]);
  });
});
