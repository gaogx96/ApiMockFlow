// shared/http-headers：请求头文本互转 + 托管头剔除。
import { describe, it, expect } from 'vitest';
import { headersToText, textToHeaders, MANAGED_HEADERS } from '../shared/http-headers';

describe('headersToText', () => {
  it('每行一个 Key: Value', () => {
    expect(headersToText({ A: '1', B: '2' })).toBe('A: 1\nB: 2');
  });

  it('默认剔除浏览器托管的头（改了也没用，只会让用户困惑）', () => {
    const t = headersToText({
      'Content-Length': '100',
      Host: 'a.com',
      'Sec-Fetch-Mode': 'cors',
      Authorization: 'Bearer x',
    });
    expect(t).not.toContain('Content-Length');
    expect(t).not.toContain('Host');
    expect(t).not.toContain('Sec-Fetch-Mode');
    expect(t).toContain('Authorization: Bearer x');
  });

  it('keepManaged=true 时全保留（排查需要看原始字节时）', () => {
    const t = headersToText({ Host: 'a.com' }, true);
    expect(t).toBe('Host: a.com');
  });

  it('空对象 → 空串', () => {
    expect(headersToText({})).toBe('');
    expect(headersToText(undefined as any)).toBe('');
  });
});

describe('textToHeaders', () => {
  it('往返一致（不含托管头时）', () => {
    const h = { Authorization: 'Bearer x', 'X-Trace': 'abc' };
    expect(textToHeaders(headersToText(h))).toEqual(h);
  });

  it('忽略空行与无冒号行', () => {
    expect(textToHeaders('A: 1\n\nbad-line\nB: 2')).toEqual({ A: '1', B: '2' });
  });

  it('值里含冒号时只按第一个冒号切分', () => {
    expect(textToHeaders('X-Time: 12:34:56')).toEqual({ 'X-Time': '12:34:56' });
  });

  it('空串 → 空对象', () => {
    expect(textToHeaders('')).toEqual({});
  });
});

describe('MANAGED_HEADERS', () => {
  it('全是小写且包含关键项', () => {
    for (const h of MANAGED_HEADERS) expect(h).toBe(h.toLowerCase());
    expect(MANAGED_HEADERS.has('content-length')).toBe(true);
    expect(MANAGED_HEADERS.has('host')).toBe(true);
  });
});
