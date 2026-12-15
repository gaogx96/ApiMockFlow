// shared/sanitize：导出脱敏。核心诉求是「宁可误杀，不可漏网」——
// 漏一处密钥就进了 AI 上下文 / 别人的机器。
import { describe, it, expect } from 'vitest';
import {
  isSensitiveKey, looksLikeSecretValue, redactValue, placeholderFor,
  sanitizeHeaders, sanitizeUrl, sanitizeBody, sanitizeStep,
} from '../shared/sanitize';
import type { ProjectStep } from '../shared/project-types';

const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';

describe('isSensitiveKey', () => {
  it('命中精确名单与键名模式', () => {
    for (const k of ['authorization', 'Cookie', 'set-cookie', 'x-api-key', 'token', 'access_token',
      'refresh-token', 'password', 'passwd', 'pwd', 'secret', 'sign', 'signature',
      'sessionid', 'session_id', 'credential', 'api_key', 'apikey', 'private_key', 'idToken']) {
      expect(isSensitiveKey(k), `${k} should be sensitive`).toBe(true);
    }
  });

  it('不误伤普通字段名', () => {
    for (const k of ['content-type', 'accept', 'user-agent', 'page', 'size', 'orderId', 'name', 'tokenizer']) {
      expect(isSensitiveKey(k), `${k} should NOT be sensitive`).toBe(false);
    }
  });
});

describe('looksLikeSecretValue', () => {
  it('识别 JWT / 长 hex / 长 base64', () => {
    expect(looksLikeSecretValue(JWT)).toBe(true);
    expect(looksLikeSecretValue(Buffer.alloc(20, 0xab).toString('hex'))).toBe(true); // 40 hex
    expect(looksLikeSecretValue('AbCdEf0123456789abcdefABCDEF0123456789+/')).toBe(true);
  });

  it('不误伤普通值', () => {
    expect(looksLikeSecretValue('')).toBe(false);
    expect(looksLikeSecretValue('hello world')).toBe(false);
    expect(looksLikeSecretValue('20')).toBe(false);
    expect(looksLikeSecretValue('application/json')).toBe(false);
    expect(looksLikeSecretValue('https://example.com/very/long/path/to/something')).toBe(false);
  });
});

describe('placeholderFor', () => {
  it('按键名归一：小写、非字母数字变下划线', () => {
    expect(placeholderFor('Authorization')).toBe('{{authorization}}');
    expect(placeholderFor('X-API-Key')).toBe('{{x_api_key}}');
    expect(placeholderFor('access_token')).toBe('{{access_token}}');
  });

  it('全为符号时退回 secret', () => {
    expect(placeholderFor('---')).toBe('{{secret}}');
  });
});

describe('redactValue', () => {
  it('保留 Bearer 方案前缀（不保留会导致后端 401）', () => {
    expect(redactValue('Authorization', `Bearer ${JWT}`)).toBe('Bearer {{authorization}}');
    expect(redactValue('Authorization', 'Basic dXNlcjpwYXNz')).toBe('Basic {{authorization}}');
  });

  it('无前缀则只给占位符', () => {
    expect(redactValue('Cookie', 'shiro=abc123')).toBe('{{cookie}}');
  });

  it('键名不敏感但值像 JWT：按值兜底脱敏', () => {
    expect(redactValue('x-trace', JWT)).toBe('{{x_trace}}');
  });

  it('空值 / 不敏感值返回 null', () => {
    expect(redactValue('Authorization', '')).toBeNull();
    expect(redactValue('Accept', 'application/json')).toBeNull();
  });
});

describe('sanitizeHeaders', () => {
  it('脱敏敏感头并记录；剔除托管头不算脱敏', () => {
    const r = sanitizeHeaders({
      Authorization: `Bearer ${JWT}`,
      'Content-Length': '123',
      Accept: 'application/json',
    });
    expect(r.value.Authorization).toBe('Bearer {{authorization}}');
    expect(r.value.Accept).toBe('application/json');
    expect(r.value['Content-Length']).toBeUndefined();
    expect(r.redactions).toEqual([{ where: 'header', key: 'Authorization' }]);
  });
});

describe('sanitizeUrl', () => {
  it('脱敏 query 里的令牌，保留其余参数', () => {
    const r = sanitizeUrl('https://a.com/api?token=abc123&page=1&secret=xyz');
    expect(r.value).toContain('token={{token}}');
    expect(r.value).toContain('page=1');
    expect(r.redactions.map((x) => x.key)).toEqual(['token', 'secret']);
  });

  it('无敏感参数时原样返回', () => {
    const r = sanitizeUrl('https://a.com/api?page=1&size=20');
    expect(r.value).toBe('https://a.com/api?page=1&size=20');
    expect(r.redactions).toEqual([]);
  });

  it('非法 URL 不抛错', () => {
    expect(() => sanitizeUrl('not a url')).not.toThrow();
  });
});

describe('sanitizeBody', () => {
  it('JSON：按字段名脱敏，嵌套也处理', () => {
    const r = sanitizeBody(JSON.stringify({
      user: 'admin',
      token: 'abc',
      nested: { access_token: 'xyz', page: 1 },
      list: [{ password: 'p' }, 'plain'],
    }));
    const obj = JSON.parse(r.value!);
    expect(obj.user).toBe('admin');
    expect(obj.token).toBe('{{token}}');
    expect(obj.nested.access_token).toBe('{{access_token}}');
    expect(obj.nested.page).toBe(1);
    expect(obj.list[0].password).toBe('{{password}}');
    expect(obj.list[1]).toBe('plain');
  });

  it('JSON：键名不敏感但值是 JWT，兜底脱敏', () => {
    const r = sanitizeBody(JSON.stringify({ data: JWT }));
    expect(JSON.parse(r.value!).data).toBe('{{data}}');
  });

  it('form-urlencoded：按参数名脱敏', () => {
    const r = sanitizeBody('user=admin&password=p&token=t');
    expect(r.value).toContain('password={{password}}');
    expect(r.value).toContain('token={{token}}');
    expect(r.value).toContain('user=admin');
  });

  it('纯文本：整段像密钥才整体替换，普通文本不动', () => {
    expect(sanitizeBody(JWT).value).toBe('{{body}}');
    expect(sanitizeBody('hello world').value).toBe('hello world');
  });

  it('multipart：按 Content-Disposition 里的字段名脱敏', () => {
    const body = '------b\r\nContent-Disposition: form-data; name="token"\r\n\r\nsecretvalue\r\n------b--';
    expect(sanitizeBody(body).value).toContain('{{token}}');
  });

  it('空 / undefined 原样返回', () => {
    expect(sanitizeBody(undefined).value).toBeUndefined();
    expect(sanitizeBody('').value).toBe('');
  });
});

describe('sanitizeStep', () => {
  const step = (over: Partial<ProjectStep> = {}): ProjectStep => ({
    id: 's1', name: 'POST /login', method: 'POST',
    url: 'https://a.com/login?token=abc',
    headers: { Authorization: `Bearer ${JWT}`, Accept: 'application/json', Cookie: 'sid=1' },
    body: JSON.stringify({ user: 'admin', password: 'p' }),
    sampleResponse: {
      status: 200,
      headers: { 'Set-Cookie': 'sid=2', 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 0, token: 'resp-token' }),
    },
    addedAt: 1,
    ...over,
  });

  it('头部/URL/请求体/响应头/响应体全都脱敏', () => {
    const r = sanitizeStep(step());
    expect(r.value.headers.Authorization).toBe('Bearer {{authorization}}');
    expect(r.value.headers.Cookie).toBe('{{cookie}}');
    expect(r.value.url).toContain('token={{token}}');
    expect(JSON.parse(r.value.body!).password).toBe('{{password}}');
    expect(r.value.sampleResponse!.headers['Set-Cookie']).toBe('{{set_cookie}}');
    expect(JSON.parse(r.value.sampleResponse!.body).token).toBe('{{token}}');
    expect(r.redactions.length).toBeGreaterThanOrEqual(6);
  });

  it('不修改入参（返回新对象）', () => {
    const orig = step();
    const snapshot = JSON.stringify(orig);
    sanitizeStep(orig);
    expect(JSON.stringify(orig)).toBe(snapshot);
  });
});
