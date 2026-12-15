// shared/project-import：导回 .raw.json（含占位符还原）与 Postman Collection 导入。
import { describe, it, expect } from 'vitest';
import { parseProjectImport, restoreSecretsFromLocal } from '../shared/project-import';
import { exportProject } from '../shared/project-export';
import { placeholderValueMap } from '../shared/sanitize';
import type { Project, ProjectStep } from '../shared/project-types';

const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig';

function step(over: Partial<ProjectStep> = {}): ProjectStep {
  return {
    id: 's1', name: 'POST /login', method: 'POST',
    url: 'https://a.com/login?token=abc123',
    headers: { Authorization: `Bearer ${JWT}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ user: 'admin', password: 'p@ss' }),
    sampleResponse: { status: 200, headers: {}, body: JSON.stringify({ code: 0, token: 'resp-token' }) },
    addedAt: 1,
    ...over,
  };
}
const project = (): Project => ({ id: 'p1', name: 'P', steps: [step()], createdAt: 1, updatedAt: 1 });

describe('parseProjectImport — 本工具 raw.json', () => {
  it('导出 → 导入往返：名字、步骤数、示例响应都在', () => {
    const raw = exportProject(project()).raw;
    const r = parseProjectImport(JSON.stringify(raw));
    expect(r.ok).toBe(true);
    expect(r.source).toBe('raw');
    expect(r.project!.id).toBe('p1');
    expect(r.project!.name).toBe('P');
    expect(r.project!.steps.length).toBe(1);
    expect(r.project!.steps[0].method).toBe('POST');
    expect(r.project!.steps[0].sampleResponse?.status).toBe(200);
  });

  it('导回的是脱敏后的内容（占位符还在）', () => {
    const raw = exportProject(project()).raw;
    const r = parseProjectImport(JSON.stringify(raw));
    expect(r.project!.steps[0].headers.Authorization).toBe('Bearer {{authorization}}');
    expect(r.project!.steps[0].url).toContain('token={{token}}');
  });

  it('非法 JSON / 无 steps / 全无效步骤 → 明确报错', () => {
    expect(parseProjectImport('not json').ok).toBe(false);
    expect(parseProjectImport('{"format":"apimockflow-project"}').ok).toBe(false);
    expect(parseProjectImport('{"format":"apimockflow-project","steps":[]}').ok).toBe(true); // 空步骤合法
    const bad = parseProjectImport(JSON.stringify({ format: 'apimockflow-project', steps: [{}] }));
    expect(bad.ok).toBe(false);
  });

  it('保留 AI 补的扩展字段（dependsOn / assert / extract）', () => {
    const raw: any = JSON.parse(JSON.stringify(exportProject(project()).raw));
    raw.steps[0].dependsOn = ['s0'];
    raw.steps[0].assert = { status: 200 };
    raw.steps[0].extract = { token: 'data.token' };
    const r = parseProjectImport(JSON.stringify(raw));
    expect((r.project!.steps[0] as any).dependsOn).toEqual(['s0']);
    expect((r.project!.steps[0] as any).extract).toEqual({ token: 'data.token' });
  });
});

describe('restoreSecretsFromLocal — 导回时用本地真实值还原占位符', () => {
  it('同 id 步骤：Bearer {{authorization}} → 还原成真实值', () => {
    const raw = exportProject(project()).raw;
    const imported = parseProjectImport(JSON.stringify(raw)).project!;
    const restored = restoreSecretsFromLocal(imported, project());
    expect(restored.steps[0].headers.Authorization).toBe(`Bearer ${JWT}`);
    expect(restored.steps[0].url).toContain('token=abc123');
    expect(JSON.parse(restored.steps[0].body!).password).toBe('p@ss');
  });

  it('AI 新增的步骤（本地没有同 id）也按本地总表还原同名占位符', () => {
    const imported: Project = {
      ...project(),
      steps: [{ ...step({ id: 'new-step', headers: { Authorization: 'Bearer {{authorization}}' } }) }],
    };
    const restored = restoreSecretsFromLocal(imported, project());
    // 占位符名一致 → 用本地总表把真实值填回去（AI 新增步骤的 token 本来就是同一个）
    expect(restored.steps[0].headers.Authorization).toBe(`Bearer ${JWT}`);
  });

  it('本地没有的占位符保持原样（如 AI 新编的变量名）', () => {
    const imported: Project = {
      ...project(),
      steps: [{ ...step({ id: 'new-step', headers: { 'X-Custom': '{{unknown_var}}' } }) }],
    };
    const restored = restoreSecretsFromLocal(imported, project());
    expect(restored.steps[0].headers['X-Custom']).toBe('{{unknown_var}}');
  });

  it('Postman 导回（无步骤 id）也能还原：用整个本地项目的总表', () => {
    const col = {
      info: { name: 'P' },
      item: [{ name: '登录', request: { method: 'POST', header: [{ key: 'Authorization', value: 'Bearer {{authorization}}' }], url: 'https://a.com/login' } }],
    };
    const parsed = parseProjectImport(JSON.stringify(col)).project!;
    const restored = restoreSecretsFromLocal(parsed, project());
    expect(restored.steps[0].headers.Authorization).toBe(`Bearer ${JWT}`);
  });

  it('本地步骤的占位符映射：Bearer 保留前缀，核心值换回', () => {
    const map = placeholderValueMap(step());
    expect(map['{{authorization}}']).toBe(JWT);
    expect(map['{{password}}']).toBe('p@ss');
    expect(map['{{token}}']).toBe('abc123');
  });
});

describe('parseProjectImport — Postman Collection v2.1', () => {
  const col = {
    info: { name: '订单流程', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
    item: [
      {
        name: '登录',
        request: {
          method: 'POST',
          header: [{ key: 'Content-Type', value: 'application/json' }, { key: 'X-Off', value: '1', disabled: true }],
          url: { raw: 'https://a.com/login', query: [] },
          body: { mode: 'raw', raw: '{"u":"admin"}' },
        },
        response: [{ status: '200', header: [{ key: 'Content-Type', value: 'application/json' }], body: '{"code":0}' }],
      },
      {
        name: '查订单',
        request: { method: 'GET', header: [], url: 'https://a.com/orders?page=1' },
      },
    ],
  };

  it('解析出项目与步骤', () => {
    const r = parseProjectImport(JSON.stringify(col));
    expect(r.ok).toBe(true);
    expect(r.source).toBe('postman');
    expect(r.project!.name).toBe('订单流程');
    expect(r.project!.steps.length).toBe(2);
    expect(r.project!.steps[0].method).toBe('POST');
    expect(r.project!.steps[0].headers['Content-Type']).toBe('application/json');
    expect(r.project!.steps[0].headers['X-Off']).toBeUndefined(); // disabled 头跳过
    expect(JSON.parse(r.project!.steps[0].body!).u).toBe('admin');
    expect(r.project!.steps[0].sampleResponse?.status).toBe(200);
    expect(r.project!.steps[1].url).toBe('https://a.com/orders?page=1');
  });

  it('文件夹嵌套递归展开', () => {
    const nested = {
      info: { name: 'Nested' },
      item: [{ name: '分组', item: [{ name: 'A', request: { method: 'GET', url: 'https://a.com/a' } }] }],
    };
    const r = parseProjectImport(JSON.stringify(nested));
    expect(r.ok).toBe(true);
    expect(r.project!.steps.length).toBe(1);
    expect(r.project!.steps[0].name).toBe('A');
  });

  it('urlencoded body 转成 form 字符串', () => {
    const c = { info: { name: 'X' }, item: [{ name: 'F', request: { method: 'POST', url: 'https://a.com/f', body: { mode: 'urlencoded', urlencoded: [{ key: 'a', value: '1' }] } } }] };
    const r = parseProjectImport(JSON.stringify(c));
    expect(r.project!.steps[0].body).toBe('a=1');
    expect(r.project!.steps[0].bodyType).toBe('urlencoded');
  });

  it('无法识别的文件 → 报错', () => {
    expect(parseProjectImport('{"foo":1}').ok).toBe(false);
  });
});
