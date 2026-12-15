// shared/project-export：三种导出产物（Postman v2.1 / Markdown / raw.json）。
import { describe, it, expect } from 'vitest';
import { exportProject, buildPostmanCollection, buildMarkdown } from '../shared/project-export';
import type { Project, ProjectStep } from '../shared/project-types';

const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig';

function makeProject(): Project {
  const steps: ProjectStep[] = [
    {
      id: 's1', name: 'POST /login', method: 'POST',
      url: 'https://api.example.com/login?token=abc',
      headers: { Authorization: `Bearer ${JWT}`, 'Content-Type': 'application/json', 'Content-Length': '99' },
      body: JSON.stringify({ user: 'admin', password: 'secret' }),
      sampleResponse: {
        status: 200,
        headers: { 'Set-Cookie': 'sid=xyz', 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 0, data: { access_token: 'tok' } }),
      },
      addedAt: 1,
    },
    {
      id: 's2', name: 'GET /orders', method: 'GET',
      url: 'https://api.example.com/orders?page=1',
      headers: {},
      sampleResponse: { status: 200, headers: {}, body: '[]' },
      addedAt: 2,
    },
  ];
  return { id: 'p1', name: '订单流程', steps, createdAt: 1, updatedAt: 2 };
}

describe('exportProject', () => {
  const p = makeProject();
  const r = exportProject(p);

  it('导出结果不含真实密钥', () => {
    const all = JSON.stringify({ postman: r.postman, markdown: r.markdown, raw: r.raw });
    expect(all).not.toContain(JWT);
    expect(all).not.toContain('"secret"'); // password 的真实值
    expect(all).not.toContain('sid=xyz');
    expect(all).not.toContain('token=abc');
  });

  it('脱敏清单汇总了所有被替换的位置', () => {
    const keys = r.redactions.map((x) => x.key);
    expect(keys).toContain('Authorization');
    expect(keys).toContain('token');       // both URL query and response body field
    expect(keys).toContain('password');
    expect(keys).toContain('Set-Cookie');
    expect(keys).toContain('access_token');
  });
});

describe('buildPostmanCollection', () => {
  const p = makeProject();
  const r = exportProject(p);
  const col = r.postman as any;

  it('是 Postman Collection v2.1', () => {
    expect(col.info.schema).toBe('https://schema.getpostman.com/json/collection/v2.1.0/collection.json');
    expect(col.info.name).toBe('订单流程');
  });

  it('步骤按顺序成为 item，请求方法/URL/头齐全', () => {
    expect(col.item.length).toBe(2);
    expect(col.item[0].request.method).toBe('POST');
    expect(col.item[0].request.url.raw).toContain('{{token}}');
    expect(col.item[1].request.method).toBe('GET');
    expect(col.item[1].request.body).toBeUndefined(); // GET 不带 body
  });

  it('托管头（Content-Length）被剔除', () => {
    const keys = col.item[0].request.header.map((h: any) => h.key);
    expect(keys).not.toContain('Content-Length');
  });

  it('示例响应对应 response 数组', () => {
    expect(col.item[0].response.length).toBe(1);
    expect(col.item[0].response[0].status).toBe('200');
  });

  it('变量列表声明了所有占位符（空值待填）', () => {
    const keys = col.variable.map((v: any) => v.key).sort();
    // 测试项目里没有 Cookie 头，但有 Set-Cookie 响应头 → set_cookie
    expect(keys).toEqual(expect.arrayContaining(['authorization', 'set_cookie', 'password', 'token']));
    for (const v of col.variable) expect(v.value).toBe('');
  });
});

describe('buildMarkdown', () => {
  const p = makeProject();
  const md = exportProject(p).markdown;

  it('包含项目名、步骤标题、占位符说明', () => {
    expect(md).toContain('# 订单流程');
    expect(md).toContain('## 步骤 1：POST /login');
    expect(md).toContain('## 步骤 2：GET /orders');
    expect(md).toContain('{{authorization}}');
  });

  it('含请求与示例响应代码块', () => {
    expect(md).toContain('```http');
    expect(md).toContain('示例响应 `200`');
  });
});
