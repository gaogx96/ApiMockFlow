// 认证抓取白名单的域名归一与 match-pattern 生成（纯函数，background 与弹窗共用）。
//
// 背景：background 用 buildFilterUrls 把白名单转成 webRequest 的 urls 过滤条件。
// 旧实现只要「任意一条」生成非法 pattern，addListener 就整条抛错，catch 里静默回退
// 到 <all_urls>——白名单整体失效、变成全站抓取，且没有任何提示。用户以为自己限定了
// 范围，实际没有。这是易用性问题（工具悄悄按另一种配置工作），不是隐私问题。
//
// 修正：逐条校验，非法的丢弃并在 UI 标红，绝不再整条回退到全站。
// 校验刻意保守——宁可误判一条合法条目（用户能在 UI 上看到并修正），
// 也不能放过一条会让 addListener 抛错的（那会静默扩大采集范围）。

// 允许出现在 match pattern 主机位里的字符集：字母、数字、连字符、下划线（内网主机名常见）、点。
// 不含冒号（排除 IPv6 字面量）、不含方括号、不含空格——这几类都是 Chrome 会拒绝的形式。
const HOST_RE = /^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/;

// 去掉协议、前导 *.、端口、路径、查询、片段，得到裸主机名。
// IPv6 的方括号在此被去掉；其结果（如 `::1`）随后必然通不过 HOST_RE —— 这是有意的：
// Chrome 的 match pattern 对 IPv6 字面量支持不稳定，放进白名单只会触发上面那个回退陷阱。
// 无法用于白名单时 UI 会标红，用户可改用域名或直接留空（全站抓取）。
export function normalizeDomain(input: string): string | null {
  let s = (input || '').trim().toLowerCase();
  if (!s) return null;
  s = s.replace(/^\*+\.?/, ''); // 去掉前导 * 或 *.
  try {
    s = new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(s) ? s : 'http://' + s).hostname;
  } catch {
    s = s.replace(/[/:?#].*$/, ''); // 兜底：去掉端口/路径/查询
  }
  s = s.replace(/^\[|\]$/g, ''); // 去 IPv6 括号
  return s || null;
}

// 主机名能否安全地放进 `*://<host>/*`。空串、含非法字符一律 false。
export function isValidPatternHost(host: string): boolean {
  if (!host || host.length > 253) return false;
  if (host === '*') return true;
  // 通配只能出现在最左一段且形如 `*.example.com`，不能是 `a.*.com`
  if (host.startsWith('*.')) return HOST_RE.test(host.slice(2));
  return HOST_RE.test(host);
}

// IP、localhost、单标签主机不追加 "*." 子域 pattern（否则 match pattern 非法或无意义）
export function isIpOrSingleLabel(host: string): boolean {
  return /^[\d.]+$/.test(host) || host === 'localhost' || host.includes(':') || !host.includes('.');
}

export function domainToPatterns(domain: string): string[] {
  const pats = [`*://${domain}/*`];
  if (!isIpOrSingleLabel(domain)) pats.push(`*://*.${domain}/*`);
  return pats;
}

export interface WhitelistSplit {
  /** 归一后、可安全注册的域名（已去重，保持首次出现顺序）。 */
  valid: string[];
  /** 无法使用的原始条目（原样回传给 UI 标红，不丢用户的输入）。 */
  invalid: string[];
}

// 拆分白名单：逐条归一 + 校验。invalid 里保留用户的原文，便于界面提示「这一条不生效」。
export function splitWhitelist(whitelist: string[]): WhitelistSplit {
  const valid: string[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  for (const raw of whitelist || []) {
    const d = normalizeDomain(raw);
    if (!d || !isValidPatternHost(d)) { invalid.push(raw); continue; }
    if (seen.has(d)) continue;
    seen.add(d);
    valid.push(d);
  }
  return { valid, invalid };
}

// 把白名单转成 addListener 的 urls。空（或全部无效）→ <all_urls>，保持「留空 = 抓全部」的原语义。
// 这里产出的每一条都已通过校验，调用方不必再为「某条 pattern 非法导致整条注册失败」兜底。
export function buildFilterUrls(whitelist: string[]): string[] {
  const { valid } = splitWhitelist(whitelist);
  if (valid.length === 0) return ['<all_urls>'];
  const urls = new Set<string>();
  for (const d of valid) for (const p of domainToPatterns(d)) urls.add(p);
  return [...urls];
}
