// sideBySideDiff：LCS 逐行比对。重点验证此前「按集合判断」出的三类错：
// 重复行改了标不出、行序变化误判、两栏行数不同错位。
import { describe, it, expect } from 'vitest';
import { sideBySideDiff, LCS_CELL_LIMIT } from '../shared/diff';

const kinds = (lines: { kind: string }[]) => lines.map(l => (l.kind || '=')).join('|');
const texts = (lines: { text: string }[]) => lines.map(l => l.text);

describe('sideBySideDiff', () => {
  it('两栏行数始终相等（严格对齐）', () => {
    const r = sideBySideDiff('a\nb\nc', 'a\nx\nc');
    expect(r.left.length).toBe(r.right.length);
  });

  it('单字段改动：只标那一行，上下文不动', () => {
    const r = sideBySideDiff('{\n  "size": 20,\n  "page": 1\n}', '{\n  "size": 50,\n  "page": 1\n}');
    expect(kinds(r.left)).toBe('=|del|=|=');
    expect(kinds(r.right)).toBe('=|add|=|=');
    expect(texts(r.left).filter((t, i) => r.left[i].kind === 'del')).toEqual(['  "size": 20,']);
    expect(texts(r.right).filter((t, i) => r.right[i].kind === 'add')).toEqual(['  "size": 50,']);
  });

  it('重复行改动能被识别（集合判断会漏）', () => {
    // 两个 "}" 完全一样：旧实现用 Set 判断「这行在另一侧存在吗」，改中间那个会被误判为无变化
    const a = '{\n  "a": 1,\n}\n{\n  "b": 2,\n}';
    const b = '{\n  "a": 1,\n}\n{\n  "b": 3,\n}';
    const r = sideBySideDiff(a, b);
    expect(r.left.some(l => l.kind === 'del')).toBe(true);
    expect(r.right.some(l => l.kind === 'add')).toBe(true);
    expect(r.left.length).toBe(r.right.length);
  });

  it('行序变化不被误判成整块修改', () => {
    // 三行顺序调换：LCS 会保留最长的共同子序列，只把位移的那部分标成增删
    const r = sideBySideDiff('a\nb\nc', 'b\nc\na');
    const changed = r.left.filter(l => l.kind !== '' && l.kind !== 'pad').length
      + r.right.filter(l => l.kind !== '' && l.kind !== 'pad').length;
    expect(changed).toBeLessThan(6); // 不是"全删全加"这种最坏结果
    expect(r.left.length).toBe(r.right.length);
  });

  it('新增行：右侧多一行，左侧补 pad', () => {
    const r = sideBySideDiff('a\nb', 'a\nnew\nb');
    expect(kinds(r.left)).toContain('pad');
    expect(kinds(r.right)).toContain('add');
    expect(r.left.length).toBe(r.right.length);
  });

  it('删除行：左侧多一行，右侧补 pad', () => {
    const r = sideBySideDiff('a\ngone\nb', 'a\nb');
    expect(kinds(r.left)).toContain('del');
    expect(kinds(r.right)).toContain('pad');
    expect(r.left.length).toBe(r.right.length);
  });

  it('完全相同：无任何增删标记', () => {
    const r = sideBySideDiff('a\nb\nc', 'a\nb\nc');
    expect(r.left.every(l => l.kind === '')).toBe(true);
    expect(r.right.every(l => l.kind === '')).toBe(true);
    expect(r.degraded).toBe(false);
  });

  it('超过 LCS 上限时降级为不对齐并标记 degraded', () => {
    const many = Array.from({ length: 600 }, (_, i) => `line${i}`).join('\n');
    const r = sideBySideDiff(many, many.replace('line300', 'changed'), 1000);
    expect(r.degraded).toBe(true);
    expect(r.left.every(l => l.kind === '')).toBe(true);
    expect(r.right.every(l => l.kind === '')).toBe(true);
  });

  it('默认上限是个有限值（防止 10MB body 卡死主线程）', () => {
    expect(Number.isFinite(LCS_CELL_LIMIT)).toBe(true);
    expect(LCS_CELL_LIMIT).toBeGreaterThan(0);
    expect(LCS_CELL_LIMIT).toBeLessThanOrEqual(1_000_000);
  });

  it('空字符串与单行能正确处理', () => {
    expect(() => sideBySideDiff('', 'a')).not.toThrow();
    const r = sideBySideDiff('', 'a');
    expect(r.left.length).toBe(r.right.length);
  });
});
