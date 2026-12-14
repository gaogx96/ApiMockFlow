// ===== ApiMockFlow Background Service Worker =====
import { appendLog, getAllLogs, getLogsSince, countLogs, clearAll, clearScope, migrateFromStorageOnce } from './logStore';
import { isAuthFresh as isAuthFreshShared } from '../shared/auth-freshness';
import { buildFilterUrls } from '../shared/domain-filter';

console.log('[ApiMockFlow] Background worker started');

// 一次性把旧的 chrome.storage.local['interceptLog'] 数组迁入 IndexedDB（见 logStore）。
migrateFromStorageOnce().catch(() => {});

function setIcon(enabled: boolean) {
  const path = enabled ? {
    16: 'icons/icon16.png', 48: 'icons/icon48.png', 128: 'icons/icon128.png'
  } : {
    16: 'icons/icon16_gray.png', 48: 'icons/icon48_gray.png', 128: 'icons/icon128_gray.png'
  };
  chrome.action.setIcon({ path });
}

// Init icon on startup
storageGet('globalEnabled', true).then(setIcon);

// Inject interceptor into all existing tabs (for "use without refresh")
function injectAllTabs() {
  chrome.tabs.query({}, (tabs) => {
    const eligible = tabs.filter(t => t.id && t.url && !t.url.startsWith('chrome://') && !t.url.startsWith('chrome-extension://'));
    // Batch inject: 10 tabs at a time, 100ms apart
    const BATCH = 10;
    for (let i = 0; i < eligible.length; i += BATCH) {
      setTimeout(() => {
        eligible.slice(i, i + BATCH).forEach(tab => {
          // allFrames:true —— 业务页常装在 iframe 里（如 H+ 风格后台），只注入顶层框架会抓不到子框架的 XHR。
          // 与 manifest 的 all_frames 保持一致：声明式注入只覆盖「安装后新导航」，本路径兜住已打开的标签页。
          chrome.scripting.executeScript({ target: { tabId: tab.id!, allFrames: true }, files: ['content.js'] }).catch(() => {});
          // 严格 CSP 站点里 content.js 的 <script> 注入会被页面 CSP 拦掉，拦截器装不上。这里再用
          // world:'MAIN'（executeScript 的 world 自 Chrome 95 起支持）直接把 interceptor.js 注入主世界，
          // 绕过页面 CSP。interceptor 有 __APII_INIT 防重入守卫，与 content.js 的 script-tag 注入并存去重。
          chrome.scripting.executeScript({ target: { tabId: tab.id!, allFrames: true }, world: 'MAIN', files: ['interceptor.js'] }).catch(() => {});
        });
      }, Math.floor(i / BATCH) * 100);
    }
  });
}

// Auto-inject on install/update
chrome.runtime.onInstalled.addListener(() => {
  injectAllTabs();
});

interface Rule {
  id: string; name: string; groupId: string; enabled: boolean;
  match: { url: string; matchType: string; method: string; resourceType: string };
  actions: Array<{ type: string; operate: string; key: string; value: string }>;
}

interface RuleGroup { id: string; name: string; enabled: boolean; color: string; }

// ===== 导入校验限额（放大 ReDoS / 配额耗尽 风险的入口，唯一的外部不可信输入通道）=====
const IMPORT_MAX_RULES = 2000;
const IMPORT_MAX_GROUPS = 500;
const IMPORT_MAX_REGEX_LEN = 1000;
const IMPORT_MATCH_TYPES = ['exact', 'contains', 'regex', 'domain'];

// 保守启发式：识别最易触发灾难性回溯的结构。宁可误伤个别刁钻正则，
// 也不让导入的规则把用户页面主线程卡死。覆盖三类：
//   1) 量词套在「含量词的分组」上：(a+)+ (a*)* (.*x)+ (a+){2,} (a{1,}){2,}
//   2) 分组含开区间量词 {n,}，外层再加量词
//   3) 分组内交替再加外层量词：(a|a)* (a|ab)+ —— 重叠交替回溯
function looksCatastrophic(src: string): boolean {
  // 分组内含 +/*/{n,} 量词，外层再套 +/*/{n,}
  if (/\((?=[^)]*[+*]|[^)]*\{\d+,\})[^)]*\)\s*(?:[+*]|\{\d+,?\d*\})/.test(src)) return true;
  // 分组内含交替，外层再套 +/*/{n,}
  if (/\([^)]*\|[^)]*\)\s*(?:[+*]|\{\d+,?\d*\})/.test(src)) return true;
  return false;
}

// 校验单条规则的 match 是否可安全导入：url 必须是字符串、matchType 合法；
// 正则还需长度受限、无高回溯结构、且能编译。返回 false 表示该规则应被丢弃。
function isImportableMatch(m: any): boolean {
  if (!m || typeof m.url !== 'string') return false;
  if (m.matchType && IMPORT_MATCH_TYPES.indexOf(m.matchType) < 0) return false;
  if (m.matchType === 'regex') {
    if (m.url.length > IMPORT_MAX_REGEX_LEN) return false;
    if (looksCatastrophic(m.url)) return false;
    try { new RegExp(m.url); } catch { return false; }
  }
  return true;
}

// ===== Storage helpers =====
function storageGet<T>(key: string, def: T): Promise<T> {
  return new Promise((r) => chrome.storage.local.get(key, (res) => r(res[key] !== undefined ? res[key] : def)));
}
function storageSet(key: string, val: any): Promise<void> {
  return new Promise((r) => chrome.storage.local.set({ [key]: val }, r));
}
function storageSetMany(values: Record<string, unknown>): Promise<void> {
  return new Promise((r) => chrome.storage.local.set(values, r));
}

// ===== Auth header capture (方案1: 抓真实请求头) =====
// 监听页面实际发出的请求，按语义模式提取认证类请求头（不针对单一键名），
// 按 origin 缓存。用于 API Tester「同步登录态」时复用有效的 Authorization / token。
// 敏感信息只存内存 + chrome.storage.session（内存级，不落磁盘，浏览器关闭即清）。

const AUTH_NAME_RE = /token|auth|session|credential|api[-_]?key/i;
// origin -> { headerName: { value, at } }：at 为抓包时间戳（ms），用于判定认证头新鲜度。
// 值形状从「纯字符串」升级为「{value, at}」：旧 session 数据（纯字符串）经 normalizeAuthEntry 兼容，
// at 未知（记 0）→ 视为陈旧。无时间戳时无法区分「刚抓的」与「几天前抓的」，正是
// 「同步旧 token 导致后端踢会话」死循环的根因之一。
type AuthEntry = { value: string; at: number };
const authCache = new Map<string, Record<string, AuthEntry>>();
const AUTH_SESSION_KEY = 'authHeadersByOrigin';
const MAX_AUTH_ORIGINS = 30; // LRU 上限，控制内存/session 体积与隐私足迹

// 认证头新鲜度判定复用 shared/auth-freshness.ts 的纯函数（便于单测），此处仅作本地别名。
const isAuthFresh = isAuthFreshShared;

// origin -> { headerName: { cookie, prefix } }：抓包时若某认证头的值「以某个 cookie 的值结尾」，
// 记录这条「镜像」关系及其前缀。用于同步登录态时用实时 cookie 值校正过期认证头
// （如 shiro：Authorization 头与 shiroCookie 是同一 token，重新登录后 token 轮换需保持一致）。
// prefix 关键：常见写法是 `Authorization: Bearer <token>` 而 Cookie 里是【裸】token，
// 二者并不「恰好相等」，只是【后缀相等】。旧版用全等匹配会漏掉这种，导致镜像永不建立、
// 校正沦为空操作、轮换后仍塞旧 token（表现为「只同步了 Cookie，Authorization 没变」）。
type AuthLink = { cookie: string; prefix: string };
const authCookieLink = new Map<string, Record<string, AuthLink>>();
const AUTH_LINK_SESSION_KEY = 'authCookieLinkByOrigin';

// 兼容旧版持久化格式（headerName -> 纯字符串）：统一成 {value, at}；旧值无时间戳→at=0（视为陈旧）。
function normalizeAuthEntry(v: AuthEntry | string | undefined): AuthEntry | null {
  if (v === undefined || v === null) return null;
  if (typeof v === 'string') return { value: v, at: 0 };
  if (typeof v === 'object' && typeof (v as AuthEntry).value === 'string') {
    return { value: (v as AuthEntry).value, at: typeof (v as AuthEntry).at === 'number' ? (v as AuthEntry).at : 0 };
  }
  return null;
}
function normalizeAuthEntries(rec: Record<string, AuthEntry | string>): Record<string, AuthEntry> {
  const out: Record<string, AuthEntry> = {};
  for (const [k, v] of Object.entries(rec || {})) {
    const e = normalizeAuthEntry(v);
    if (e) out[k] = e;
  }
  return out;
}

// 兼容旧版持久化格式（headerName -> cookieName 纯字符串）：统一成 { cookie, prefix }
function normalizeAuthLink(v: AuthLink | string): AuthLink {
  return typeof v === 'string' ? { cookie: v, prefix: '' } : v;
}
function normalizeAuthLinks(rec: Record<string, AuthLink | string>): Record<string, AuthLink> {
  const out: Record<string, AuthLink> = {};
  for (const [k, v] of Object.entries(rec || {})) out[k] = normalizeAuthLink(v);
  return out;
}

function isAuthHeader(name: string): boolean {
  const n = name.toLowerCase();
  if (n === 'cookie') return false; // cookie 单独处理
  return n === 'authorization' || AUTH_NAME_RE.test(n);
}

function persistAuthCache() {
  // 恢复完成前不落盘：SW 重建初期 authCache 可能只含刚抓到的少量 origin，
  // 此时若全量覆盖 session 会丢失之前已保存的其它 origin（竞态）。
  if (!authCacheRestored) return;
  try {
    chrome.storage.session.set({
      [AUTH_SESSION_KEY]: Object.fromEntries(authCache),
      [AUTH_LINK_SESSION_KEY]: Object.fromEntries(authCookieLink),
    });
  } catch (_) { /* storage.session may be unavailable */ }
}

// SW 启动时从 session 恢复缓存（service worker 被回收后重建）
let authCacheRestored = false;
try {
  chrome.storage.session.get([AUTH_SESSION_KEY, AUTH_LINK_SESSION_KEY], (res) => {
    const saved = res?.[AUTH_SESSION_KEY];
    if (saved && typeof saved === 'object') {
      // 不覆盖恢复前已抓到的更新（更新的值更可信）
      for (const [origin, headers] of Object.entries(saved)) {
        if (!authCache.has(origin)) authCache.set(origin, normalizeAuthEntries(headers as Record<string, AuthEntry | string>));
      }
    }
    const savedLinks = res?.[AUTH_LINK_SESSION_KEY];
    if (savedLinks && typeof savedLinks === 'object') {
      for (const [origin, links] of Object.entries(savedLinks)) {
        if (!authCookieLink.has(origin)) authCookieLink.set(origin, normalizeAuthLinks(links as Record<string, AuthLink | string>));
      }
    }
    authCacheRestored = true;
  });
} catch (_) { authCacheRestored = true; /* session 不可用则直接放行落盘 */ }

// 抓取域名白名单：留空 = 抓取所有站点；非空 = 只监听这些域名（及子域），减少后台唤醒。
// 归一与 pattern 生成见 shared/domain-filter.ts（与弹窗共用，弹窗据此把无效条目标红）。
const WHITELIST_KEY = 'authCaptureWhitelist';

const authHeaderListener = (details: chrome.webRequest.OnBeforeSendHeadersDetails): chrome.webRequest.BlockingResponse | undefined => {
  const headers = details.requestHeaders;
  if (!headers) return;
  if (!/^https?:\/\//i.test(details.url)) return; // 只处理 http(s)
  let origin: string;
  try { origin = new URL(details.url).origin; } catch { return; }

  const found: Record<string, string> = {};
  let cookieHeader = '';
  for (const h of headers) {
    if (!h.value) continue;
    if (h.name.toLowerCase() === 'cookie') { cookieHeader = h.value; continue; }
    if (isAuthHeader(h.name)) found[h.name] = h.value;
  }
  if (Object.keys(found).length === 0) return;

  // 检测「认证头 ↔ cookie」镜像：某认证头的值【等于或以】某个 cookie 的值【结尾】时，
  // 记下该 cookie 名与前缀。同步登录态时据此用「prefix + 实时 cookie 值」重建过期 token。
  // 例：Authorization: "Bearer eyJ..."、Cookie 里 shiro=eyJ... → { cookie:'shiro', prefix:'Bearer ' }。
  const foundLinks: Record<string, AuthLink> = {};
  if (cookieHeader) {
    const cookiePairs: Record<string, string> = {};
    for (const seg of cookieHeader.split(';')) {
      const i = seg.indexOf('=');
      if (i > 0) cookiePairs[seg.slice(0, i).trim()] = seg.slice(i + 1).trim();
    }
    for (const [hn, hv] of Object.entries(found)) {
      for (const [cn, cv] of Object.entries(cookiePairs)) {
        // cookie 值需足够长，避免短值巧合成为无关认证头的后缀而误建镜像。
        if (!cv || cv.length < 8 || !hv.endsWith(cv)) continue;
        const prefix = hv.slice(0, hv.length - cv.length);
        // 前缀只接受空串或「方案词 + 可选空格」（如 "Bearer "），排除偶然后缀匹配。
        if (prefix === '' || /^[A-Za-z][\w.-]*\s?$/.test(prefix)) {
          foundLinks[hn] = { cookie: cn, prefix };
          break;
        }
      }
    }
  }

  const prev = authCache.get(origin) || {};
  // 只为「值发生变化」的头刷新时间戳：同一 token 反复出现不应不断续期，
  // 否则一个早已失效但页面还在偶尔发的旧 token 会被误判为「新鲜」。
  const nowAt = Date.now();
  const merged: Record<string, AuthEntry> = { ...prev };
  let changed = false;
  for (const [hn, val] of Object.entries(found)) {
    const cur = prev[hn];
    if (!cur || cur.value !== val) { merged[hn] = { value: val, at: nowAt }; changed = true; }
  }
  const prevLinks = authCookieLink.get(origin) || {};
  const mergedLinks = { ...prevLinks, ...foundLinks };
  // 仅在发生变化时写 session，避免每个请求都写入
  if (changed
    || JSON.stringify(prevLinks) !== JSON.stringify(mergedLinks)) {
    authCache.delete(origin);          // 重新插入到末尾（LRU：最近使用）
    authCache.set(origin, merged);
    if (Object.keys(mergedLinks).length > 0) authCookieLink.set(origin, mergedLinks);
    while (authCache.size > MAX_AUTH_ORIGINS) {
      const oldest = authCache.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      authCache.delete(oldest);
      authCookieLink.delete(oldest);
    }
    persistAuthCache();
  }
  return;
};

// 按白名单重建 webRequest 监听（白名单变化时收窄/放开 filter）
function registerAuthListener(whitelist: string[]) {
  if (!chrome.webRequest?.onBeforeSendHeaders) return;
  try { chrome.webRequest.onBeforeSendHeaders.removeListener(authHeaderListener); } catch (_) { /* not yet added */ }
  const urls = buildFilterUrls(whitelist);
  try {
    chrome.webRequest.onBeforeSendHeaders.addListener(authHeaderListener, { urls, types: ['xmlhttprequest'] }, ['requestHeaders', 'extraHeaders']);
  } catch (_) {
    // 兜底：buildFilterUrls 已逐条校验过 pattern 合法性，正常不会走到这里。万一仍被拒
    // （如未来 Chrome 收紧了 pattern 语法），宁可退回全站也不要让「同步登录态」彻底失灵——
    // 这与旧版「某条非法就整条回退」不同：旧版是常态触发且静默扩大范围，这里只是最后一道保险。
    try {
      chrome.webRequest.onBeforeSendHeaders.addListener(authHeaderListener, { urls: ['<all_urls>'], types: ['xmlhttprequest'] }, ['requestHeaders', 'extraHeaders']);
    } catch (_2) { /* ignore */ }
  }
}

// MV3：webRequest 监听必须在 SW 顶层【同步】注册。若只在 .then() 里异步挂，
// SW 被回收后重新唤醒时会晚一拍——Chrome 据「唤醒那一刻是否已有监听」决定要不要
// 为该事件唤醒 SW，晚注册会导致 SW 休眠后再也捕获不到页面 XHR 的认证头
// （表现为「同步登录态只同步到 Cookie、Authorization 一个没抓到」）。
// 故先同步挂 <all_urls> 兜底，再按白名单收窄（registerAuthListener 会先 remove 再 add）。
if (chrome.webRequest?.onBeforeSendHeaders) {
  try {
    chrome.webRequest.onBeforeSendHeaders.addListener(
      authHeaderListener, { urls: ['<all_urls>'], types: ['xmlhttprequest'] }, ['requestHeaders', 'extraHeaders'],
    );
  } catch (_) { /* ignore */ }
}
// 启动时按当前白名单收窄，并在白名单变化时重建
storageGet<string[]>(WHITELIST_KEY, []).then(registerAuthListener);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes[WHITELIST_KEY]) {
    registerAuthListener(changes[WHITELIST_KEY].newValue || []);
  }
});

// 读取某 URL 对应 origin 的认证头缓存（优先内存，miss 时查 session）。
// 返回带抓包时间的条目；调用方据 at 判定新鲜度（是否写入请求头）。
function getAuthEntries(url: string): Promise<Record<string, AuthEntry>> {
  let origin: string;
  try { origin = new URL(url).origin; } catch { return Promise.resolve({}); }
  if (authCache.has(origin)) return Promise.resolve(authCache.get(origin)!);
  return new Promise((r) => {
    try {
      chrome.storage.session.get(AUTH_SESSION_KEY, (res) => {
        const all = res?.[AUTH_SESSION_KEY] || {};
        r(normalizeAuthEntries(all[origin] || {}));
      });
    } catch { r({}); }
  });
}

// 读取某 origin 的「认证头 ↔ cookie」镜像关系（优先内存，miss 时查 session）
function getAuthLinks(url: string): Promise<Record<string, AuthLink>> {
  let origin: string;
  try { origin = new URL(url).origin; } catch { return Promise.resolve({}); }
  if (authCookieLink.has(origin)) return Promise.resolve(authCookieLink.get(origin)!);
  return new Promise((r) => {
    try {
      chrome.storage.session.get(AUTH_LINK_SESSION_KEY, (res) => {
        const all = res?.[AUTH_LINK_SESSION_KEY] || {};
        r(normalizeAuthLinks(all[origin] || {}));
      });
    } catch { r({}); }
  });
}

// 用实时 cookie 校正抓取到的认证头：若某认证头的值在抓包时镜像自某 cookie，
// 而该 cookie 当前值已变化（重新登录后 token 轮换），则用「prefix + 最新 cookie 值」重建，
// 避免认证头与 Cookie 不一致（如 Authorization != shiroCookie）导致同步后仍 401。
function reconcileAuthWithCookies(
  auth: Record<string, string>,
  links: Record<string, AuthLink>,
  liveCookies: chrome.cookies.Cookie[],
): Record<string, string> {
  if (!links || Object.keys(links).length === 0) return auth;
  const live = new Map(liveCookies.map((c) => [c.name, c.value]));
  const out: Record<string, string> = { ...auth };
  for (const [headerName, link] of Object.entries(links)) {
    const { cookie, prefix } = normalizeAuthLink(link);
    const liveVal = live.get(cookie);
    if (liveVal === undefined || out[headerName] === undefined) continue;
    const rebuilt = prefix + liveVal;
    if (out[headerName] !== rebuilt) out[headerName] = rebuilt;
  }
  return out;
}

// 判定一个认证头是否「可确信新鲜」——见 shared/auth-freshness.ts。
// 关键：陈旧头若照发，会把已失效 token 送去后端，可能触发会话失效/防重放踢人——
// 这正是「同步登录态后浏览器 session 过期」死循环的根因。宁可少写一个头，也不发毒头。

// 常见「二级公共后缀」关键词：当倒数第二段是这些、且顶级域是 2 字母国家码时，
// 注册域应取三段（如 example.com.cn / example.co.uk / example.com.br / example.co.in）。
// 用启发式取代硬编码后缀表，覆盖 br/in/mx 等未列出的国家，避免把注册域误判成
// com.br 之类的公共后缀，从而在父域兜底时对整个 *.com.br 过度抓取 Cookie（跨站泄露）。
const SLD_KEYWORDS = new Set([
  'com', 'net', 'org', 'gov', 'edu', 'co', 'ac', 'or', 'ne', 'go', 'ltd', 'me', 'biz', 'info',
]);

// 推断可注册域（父域）。IP / localhost / 已是两段域 → 返回 null（无需兜底）
function getBaseDomain(hostname: string): string | null {
  if (!hostname || hostname.includes(':') || /^[\d.]+$/.test(hostname) || hostname === 'localhost') return null;
  const parts = hostname.split('.');
  if (parts.length <= 2) return null;
  const tld = parts[parts.length - 1];
  const sld = parts[parts.length - 2];
  // TLD 是 2 字母国家码且二级段是公共后缀关键词 → 注册域取三段
  if (tld.length === 2 && SLD_KEYWORDS.has(sld.toLowerCase())) {
    return parts.slice(-3).join('.');
  }
  return parts.slice(-2).join('.');
}

// 获取该 URL 可用的 Cookie：精确匹配 + 父域兜底（解决登录域与接口子域不一致）
async function getCookiesForUrl(url: string): Promise<chrome.cookies.Cookie[]> {
  const primary = (await new Promise<chrome.cookies.Cookie[]>((r) => chrome.cookies.getAll({ url }, (c) => r(c || [])))) || [];
  let host = '';
  try { host = new URL(url).hostname; } catch { return primary; }
  const base = getBaseDomain(host);
  if (!base) return primary;
  const byDomain = (await new Promise<chrome.cookies.Cookie[]>((r) => chrome.cookies.getAll({ domain: base }, (c) => r(c || [])))) || [];
  // getAll({domain}) 会返回注册域「及其所有子域」的 Cookie（含 admin.* 等兄弟子域）。
  // 只保留作用域覆盖目标 host 的：域名等于 host、或 host 落在该 Cookie 域之下（父域兜底的本意）。
  // 兄弟/无关子域（host 不在其域下）一律剔除，避免把 admin.example.com 的 Cookie 带到 api.example.com。
  const hostLc = host.toLowerCase();
  const scoped = byDomain.filter((c) => {
    const d = (c.domain || '').replace(/^\./, '').toLowerCase();
    return !!d && (hostLc === d || hostLc.endsWith('.' + d));
  });
  // 按 name 合并，精确匹配（primary）覆盖父域兜底
  const map = new Map<string, chrome.cookies.Cookie>();
  for (const c of scoped) map.set(c.name, c);
  for (const c of primary) map.set(c.name, c);
  return [...map.values()];
}

// ===== SSRF 主机判定 =====
// 把十进制/十六进制/八进制等各种 IPv4 写法归一后再判定内网，堵住
// http://2130706433/ (=127.0.0.1)、http://0x7f000001/、http://0177.0.0.1/ 之类的编码绕过。
function ipv4ToInt(host: string): number | null {
  const toNum = (p: string): number | null => {
    if (/^0x[0-9a-f]+$/i.test(p)) return parseInt(p, 16);
    if (/^0[0-7]+$/.test(p)) return parseInt(p, 8);
    if (/^\d+$/.test(p)) return parseInt(p, 10);
    return null;
  };
  const parts = host.split('.');
  if (parts.length === 4) {
    let n = 0;
    for (const p of parts) { const v = toNum(p); if (v === null || v < 0 || v > 255) return null; n = n * 256 + v; }
    return n >>> 0;
  }
  if (parts.length === 1) { const v = toNum(parts[0]); if (v === null || v < 0 || v > 0xffffffff) return null; return v >>> 0; }
  return null; // 2/3 段的奇异写法不常见，交给下游解析
}

function isPrivateIpv4Int(n: number): boolean {
  const a = (n >>> 24) & 255, b = (n >>> 16) & 255;
  if (a === 127) return true;                        // 127.0.0.0/8 loopback
  if (a === 10) return true;                          // 10.0.0.0/8
  if (a === 0) return true;                           // 0.0.0.0/8（含裸 0）
  if (a === 192 && b === 168) return true;            // 192.168.0.0/16
  if (a === 172 && b >= 16 && b <= 31) return true;   // 172.16.0.0/12
  if (a === 169 && b === 254) return true;            // 169.254.0.0/16（含 169.254.169.254 元数据）
  return false;
}

// 是否为应拦截的内网/环回主机（已归一各种编码）。allowInternalNetwork 开启时不调用。
function isBlockedHost(rawHost: string): boolean {
  const host = (rawHost || '').replace(/^\[|\]$/g, '').toLowerCase();
  if (!host) return true; // 空主机拦掉
  // 名称型环回：localhost / *.localhost / 末尾带点
  if (host === 'localhost' || host === 'localhost.' || host.endsWith('.localhost')) return true;
  // IPv6 环回 / 未指定 / 链路本地(fe80::/10) / 唯一本地(fc00::/7)
  if (host === '::1' || host === '::' || /^fe80:/.test(host) || /^f[cd][0-9a-f]{2}:/.test(host)) return true;
  // IPv4-mapped IPv6，如 ::ffff:127.0.0.1
  const mapped = host.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) { const n = ipv4ToInt(mapped[1]); if (n !== null && isPrivateIpv4Int(n)) return true; }
  // 各种进制写法的 IPv4（点分/单整数/十六进制/八进制）
  const asInt = ipv4ToInt(host);
  if (asInt !== null && isPrivateIpv4Int(asInt)) return true;
  return false;
}

// ===== Detached panel window =====
// 把整个 popup UI 弹成独立窗口，切换浏览器标签页不会关闭它。
// 单例：已存在则聚焦，窗口 id 存 session（跨 SW 重启存活，浏览器关闭即清）。
const PANEL_WINDOW_KEY = 'panelWindowId';
const PANEL_W = 680;
const PANEL_H = 740;

async function openPanelWindow(): Promise<void> {
  const url = chrome.runtime.getURL('popup.html?window=1');
  const saved: number | undefined = await new Promise((res) =>
    chrome.storage.session.get(PANEL_WINDOW_KEY, (r) => res(r?.[PANEL_WINDOW_KEY]))
  );
  if (typeof saved === 'number') {
    try {
      await chrome.windows.get(saved);
      await chrome.windows.update(saved, { focused: true });
      return;
    } catch (_) { /* 窗口已关闭，继续新建 */ }
  }
  const created = await chrome.windows.create({ url, type: 'popup', width: PANEL_W, height: PANEL_H });
  if (created?.id != null) chrome.storage.session.set({ [PANEL_WINDOW_KEY]: created.id });
}

chrome.windows.onRemoved.addListener((closedId) => {
  chrome.storage.session.get(PANEL_WINDOW_KEY, (r) => {
    if (r?.[PANEL_WINDOW_KEY] === closedId) chrome.storage.session.remove(PANEL_WINDOW_KEY);
  });
});

// ===== Message handler =====
let logWriteQueue: Promise<unknown> = Promise.resolve();
let historyWriteQueue: Promise<unknown> = Promise.resolve();
let observeWriteQueue: Promise<unknown> = Promise.resolve();

// ===== 日志来源标签页 =====
// 短时缓存 tabId → title，避免同一页面的一连串请求都各查一次 chrome.tabs.get。
// 短 TTL（5s）是因为标签页标题会随页面导航变化；缓存仅用于给观察日志补标题，
// 过期顶多显示一个稍旧的标题，不影响正确性。
const TAB_TITLE_TTL_MS = 5000;
const tabTitleCache = new Map<number, { title: string; at: number }>();
function getTabTitle(tabId: number): Promise<string | undefined> {
  const hit = tabTitleCache.get(tabId);
  if (hit && Date.now() - hit.at < TAB_TITLE_TTL_MS) return Promise.resolve(hit.title);
  return new Promise((resolve) => {
    try {
      chrome.tabs.get(tabId, (tab) => {
        // 标签页已关闭时 lastError 会置位，读 tab 会抛——统一吞掉，标题缺失不影响日志本身。
        const title = !chrome.runtime.lastError && typeof tab?.title === 'string' ? tab.title : '';
        if (title) tabTitleCache.set(tabId, { title, at: Date.now() });
        resolve(title || undefined);
      });
    } catch { resolve(undefined); }
  });
}
// 标签页关闭时清掉缓存，避免 tabId 复用后显示到另一个页面的标题。
chrome.tabs.onRemoved.addListener((tabId) => { tabTitleCache.delete(tabId); });

// 单条日志的序列化上限。内容脚本全站注入，任意页面都能伪造 APII_LOG → LOG_SAVE
// 投递任意大字符串。合法拦截日志由 interceptor 侧按 LOG_BODY_LIMIT 截断，正常远小于此；
// 超限者判定为滥用/异常，直接拒收，避免一条超大 entry 撑爆存储或拖垮每次写入的 stringify。
const MAX_LOG_ENTRY_BYTES = 16 * 1024 * 1024;

// LOG_SAVE 落盘前的净化：只保留已知顶层字段（丢弃页面伪造的多余键），并做基本类型校验。
// 不做敏感头脱敏（本工具为个人调试用途，需要保留完整头/体供复制排障）。
// 注意 tabId/tabTitle 不在白名单里：它们由 background 从 sender 侧补写，不接受页面/内容脚本自报，
// 否则页面可以伪造任意 tabId 把日志嫁祸到别的标签页。见 LOG_SAVE 处理器。
const LOG_ENTRY_KEYS = new Set([
  'id', 'timestamp', 'url', 'method', 'ruleIds', 'ruleNames',
  'originalRequest', 'modifiedRequest', 'originalResponse', 'modifiedResponse',
  'cancelled', 'delayed', 'delayMs', 'kind', 'resourceType', 'warnings',
]);
function sanitizeLogEntry(raw: any): any | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  // 必备字段类型校验（与内容脚本桥接处一致，纵深防御）
  if (typeof raw.url !== 'string' || typeof raw.method !== 'string' || typeof raw.timestamp !== 'number') return null;
  const out: Record<string, any> = {};
  for (const k of LOG_ENTRY_KEYS) if (raw[k] !== undefined) out[k] = raw[k];
  // 单条体积上限：超限直接丢弃（合法日志远小于此）。这次 stringify 顺带把字节数缓存到 _bytes，
  // 供 logStore 写入裁剪复用，避免落盘时再对该条重复 stringify。
  let size: number;
  try { size = JSON.stringify(out).length * 2; } catch { return null; }
  if (size > MAX_LOG_ENTRY_BYTES) return null;
  out._bytes = size;
  return out;
}

// 与弹窗 isObservedLog 同口径：无 kind 字段的历史日志按「未命中规则」视为观察日志。
// 条数/总量双上限裁剪与「整条淘汰、绝不截断单条 body」的语义已下沉到 logStore.appendLog。
function isObservedLogEntry(log: any): boolean {
  return log.kind === 'observed' || (!log.kind && (!log.ruleIds || log.ruleIds.length === 0));
}

const WEB_REQUEST_TYPE_MAP: Record<string, string> = {
  main_frame: 'document', sub_frame: 'document', script: 'script', stylesheet: 'stylesheet',
  image: 'image', font: 'font', media: 'media', other: 'other', ping: 'other',
  websocket: 'other', webbundle: 'other', csp_report: 'other',
};

// 观察开关的内存快照。旧实现每个 onCompleted 事件都 Promise.all 三次 storage.local.get，
// 而 XHR/fetch 在上面第 531 行就被 WEB_REQUEST_TYPE_MAP 挡掉，真正付这笔代价的是
// 每个 script/stylesheet/image/font/media/main_frame —— 一个普通页面 50~200 次。
// 改法：顶层只发一次 get(['a','b','c'])，整条 SW 生命周期共用同一个在途 promise。
// 注意不能「首行同步返回」：冷启动时种子还没回来，此时 return 会把真实观察事件丢掉，
// 表现为观察日志出现无法解释的空洞。这里让事件排队等这一次种子，一条都不丢。
// 与下方 onMessage 里 SET_OBSERVE 的写回保持同步，避免读路径读到过期值。
interface ObserveState { globalEnabled: boolean; observeEnabled: boolean; observeResourceTypes: string[] }
const observeState: ObserveState = {
  globalEnabled: true,
  observeEnabled: false,
  observeResourceTypes: ['fetch', 'xmlhttprequest'],
};
const observeStateReady: Promise<ObserveState> = new Promise((resolve) => {
  try {
    chrome.storage.local.get(['globalEnabled', 'observeEnabled', 'observeResourceTypes'], (res) => {
      if (res?.globalEnabled !== undefined) observeState.globalEnabled = res.globalEnabled !== false;
      if (res?.observeEnabled !== undefined) observeState.observeEnabled = res.observeEnabled === true;
      if (Array.isArray(res?.observeResourceTypes)) observeState.observeResourceTypes = res.observeResourceTypes;
      resolve(observeState);
    });
  } catch { resolve(observeState); }
});
// 开关变化时同步内存（弹窗改了 observe/global 后，已排队的 onCompleted 也能看到最新值）。
// 只关心这三个键；SET_OBSERVE 的写回本身也会触发这里，双保险。
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.globalEnabled) observeState.globalEnabled = changes.globalEnabled.newValue !== false;
  if (changes.observeEnabled) observeState.observeEnabled = changes.observeEnabled.newValue === true;
  if (changes.observeResourceTypes && Array.isArray(changes.observeResourceTypes.newValue)) {
    observeState.observeResourceTypes = changes.observeResourceTypes.newValue;
  }
});

// Fetch/XHR are logged by the page interceptor with body details. Other resource types
// can only be observed from webRequest, so keep their logs lightweight and non-duplicated.
chrome.webRequest.onCompleted.addListener((details) => {
  const resourceType = WEB_REQUEST_TYPE_MAP[details.type];
  if (!resourceType || !/^https?:\/\//i.test(details.url)) return;
  // 来源标签页在事件里就有（details.tabId，可能为 -1 表示非标签页发起），与 LOG_SAVE 走 sender
  // 一样补进条目，保证两类日志的来源筛选口径一致。标题要异步查，不阻塞写入。
  const tabId = typeof details.tabId === 'number' && details.tabId >= 0 ? details.tabId : undefined;
  observeStateReady.then((st) => {
    if (!st.globalEnabled || !st.observeEnabled || !st.observeResourceTypes.includes(resourceType)) return;
    const responseHeaders: Record<string, string> = {};
    for (const header of details.responseHeaders || []) {
      if (header.name) responseHeaders[header.name] = header.value || '';
    }
    const log: Record<string, any> = {
      id: `wr-${details.requestId}-${Date.now()}`,
      timestamp: Date.now(), url: details.url, method: details.method,
      ruleIds: [], ruleNames: [],
      originalRequest: { headers: {}, body: undefined },
      modifiedRequest: { url: details.url, headers: {}, body: undefined },
      originalResponse: { status: details.statusCode, statusText: details.statusLine || '', headers: responseHeaders, body: '' },
      modifiedResponse: undefined,
      cancelled: false, delayed: false, delayMs: 0,
      kind: 'observed', resourceType,
      ...(tabId !== undefined ? { tabId } : {}),
    };
    logWriteQueue = logWriteQueue.then(async () => {
      if (tabId !== undefined) {
        const title = await getTabTitle(tabId);
        if (title) log.tabTitle = title;
      }
      await appendLog(log);
    });
  }).catch(() => {});
// Do not restrict `types` here. Some Chrome versions reject an entire listener
// registration when a newer webRequest type is unavailable, which silently left
// only the page-level Fetch/XHR observer working.
}, { urls: ['<all_urls>'] }, ['responseHeaders']);

chrome.runtime.onMessage.addListener((msg: any, _sender: any, sendResponse: any) => {
  // 纵深防御：只处理本扩展自身（popup / 内容脚本）发来的消息。当前清单无
  // externally_connectable，外部网页本就无法直连；此校验防止未来放开该配置时被动暴露。
  if (_sender && _sender.id && _sender.id !== chrome.runtime.id) return;
  const t = msg.type;

  if (t === 'OPEN_PANEL') {
    openPanelWindow()
      .then(() => sendResponse({ success: true }))
      .catch((err: any) => sendResponse({ success: false, error: err?.message || 'unknown' }));
    return true;
  }

  if (t === 'GET_STATE') {
    Promise.all([
      storageGet('globalEnabled', true), storageGet('rules', []),
      storageGet<RuleGroup[]>('groups', []), storageGet('observeEnabled', false),
      storageGet<string[]>('observeResourceTypes', ['fetch', 'xmlhttprequest'])
    ]).then(([ge, r, g, observeEnabled, observeResourceTypes]) => {
      if (g.length === 0) {
        g = [{ id: 'default', name: '默认分组', enabled: true, color: '#1677ff' }];
      }
      sendResponse({ globalEnabled: ge, rules: r, groups: g, observeEnabled, observeResourceTypes });
    });
    return true;
  }

  if (t === 'SET_OBSERVE') {
    const p = msg.payload || {};
    const enabled = p.enabled === true;
    const allowedTypes = ['fetch', 'xmlhttprequest', 'document', 'script', 'stylesheet', 'image', 'font', 'media', 'other'];
    const resourceTypes = Array.isArray(p.resourceTypes)
      ? p.resourceTypes.filter((x: unknown): x is string => typeof x === 'string' && allowedTypes.includes(x))
      : ['fetch', 'xmlhttprequest'];
    // 立即更新内存快照：用户刚点完开关，紧接着到达的 onCompleted 必须按新值判定，
    // 不能等 storage.onChanged 绕一圈回来（那中间可能漏掉几条观察日志）。
    observeState.observeEnabled = enabled;
    observeState.observeResourceTypes = resourceTypes;
    // Serial + atomic write: rapid checkbox clicks must not let an earlier async
    // write overwrite the latest selection, nor briefly sync half the state.
    observeWriteQueue = observeWriteQueue.then(() => storageSetMany({
      observeEnabled: enabled,
      observeResourceTypes: resourceTypes,
    }));
    observeWriteQueue
      .then(() => sendResponse({ success: true, observeEnabled: enabled, observeResourceTypes: resourceTypes }))
      .catch(() => sendResponse({ success: false }));
    return true;
  }

  if (t === 'GET_RULES') { storageGet('rules', []).then(sendResponse); return true; }
  if (t === 'SAVE_RULES') { storageSet('rules', msg.payload).then(() => sendResponse({ success: true })); return true; }
  if (t === 'UPSERT_RULE') {
    if (!msg.payload?.id) { sendResponse({ success: false, error: 'Invalid rule: missing id' }); return true; }
    storageGet<Rule[]>('rules', []).then(rules => {
      const idx = rules.findIndex(r => r.id === msg.payload.id);
      if (idx >= 0) rules[idx] = msg.payload;
      else rules.push(msg.payload);
      return storageSet('rules', rules);
    }).then(() => sendResponse({ success: true }))
      .catch((err: any) => sendResponse({ success: false, error: err?.message || 'unknown' }));
    return true;
  }
  if (t === 'SAVE_GROUPS') {
    var gs: RuleGroup[] = msg.payload;
    if (!Array.isArray(gs) || gs.length === 0) {
      gs = [{ id: 'default', name: '默认分组', enabled: true, color: '#1677ff' }];
    }
    storageSet('groups', gs).then(() => sendResponse({ success: true }));
    return true;
  }
  if (t === 'DELETE_RULE') {
    const deleteId = msg.payload?.id;
    if (!deleteId) { sendResponse({ success: false, error: 'Missing rule id' }); return true; }
    storageGet<Rule[]>('rules', []).then(rules => {
      storageSet('rules', rules.filter(r => r.id !== deleteId)).then(() => sendResponse({ success: true }));
    });
    return true;
  }

  if (t === 'TOGGLE_GLOBAL') {
    // 存储仍按原样写 msg.payload（不改持久化数据形状）；内存快照统一按「非 false 即启用」
    // 归一，与 observeStateReady 里的读路径口径一致。
    observeState.globalEnabled = msg.payload !== false;
    storageSet('globalEnabled', msg.payload).then(() => {
      setIcon(msg.payload);
      if (msg.payload) injectAllTabs();
      sendResponse({ success: true });
    });
    return true;
  }

  if (t === 'TOGGLE_RULE') {
    const { ruleId, enabled } = msg.payload || {};
    if (!ruleId) { sendResponse({ success: false, error: 'Missing ruleId' }); return true; }
    storageGet<Rule[]>('rules', []).then(rules => {
      const r = rules.find(x => x.id === ruleId);
      if (r) { r.enabled = enabled; storageSet('rules', rules).then(() => sendResponse({ success: true })); }
      else sendResponse({ success: false });
    });
    return true;
  }

  if (t === 'TOGGLE_GROUP') {
    const { groupId, enabled } = msg.payload || {};
    storageGet<RuleGroup[]>('groups', []).then(groups => {
      const g = groups.find(x => x.id === groupId);
      if (g) { g.enabled = enabled; storageSet('groups', groups).then(() => sendResponse({ success: true })); }
      else sendResponse({ success: false });
    });
    return true;
  }

  if (t === 'EXPORT_RULES') {
    Promise.all([storageGet('rules', []), storageGet('groups', [])])
      .then(([r, g]) => sendResponse(JSON.stringify({ rules: r, groups: g }, null, 2)));
    return true;
  }

  if (t === 'IMPORT_RULES') {
    try {
      const d = JSON.parse(msg.payload);
      if (!d.rules && !d.groups) {
        sendResponse({ success: false, error: '文件中没有找到规则或分组数据' });
        return true;
      }
      // 条目/分组数量上限：拒绝海量导入耗尽 chrome.storage 配额（默认约 5MB）
      if (Array.isArray(d.rules) && d.rules.length > IMPORT_MAX_RULES) {
        sendResponse({ success: false, error: `规则条目过多（${d.rules.length} 条，上限 ${IMPORT_MAX_RULES}），已拒绝导入` });
        return true;
      }
      if (Array.isArray(d.groups) && d.groups.length > IMPORT_MAX_GROUPS) {
        sendResponse({ success: false, error: `分组过多（${d.groups.length} 个，上限 ${IMPORT_MAX_GROUPS}），已拒绝导入` });
        return true;
      }
      const ps: Promise<void>[] = [];
      let skipped = 0;
      if (d.rules && Array.isArray(d.rules)) {
        // 基本字段校验 + match 合法性（含正则长度/高回溯结构/可编译性）校验
        const shapeOk = d.rules.filter((r: any) => r && r.id && r.name && Array.isArray(r.actions));
        const validRules = shapeOk.filter((r: any) => isImportableMatch(r.match));
        skipped = d.rules.length - validRules.length;
        // Strip injectScript actions from imported rules for security
        for (const rule of validRules) {
          rule.actions = rule.actions.filter((a: any) => a && a.type && a.type !== 'injectScript');
        }
        ps.push(storageSet('rules', validRules));
      }
      if (d.groups && Array.isArray(d.groups) && d.groups.length > 0) {
        const validGroups = d.groups.filter((g: any) => g && g.id && g.name);
        ps.push(storageSet('groups', validGroups));
      }
      Promise.all(ps).then(() => sendResponse({ success: true, skipped }));
    } catch { sendResponse({ success: false, error: 'Invalid JSON' }); }
    return true;
  }

  // ---- API Tester: proxy request (bypasses CORS) ----
  if (t === 'API_TEST_REQUEST') {
    const { method = 'GET', url = '', headers = {}, body, bodyType = 'raw', refreshCookie = false } = (msg.payload || {}) as { method: string; url: string; headers: Record<string, string>; body?: string; bodyType?: string; refreshCookie?: boolean };
    if (!url || !/^https?:\/\//i.test(url)) {
      sendResponse({ error: '仅支持 http:// 和 https:// 协议' });
      return false;
    }
    // SSRF protection: block private/internal IPs (unless user allows it)
    // 返回 { ok, allowInternal }：allowInternal 决定 fetch 是否可自动跟随重定向。
    function checkSSRF(): Promise<{ ok: boolean; allowInternal: boolean }> {
      return storageGet<boolean>('allowInternalNetwork', false).then(allowInternal => {
        if (allowInternal) return { ok: true, allowInternal: true }; // user allowed, skip check
        try {
          const host = new URL(url).hostname;
          if (isBlockedHost(host)) {
            sendResponse({ error: '不允许访问内网地址（如需访问请点击盾牌图标放行内网）' });
            return { ok: false, allowInternal: false };
          }
        } catch (_) {}
        return { ok: true, allowInternal: false };
      });
    }
    const start = Date.now();

    async function doRequest(allowInternal: boolean) {
      const hdrs = new Headers(headers || {});

      // Attach / refresh browser cookies.
      // - refreshCookie=true: always override the Cookie header with current browser cookies
      //   (fixes stale hardcoded login state in saved requests).
      // - otherwise: only attach when the user hasn't set a Cookie header.
      let liveCookies: chrome.cookies.Cookie[] = [];
      if (refreshCookie || !hdrs.has('Cookie')) {
        try {
          liveCookies = await getCookiesForUrl(url);
          if (liveCookies.length > 0) {
            const cookieStr = liveCookies.map(c => `${c.name}=${c.value}`).join('; ');
            hdrs.set('Cookie', cookieStr);
          }
        } catch (_) { /* cookies permission may be missing */ }
      }

      // refreshCookie 语义为「同步登录态」：一并用捕获到的最新认证头覆盖同名头，
      // 解决 Authorization / token 过期导致的登录态丢失。
      // 若认证头镜像自某 cookie（如 shiro token），用实时 cookie 值校正，避免过期 token 与 Cookie 不一致导致 401。
      if (refreshCookie) {
        try {
          const entries = await getAuthEntries(url);
          const links = await getAuthLinks(url);
          const now = Date.now();
          const liveNames = new Set(liveCookies.map(c => c.name));
          // 只把「可确信新鲜」的条目交给校正逻辑；陈旧快照不写入请求头，
          // 避免把失效 token 发给后端触发会话失效（见 isAuthFresh 注释）。
          const freshEntries: Record<string, AuthEntry> = {};
          for (const [name, entry] of Object.entries(entries)) {
            if (isAuthFresh(name, entry, links, liveNames, now)) freshEntries[name] = entry;
          }
          const auth = Object.fromEntries(Object.entries(freshEntries).map(([k, e]) => [k, e.value]));
          const reconciled = reconcileAuthWithCookies(auth, links, liveCookies);
          for (const [k, v] of Object.entries(reconciled)) if (v) hdrs.set(k, v);
        } catch (_) { /* ignore */ }
      }

      const init: RequestInit = { method, headers: hdrs };
      // 只对初始 URL 校验主机不足以防 SSRF：默认 redirect:'follow' 时，公网服务器可用
      // 302 Location: http://169.254.169.254/ 之类把请求引到内网/云元数据且不再二次校验。
      // 未放行内网时改用 'manual'——3xx 会得到 type==='opaqueredirect'（status 0、无头），
      // 我们据此拒绝跟随并明确提示；放行内网时才允许自动跟随。
      init.redirect = allowInternal ? 'follow' : 'manual';
      if (body && method !== 'GET' && method !== 'HEAD') {
        if (bodyType === 'urlencoded') {
          try { init.body = new URLSearchParams(body); }
          catch { init.body = body; }
        } else if (bodyType === 'form' || bodyType === 'multipart') {
          try {
            const form = new FormData();
            const parts = JSON.parse(body);
            if (Array.isArray(parts)) parts.forEach((p: any) => form.append(String(p.name || ''), String(p.value ?? '')));
            init.body = form;
            for (const key of [...hdrs.keys()]) if (key.toLowerCase() === 'content-type') hdrs.delete(key);
          } catch { init.body = body; }
        } else init.body = body;
      }

      // 30s timeout via AbortController
      const ac = new AbortController();
      const tm = setTimeout(() => ac.abort(), 30000);
      init.signal = ac.signal;

      try {
        const resp = await fetch(url, init);
        clearTimeout(tm);
        // manual 模式下遇到 3xx：不暴露 Location、无法逐跳重校验，直接拒绝跟随。
        if (resp.type === 'opaqueredirect') {
          sendResponse({ error: '目标发生重定向，已出于 SSRF 防护阻止自动跟随（重定向目标未经内网校验）。如确需跟随，请点击盾牌图标放行内网后重试。', duration: Date.now() - start });
          return;
        }
        const contentLength = resp.headers.get('content-length');
        const respBody = await resp.text();
        const respHdrs: Record<string, string> = {};
        resp.headers.forEach((v, k) => { respHdrs[k] = v; });
        sendResponse({
          status: resp.status, statusText: resp.statusText,
          headers: respHdrs, body: respBody.slice(0, 100000),
          duration: Date.now() - start,
          size: contentLength ? parseInt(contentLength, 10) : respBody.length,
        });
      } catch (err: unknown) {
        clearTimeout(tm);
        const errMsg = (err as Error).name === 'AbortError' ? '请求超时 (30s)' : (err as Error).message;
        sendResponse({ error: errMsg, duration: Date.now() - start });
      }
    }

    checkSSRF().then(({ ok, allowInternal }) => { if (ok) doRequest(allowInternal); });
    return true;
  }

  // ---- API Tester: 清空认证头缓存（免重启浏览器即可丢弃陈旧快照） ----
  // 场景：抓包得到的旧 token 一直被同步进请求头，触发后端会话失效/踢人死循环时，
  // 用户可一键清空，让下一次「同步登录态」只取浏览器实时 Cookie 与之后新抓到的头。
  if (t === 'CLEAR_AUTH_CACHE') {
    const rawUrl = (msg.payload?.url || '') as string;
    let origin: string | null = null;
    try { origin = rawUrl ? new URL(rawUrl).origin : null; } catch { origin = null; }
    if (origin) {
      authCache.delete(origin);
      authCookieLink.delete(origin);
    } else {
      authCache.clear();
      authCookieLink.clear();
    }
    persistAuthCache();
    sendResponse({ success: true });
    return true;
  }

  // ---- API Tester: fetch full login state (cookies + captured auth headers) ----
  if (t === 'GET_LOGIN_STATE') {
    const url = (msg.payload?.url || '') as string;
    if (!url || !/^https?:\/\//i.test(url)) {
      sendResponse({ error: '请先填写有效的 http(s) URL' });
      return true;
    }
    (async () => {
      let list: chrome.cookies.Cookie[] = [];
      try {
        list = await getCookiesForUrl(url);
      } catch (_) { /* cookies permission may be missing */ }
      const cookieStr = list.map(c => `${c.name}=${c.value}`).join('; ');
      const cookieCount = list.length;
      const entries = await getAuthEntries(url);
      const links = await getAuthLinks(url);
      const now = Date.now();
      const liveNames = new Set(list.map(c => c.name));
      // 只取「可确信新鲜」的认证头；陈旧快照不写入请求头（防旧 token 撞后端踢会话），
      // 其名字/时间单独回传给 UI 以便如实提示。
      const freshValues: Record<string, string> = {};
      const staleHeaders: { name: string; at: number; value: string }[] = [];
      for (const [name, entry] of Object.entries(entries)) {
        if (isAuthFresh(name, entry, links, liveNames, now)) freshValues[name] = entry.value;
        else staleHeaders.push({ name, at: entry.at, value: entry.value });
      }
      // 用实时 Cookie 校正镜像头（shiro 式：Authorization: Bearer <token> ↔ Cookie 裸 token），
      // 保证下发的是「前缀 + 当前实时 Cookie 值」，而非抓包时的旧值。
      const authHeaders = reconcileAuthWithCookies(freshValues, links, list);
      const mirroredNames: string[] = [];
      for (const [hn, link] of Object.entries(links)) {
        if (authHeaders[hn] !== undefined && liveNames.has(normalizeAuthLink(link).cookie)) mirroredNames.push(hn);
      }
      sendResponse({ cookieStr, cookieCount, authHeaders, mirroredNames, staleHeaders });
    })();
    return true;
  }

  // ---- API Tester: history ----
  if (t === 'API_TEST_HISTORY_GET') { storageGet<any[]>('apiHistory', []).then(sendResponse); return true; }
  if (t === 'API_TEST_HISTORY_SAVE') {
    if (!msg.payload) { sendResponse({ success: false }); return true; }
    historyWriteQueue = historyWriteQueue.then(async () => {
      const history = await storageGet<any[]>('apiHistory', []);
      history.unshift(msg.payload);
      if (history.length > 50) history.length = 50;
      await storageSet('apiHistory', history);
    });
    historyWriteQueue.then(() => sendResponse({ success: true })).catch(() => sendResponse({ success: false }));
    return true;
  }
  if (t === 'API_TEST_HISTORY_CLEAR') { storageSet('apiHistory', []).then(() => sendResponse({ success: true })); return true; }

  // ---- Saved Requests ----
  if (t === 'API_SAVED_GET') { storageGet<any[]>('savedRequests', []).then(sendResponse); return true; }

  // ---- Intercepted Request Log ----
  if (t === 'LOG_SAVE') {
    if (!msg.payload) { return false; }
    const entry = sanitizeLogEntry(msg.payload);
    if (!entry) { sendResponse({ ok: false }); return false; }
    // 来源标签页：只从 sender 侧取，不接受 payload 自报（sanitizeLogEntry 已把这两个键挡在外面），
    // 否则页面可以伪造 tabId 让日志「嫁祸」到别的标签页。sender.tab 只在内容脚本发来的消息里存在；
    // 扩展页（弹窗）发来的消息没有 tab，保持 undefined。
    // title 不需要额外权限：manifest 的 <all_urls> host permission 足以读取匹配标签页的标题。
    if (_sender?.tab?.id != null) {
      entry.tabId = _sender.tab.id;
      if (typeof _sender.tab.title === 'string') entry.tabTitle = _sender.tab.title;
    }
    // 串行化各写操作，避免近同时的 请求/响应 日志相互覆盖。追加到 IndexedDB（logStore）。
    logWriteQueue = logWriteQueue.then(() => appendLog(entry));
    logWriteQueue.then(() => sendResponse({ ok: true })).catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (t === 'LOG_GET') { getAllLogs().then(sendResponse); return true; }
  // 增量读取：返回 { entries, count }。entries 只含 seq > afterSeq 的新日志（newest-first）。
  // count 是当前总条数——调用方据此判断是否有旧条目被 500 条上限淘汰：只增不减时
  // count === 本地条数 + entries.length；否则（发生淘汰或清空）说明增量不足以维持一致视图，
  // 调用方应退回 LOG_GET 全量重建。
  if (t === 'LOG_GET_SINCE') {
    const afterSeq = typeof msg.payload?.afterSeq === 'number' ? msg.payload.afterSeq : -1;
    Promise.all([getLogsSince(afterSeq), countLogs()])
      .then(([entries, count]) => sendResponse({ entries, count }))
      .catch(() => sendResponse({ entries: [], count: 0 }));
    return true;
  }
  if (t === 'LOG_COUNT') { countLogs().then((n) => sendResponse(n)); return true; }
  if (t === 'LOG_CLEAR') {
    logWriteQueue = logWriteQueue.then(() => clearAll());
    logWriteQueue.then(() => sendResponse({ success: true })).catch(() => sendResponse({ success: false }));
    return true;
  }
  // 按视图隔离清空：只清本类（observed / rule），保留另一类。走 logWriteQueue 与 LOG_SAVE 串行化，
  // 避免与后台写入交错导致刚拦截的日志被旧快照覆盖（静默丢日志）。
  if (t === 'LOG_CLEAR_SCOPE') {
    const scope = msg.payload?.scope === 'rule' ? 'rule' : 'observed';
    // keep：保留“另一类”。observed 视图清空 → 保留非 observed（规则日志），反之亦然。
    const keep = (item: any) => scope === 'observed' ? !isObservedLogEntry(item) : isObservedLogEntry(item);
    logWriteQueue = logWriteQueue.then(() => clearScope(keep));
    logWriteQueue.then((len) => sendResponse({ success: true, remaining: len })).catch(() => sendResponse({ success: false }));
    return true;
  }
  if (t === 'API_SAVED_SAVE') {
    storageGet<any[]>('savedRequests', []).then(list => {
      list.unshift(msg.payload);
      if (list.length > 100) list.length = 100;
      storageSet('savedRequests', list).then(() => sendResponse({ success: true }));
    });
    return true;
  }
  if (t === 'API_SAVED_DELETE') {
    storageGet<any[]>('savedRequests', []).then(list => {
      const filtered = list.filter((x: any) => x.id !== msg.payload.id);
      storageSet('savedRequests', filtered).then(() => sendResponse({ success: true }));
    });
    return true;
  }
});
