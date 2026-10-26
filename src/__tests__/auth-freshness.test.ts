// 认证头新鲜度判定单测。
// 这是「同步登录态后浏览器 session 过期」死循环修复的核心：只有可确信是当前会话的头才允许
// 写入请求头；陈旧快照必须被跳过并移除，避免把失效 token 发给后端触发踢会话。
import { describe, it, expect } from 'vitest';
import { isAuthFresh, AUTH_FRESH_MS } from '../shared/auth-freshness';

// 造一个可解析、带 exp 的 JWT（不校验签名，只需三段 base64url + JSON payload）。
function makeJwt(payload: Record<string, unknown>): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `h.${b64(payload)}.s`;
}

const NOW = 1_700_000_000_000;
const noLinks: Record<string, never> = {};
const noLive = new Set<string>();

describe('isAuthFresh', () => {
  it('未过期 JWT → 新鲜（即使抓包时间很久）', () => {
    const jwt = makeJwt({ exp: (NOW + 3600_000) / 1000 });
    expect(isAuthFresh('Authorization', { value: jwt, at: 0 }, noLinks, noLive, NOW)).toBe(true);
  });

  it('已过期 JWT → 陈旧（即使刚抓到）', () => {
    const jwt = makeJwt({ exp: (NOW - 3600_000) / 1000 });
    expect(isAuthFresh('Authorization', { value: jwt, at: NOW }, noLinks, noLive, NOW)).toBe(false);
  });

  it('不透明 token 但抓包在窗口内 → 新鲜', () => {
    expect(isAuthFresh('Authorization', { value: 'opaque-abc', at: NOW - 60_000 }, noLinks, noLive, NOW)).toBe(true);
  });

  it('不透明 token 且抓包超出窗口 → 陈旧', () => {
    expect(isAuthFresh('Authorization', { value: 'opaque-abc', at: NOW - AUTH_FRESH_MS - 1 }, noLinks, noLive, NOW)).toBe(false);
  });

  it('无时间戳的旧数据（at=0，不透明 token）→ 陈旧', () => {
    expect(isAuthFresh('authorization', { value: 'legacy-opaque', at: 0 }, noLinks, noLive, NOW)).toBe(false);
  });

  it('镜像链路且所镜像 cookie 当前存在 → 新鲜（值会随实时 Cookie 重建）', () => {
    const links = { Authorization: { cookie: 'shiro', prefix: 'Bearer ' } };
    expect(isAuthFresh('Authorization', { value: 'Bearer old', at: 0 }, links, new Set(['shiro']), NOW)).toBe(true);
  });

  it('镜像链路但 cookie 当前不存在 → 不算新鲜（回落到时间/JWT 判定）', () => {
    const links = { Authorization: { cookie: 'shiro', prefix: 'Bearer ' } };
    expect(isAuthFresh('Authorization', { value: 'Bearer old', at: 0 }, links, new Set(['other']), NOW)).toBe(false);
  });

  it('兼容旧版镜像格式（纯字符串 cookie 名）', () => {
    const links = { Authorization: 'shiro' };
    expect(isAuthFresh('Authorization', { value: 'old', at: 0 }, links, new Set(['shiro']), NOW)).toBe(true);
  });
});