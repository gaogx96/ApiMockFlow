// formatJsonForDisplay：日志详情里「只展示、不改值」的 JSON 展开。
// 与既有 repairAndFormatJson 的边界：只做严格 parse，绝不跑修复器——展示的是服务器
// 真实返回，擅自「修复」会让内容与真实字节不一致，排障时误导。
import { describe, it, expect } from 'vitest';
import { formatJsonForDisplay, DISPLAY_FORMAT_MAX_CHARS } from '../shared/json-format';

describe('formatJsonForDisplay', () => {
  it('压缩 JSON 展开为缩进多行（行级 diff 的前提）', () => {
    const r = formatJsonForDisplay('{"code":0,"data":{"id":1,"name":"a"}}');
    expect(r.formatted).toBe(true);
    expect(r.text.split('\n').length).toBeGreaterThan(3);
    expect(r.text).toContain('  "code": 0');
  });

  it('数组同样展开', () => {
    const r = formatJsonForDisplay('[1,2,3]');
    expect(r.formatted).toBe(true);
    expect(r.text).toContain('\n');
  });

  it('非 JSON（HTML / 纯文本）原样返回，不报错', () => {
    for (const s of ['<html><body>hi</body></html>', 'plain text', 'OK']) {
      const r = formatJsonForDisplay(s);
      expect(r.formatted).toBe(false);
      expect(r.text).toBe(s);
    }
  });

  it('非法 JSON 原样返回，不尝试修复', () => {
    const bad = "{'code':0}"; // 单引号 —— repairJson 能修，但展示不该静默改字节
    const r = formatJsonForDisplay(bad);
    expect(r.formatted).toBe(false);
    expect(r.text).toBe(bad);
  });

  it('空 / undefined → 空串', () => {
    expect(formatJsonForDisplay(undefined)).toEqual({ text: '', formatted: false });
    expect(formatJsonForDisplay('')).toEqual({ text: '', formatted: false });
  });

  it('超过体积阈值不格式化（避免展开成几十万行卡死渲染）', () => {
    const big = '{"a":"' + 'x'.repeat(DISPLAY_FORMAT_MAX_CHARS) + '"}';
    const r = formatJsonForDisplay(big);
    expect(r.formatted).toBe(false);
    expect(r.text).toBe(big);
  });

  it('以 { 或 [ 开头但后面是垃圾的，按非 JSON 处理', () => {
    expect(formatJsonForDisplay('{not json').formatted).toBe(false);
    expect(formatJsonForDisplay('   [ 1,2 ').formatted).toBe(false);
  });

  it('前导空白不影响识别', () => {
    const r = formatJsonForDisplay('\n  {"a":1}');
    expect(r.formatted).toBe(true);
  });
});
