// 认证头新鲜度判定（纯函数，供 background 与单测共用）。
// 背景：抓包得到的认证头可能早已失效（用户重新登录后 token 轮换），若同步时照发旧 token，
// 后端可能判定异常并踢掉浏览器会话——表现为「点一次同步登录态，浏览器就提示 session 过期」。
// 故只有「可确信是当前会话」的头才允许写入请求头。

import { parseJwtExpiry } from './jwt';

/** 认证头条目：值为抓包得到的原始 header 值，at 为抓包时间戳（ms）。at=0 表示旧版本数据、时间未知。 */
export interface AuthEntry { value: string; at: number }

/** 认证头 ↔ cookie 镜像关系：header 值 = prefix + 某 cookie 的实时值（如 "Bearer " + token）。 */
export interface AuthLink { cookie: string; prefix: string }

/** 抓包距今在此窗口内，视为「刚抓到、大概率仍是当前 token」。 */
export const AUTH_FRESH_MS = 10 * 60 * 1000; // 10 分钟

/**
 * 判定认证头是否「可确信新鲜」——可安全写入请求头。三种情形：
 *  ① 镜像已随实时 Cookie 校正（links 中有该头，且所镜像 cookie 当前存在）→ 值就是当前会话的；
 *  ② 是可解析且未过期的 JWT → 自带有效期，能自证当前有效；
 *  ③ 距抓包时间在 AUTH_FRESH_MS 内 → 刚抓到的，大概率仍是当前 token。
 * 其余（不透明 token 且抓包已超时 / 无时间戳的旧数据）一律视为陈旧快照。
 */
export function isAuthFresh(
  name: string,
  entry: AuthEntry,
  links: Record<string, AuthLink | string>,
  liveCookieNames: Set<string>,
  now: number,
): boolean {
  const rawLink = links[name];
  if (rawLink) {
    const link = typeof rawLink === 'string' ? { cookie: rawLink, prefix: '' } : rawLink;
    if (liveCookieNames.has(link.cookie)) return true;
  }
  // JWT 自带有效期：能解析就以 exp 为准，且**过期优先**——即便是刚抓到的，
  // 已过期的 token 发出去也必然被拒（甚至可能触发后端会话失效），不能算新鲜。
  const exp = parseJwtExpiry(entry.value);
  if (exp !== null) return exp - now > 0;
  return now - entry.at <= AUTH_FRESH_MS;
}