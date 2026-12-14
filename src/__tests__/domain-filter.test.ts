import { describe, it, expect } from 'vitest';
import {
  normalizeDomain, isValidPatternHost, isIpOrSingleLabel,
  domainToPatterns, splitWhitelist, buildFilterUrls,
} from '../shared/domain-filter';

describe('normalizeDomain', () => {
  it('去掉协议、路径、端口', () => {
    expect(normalizeDomain('https://a.com/x?y=1')).toBe('a.com');
    expect(normalizeDomain('http://a.com:8080')).toBe('a.com');
    expect(normalizeDomain('a.com')).toBe('a.com');
  });

  it('去掉前导通配符', () => {
    expect(normalizeDomain('*.a.com')).toBe('a.com');
    expect(normalizeDomain('**.a.com')).toBe('a.com');
  });

  it('大小写归一', () => {
    expect(normalizeDomain('A.CoM')).toBe('a.com');
  });

  it('空 / 纯空白 → null', () => {
    expect(normalizeDomain('')).toBeNull();
    expect(normalizeDomain('   ')).toBeNull();
  });

  it('IPv6 去掉方括号（随后由 isValidPatternHost 判定不可用）', () => {
    expect(normalizeDomain('[::1]')).toBe('::1');
    expect(isValidPatternHost(normalizeDomain('[::1]')!)).toBe(false);
  });
});

describe('isValidPatternHost', () => {
  it('接受普通域名与内网主机名', () => {
    for (const h of ['a.com', 'sub.a.com', 'localhost', 'my_host.local', '192.168.1.1']) {
      expect(isValidPatternHost(h)).toBe(true);
    }
  });

  it('拒绝会破坏 match pattern 的写法', () => {
    for (const h of ['', '::1', 'foo bar.com', 'a.com/x', 'a.com:8080', 'a..b']) {
      expect(isValidPatternHost(h)).toBe(false);
    }
  });

  it('通配只允许在最左一段', () => {
    expect(isValidPatternHost('*.a.com')).toBe(true);
    expect(isValidPatternHost('a.*.com')).toBe(false);
  });

  it('拒绝超长主机名', () => {
    expect(isValidPatternHost('a'.repeat(254))).toBe(false);
  });
});

describe('isIpOrSingleLabel', () => {
  it('IP / localhost / 单标签 → true', () => {
    expect(isIpOrSingleLabel('192.168.1.1')).toBe(true);
    expect(isIpOrSingleLabel('localhost')).toBe(true);
    expect(isIpOrSingleLabel('intranet')).toBe(true);
    expect(isIpOrSingleLabel('::1')).toBe(true);
  });

  it('多段域名 → false', () => {
    expect(isIpOrSingleLabel('a.com')).toBe(false);
  });
});

describe('domainToPatterns', () => {
  it('域名生成两条（本体 + 子域）', () => {
    expect(domainToPatterns('a.com')).toEqual(['*://a.com/*', '*://*.a.com/*']);
  });

  it('IP / localhost 只生成一条', () => {
    expect(domainToPatterns('192.168.1.1')).toEqual(['*://192.168.1.1/*']);
    expect(domainToPatterns('localhost')).toEqual(['*://localhost/*']);
  });
});

describe('splitWhitelist', () => {
  it('合法条目归入 valid，非法归入 invalid（保留原文）', () => {
    const r = splitWhitelist(['a.com', '[::1]', 'b.com', 'foo bar.com']);
    expect(r.valid).toEqual(['a.com', 'b.com']);
    expect(r.invalid).toEqual(['[::1]', 'foo bar.com']);
  });

  it('归一后重复的条目去重', () => {
    const r = splitWhitelist(['a.com', '*.a.com', 'https://a.com/x']);
    expect(r.valid).toEqual(['a.com']);
    expect(r.invalid).toEqual([]);
  });

  it('空列表 → 两者皆空', () => {
    expect(splitWhitelist([])).toEqual({ valid: [], invalid: [] });
  });
});

describe('buildFilterUrls', () => {
  it('空白名单 → 抓全部（保持原语义）', () => {
    expect(buildFilterUrls([])).toEqual(['<all_urls>']);
  });

  it('全部无效 → 抓全部', () => {
    expect(buildFilterUrls(['[::1]', 'foo bar.com'])).toEqual(['<all_urls>']);
  });

  it('部分无效时，合法条目照常生效（不再整条回退全站）', () => {
    const urls = buildFilterUrls(['a.com', '[::1]']);
    expect(urls).toEqual(['*://a.com/*', '*://*.a.com/*']);
    expect(urls).not.toContain('<all_urls>');
  });

  it('产出的每条 pattern 都可用于 addListener', () => {
    const urls = buildFilterUrls(['a.com', '192.168.1.1', 'localhost', 'sub.example.co.uk']);
    for (const u of urls) {
      // 形如 *://<host>/*，主机位非空且不含冒号之外的非法字符
      expect(u).toMatch(/^\*:\/\/[^/]+\/\*$/);
      const host = u.slice('*://'.length, u.length - '/*'.length);
      expect(isValidPatternHost(host)).toBe(true);
    }
  });
});
