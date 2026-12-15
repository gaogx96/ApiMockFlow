// 两阶段脱敏：scanProject 扫描候选 → sanitizeStep/exportProject 按选择替换。
// 核心保证：未勾选的字段保持原文；空选择 = 不脱敏；不传选择 = 全部脱敏（兼容旧调用）。
import { describe, it, expect } from 'vitest';
import { scanStep, scanProject, sanitizeStep, maskPreview, candidateId, type RedactionCandidate } from '../shared/sanitize';
import { exportProject } from '../shared/project-export';
import type { Project, ProjectStep } from '../shared/project-types';

const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig';

function step(over: Partial<ProjectStep> = {}): ProjectStep {
  return {
    id: 's1', name: 'POST /login', method: 'POST',
    url: 'https://a.com/login?token=abc123',
    headers: { Authorization: `Bearer ${JWT}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ user: 'admin', password: 'p@ss', nested: { access_token: 'xyz' } }),
    sampleResponse: {
      status: 200,
      headers: { 'Set-Cookie': 'sid=xyz', 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 0, data: { token: 'resp-token', list: [] } }),
    },
    addedAt: 1,
    ...over,
  };
}

describe('scanStep', () => {
  it('列出全部候选，含定位/占位符/掩码预览/命中原因', () => {
    const c = scanStep(step());
    const keys = c.map((x) => x.key);
    expect(keys).toContain('Authorization');
    expect(keys).toContain('token');       // query + response body 各一
    expect(keys).toContain('password');
    expect(keys).toContain('access_token');
    expect(keys).toContain('Set-Cookie');

    const auth = c.find((x) => x.key === 'Authorization')!;
    expect(auth.where).toBe('header');
    expect(auth.placeholder).toBe('Bearer {{authorization}}'); // 方案前缀保留
    expect(auth.preview).toContain('Bearer eyJ');
    expect(auth.preview).not.toContain(JWT); // 预览必须掩码，不能露全值
    expect(auth.reason).toBe('key');
  });

  it('JSON 字段带 JSON Pointer 与展示路径', () => {
    const c = scanStep(step());
    const pw = c.find((x) => x.key === 'password')!;
    expect(pw.pointer).toBe('/password');
    expect(pw.path).toBe('password');
    const at = c.find((x) => x.key === 'access_token')!;
    expect(at.pointer).toBe('/nested/access_token');
    expect(at.path).toBe('nested.access_token');
  });

  it('键名不敏感但值像 JWT → reason=value', () => {
    const s = step({ body: JSON.stringify({ data: JWT }) });
    const c = scanStep(s);
    const hit = c.find((x) => x.key === 'data')!;
    expect(hit.reason).toBe('value');
  });

  it('每个候选 id 唯一（同键名在不同位置也不冲突）', () => {
    const c = scanStep(step());
    const ids = c.map((x) => x.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('扫描不修改步骤', () => {
    const s = step();
    const snapshot = JSON.stringify(s);
    scanStep(s);
    expect(JSON.stringify(s)).toBe(snapshot);
  });
});

describe('按选择脱敏', () => {
  it('只替换勾选的字段，未勾选保持原文', () => {
    const s = step();
    const all = scanStep(s);
    const authId = all.find((c) => c.key === 'Authorization')!.id;
    const sel = new Set([authId]);

    const r = sanitizeStep(s, sel);
    expect(r.value.headers.Authorization).toBe('Bearer {{authorization}}');
    // password 没勾 → 原文保留
    expect(JSON.parse(r.value.body!).password).toBe('p@ss');
    // query token 没勾 → 原文保留
    expect(r.value.url).toContain('token=abc123');
    // redactions 只报实际替换的
    expect(r.redactions).toEqual([{ where: 'header', key: 'Authorization' }]);
  });

  it('空选择 = 完全不脱敏', () => {
    const s = step();
    const r = sanitizeStep(s, new Set());
    expect(r.value.headers.Authorization).toBe(`Bearer ${JWT}`);
    expect(JSON.parse(r.value.body!).password).toBe('p@ss');
    expect(r.value.url).toContain('token=abc123');
    expect(r.redactions).toEqual([]);
  });

  it('不传选择 = 全部脱敏（兼容旧调用）', () => {
    const r = sanitizeStep(step());
    expect(r.value.headers.Authorization).toBe('Bearer {{authorization}}');
    expect(JSON.parse(r.value.body!).password).toBe('{{password}}');
    expect(r.value.url).toContain('token={{token}}');
    expect(r.redactions.length).toBeGreaterThanOrEqual(5);
  });

  it('响应体里的字段同样可单独选择', () => {
    const s = step();
    const all = scanStep(s);
    const ptId = all.find((c) => c.where === 'response-body' && c.key === 'token')!.id;
    const r = sanitizeStep(s, new Set([ptId]));
    // token 嵌套在 data 下（/data/token）
    expect(JSON.parse(r.value.sampleResponse!.body).data.token).toBe('{{token}}');
    // 请求体里的 password 没勾
    expect(JSON.parse(r.value.body!).password).toBe('p@ss');
  });
});

describe('exportProject 透传选择', () => {
  const project: Project = {
    id: 'p1', name: 'P', steps: [step()], createdAt: 1, updatedAt: 1,
  };

  it('不传选择 → 默认全脱敏（保持既有导出行为）', () => {
    const all = exportProject(project);
    const text = JSON.stringify(all.postman);
    expect(text).not.toContain(JWT);
    expect(all.redactions.length).toBeGreaterThan(0);
  });

  it('传入只勾 Authorization → 其它敏感值按原文出现在导出里', () => {
    const cands = scanProject(project);
    const authId = cands.find((c) => c.key === 'Authorization')!.id;
    const r = exportProject(project, new Set([authId]));
    const text = JSON.stringify(r.postman);
    expect(text).not.toContain(JWT);
    expect(text).toContain('p@ss');            // 未勾选的 password 原文保留
    expect(r.redactions).toEqual([{ where: 'header', key: 'Authorization' }]);
  });

  it('空选择 → 全部按原文导出', () => {
    const r = exportProject(project, new Set());
    expect(JSON.stringify(r.postman)).toContain('p@ss');
    expect(r.redactions).toEqual([]);
  });
});

describe('candidateId / maskPreview', () => {
  it('candidateId 由 stepId|where|pointer 组成', () => {
    expect(candidateId('s1', 'body', '/password')).toBe('s1|body|/password');
  });

  it('maskPreview 保留方案前缀，核心部分掩码', () => {
    expect(maskPreview('Bearer abcdefghijklmnop')).toBe('Bearer abcd••••••op');
    expect(maskPreview('short')).toBe('sh••••t'); // 5 字符：露头 2 + 尾 1
    expect(maskPreview('abc')).toBe('••••');      // ≤4 全掩码
    const p: RedactionCandidate[] = scanStep(step());
    for (const c of p) expect(c.preview).not.toContain(JWT);
  });
});
