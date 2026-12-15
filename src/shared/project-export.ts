// 项目导出：三种产物
//   1. <name>.postman.json  — Postman Collection v2.1，ApiFox 也能直接导入
//   2. <name>.md            — 给人和 AI（Claude Code 等）看的说明书
//   3. <name>.raw.json      — 导回用（含自有的 sourceLogId / 脱敏标记等元数据）
//
// 全部内容经过 sanitizeStep 脱敏，**不含真实凭据**。占位符形如 {{authorization}}。

import type { Project, ProjectStep } from './project-types';
import { sanitizeStep, type Redaction } from './sanitize';

export interface ExportResult {
  /** Postman Collection v2.1 */
  postman: Record<string, unknown>;
  /** Markdown 说明 */
  markdown: string;
  /** 导回用 .raw.json */
  raw: Record<string, unknown>;
  /** 汇总的脱敏记录，导出前给用户过目 */
  redactions: Redaction[];
}

const POSTMAN_SCHEMA =
  'https://schema.getpostman.com/json/collection/v2.1.0/collection.json';

// 把「有多个同名 header」的情况合并成一行（Collection header 是数组，本来就支持重复；
// 这里保留原始顺序，仅过滤空名）。
function toPostmanHeaders(h: Record<string, string>): Array<{ key: string; value: string }> {
  return Object.entries(h || {})
    .filter(([k]) => !!k)
    .map(([key, value]) => ({ key, value: String(value) }));
}

function toPostmanUrl(url: string): { raw: string; query: Array<{ key: string; value: string }> } {
  const raw = url;
  let query: Array<{ key: string; value: string }> = [];
  try {
    const u = new URL(url);
    query = [...u.searchParams.entries()].map(([key, value]) => ({ key, value }));
  } catch { /* 非合法 URL：只给 raw */ }
  return { raw, query };
}

function stepToPostmanItem(step: ProjectStep) {
  const hasBody = !!step.body && step.method !== 'GET' && step.method !== 'HEAD';
  const bodyMode = step.bodyType === 'urlencoded' ? 'urlencoded' : 'raw';
  const request: Record<string, unknown> = {
    method: step.method,
    header: toPostmanHeaders(step.headers),
    url: toPostmanUrl(step.url),
  };
  if (hasBody) {
    if (bodyMode === 'urlencoded') {
      request.body = {
        mode: 'urlencoded',
        urlencoded: [...new URLSearchParams(step.body!).entries()].map(([key, value]) => ({ key, value })),
      };
    } else {
      request.body = { mode: 'raw', raw: step.body };
    }
  }
  const item: Record<string, unknown> = {
    name: step.name,
    request,
    event: [],
  };
  // 示例响应：Postman 会把 response 数组里的条目显示为「Example」
  if (step.sampleResponse) {
    (item as any).response = [{
      name: `示例 ${step.sampleResponse.status}`,
      originalRequest: request,
      status: String(step.sampleResponse.status),
      header: toPostmanHeaders(step.sampleResponse.headers),
      body: step.sampleResponse.body,
    }];
  }
  return item;
}

export function buildPostmanCollection(project: Project, sanitizedSteps: ProjectStep[]): Record<string, unknown> {
  return {
    info: {
      name: project.name,
      description: `由 ApiMockFlow 导出。共 ${sanitizedSteps.length} 个请求；敏感值已替换为 {{占位符}}，导入后需在 Collection Variables 里填入真实值。`,
      schema: POSTMAN_SCHEMA,
    },
    item: sanitizedSteps.map(stepToPostmanItem),
    // 收集所有占位符作为空变量声明，导入后 Postman 里能看到待填列表
    variable: collectPlaceholders(sanitizedSteps).map((name) => ({
      key: name,
      value: '',
      type: 'string',
    })),
  };
}

/** 从脱敏后的步骤里收集占位符名（去掉 {{ }}）。 */
function collectPlaceholders(steps: ProjectStep[]): string[] {
  const set = new Set<string>();
  const scan = (s: string | undefined) => {
    if (!s) return;
    for (const m of s.matchAll(/\{\{([^{}]+)\}\}/g)) set.add(m[1]);
  };
  for (const st of steps) {
    scan(st.url);
    scan(st.body);
    for (const v of Object.values(st.headers || {})) scan(v);
    if (st.sampleResponse) {
      scan(st.sampleResponse.body);
      for (const v of Object.values(st.sampleResponse.headers || {})) scan(v);
    }
  }
  return [...set].sort();
}

export function buildMarkdown(project: Project, sanitizedSteps: ProjectStep[]): string {
  const lines: string[] = [];
  lines.push(`# ${project.name}`);
  lines.push('');
  lines.push(`由 ApiMockFlow 导出，共 ${sanitizedSteps.length} 个请求。敏感值已替换为 \`{{占位符}}\`，使用时需注入真实值。`);
  lines.push('');
  lines.push('> 给 AI / 自动化脚本作者的说明：');
  lines.push('> - 每个步骤包含完整请求与真实响应样例；`sampleResponse` 可用于编写断言。');
  lines.push('> - 占位符 `{{authorization}}`、`{{cookie}}` 等在运行时由调用方提供。');
  lines.push('> - 步骤按序号顺序执行（前一步的响应字段可能要喂给后一步，见「变量」占位符）。');
  lines.push('');

  const placeholders = collectPlaceholders(sanitizedSteps);
  if (placeholders.length) {
    lines.push('## 待注入的变量');
    lines.push('');
    for (const p of placeholders) lines.push(`- \`{{${p}}}\``);
    lines.push('');
  }

  sanitizedSteps.forEach((st, i) => {
    lines.push(`## 步骤 ${i + 1}：${st.name}`);
    lines.push('');
    lines.push('```http');
    lines.push(`${st.method} ${st.url}`);
    for (const [k, v] of Object.entries(st.headers || {})) {
      if (k) lines.push(`${k}: ${v}`);
    }
    lines.push('```');
    if (st.body) {
      lines.push('');
      lines.push('请求体：');
      lines.push('');
      lines.push('```json');
      lines.push(prettyMaybeJson(st.body));
      lines.push('```');
    }
    if (st.sampleResponse) {
      lines.push('');
      lines.push(`示例响应 \`${st.sampleResponse.status}${st.sampleResponse.statusText ? ' ' + st.sampleResponse.statusText : ''}\`：`);
      lines.push('');
      lines.push('```json');
      lines.push(prettyMaybeJson(st.sampleResponse.body));
      lines.push('```');
    }
    lines.push('');
  });
  return lines.join('\n');
}

function prettyMaybeJson(text: string): string {
  const t = (text || '').trim();
  if (!t) return '';
  if (!t.startsWith('{') && !t.startsWith('[')) return text;
  try { return JSON.stringify(JSON.parse(t), null, 2); } catch { return text; }
}

export interface RawExportMeta {
  exportedAt: number;
  formatVersion: 1;
}

export function buildRawExport(project: Project, sanitizedSteps: ProjectStep[], meta: RawExportMeta): Record<string, unknown> {
  return {
    format: 'apimockflow-project',
    formatVersion: meta.formatVersion,
    exportedAt: meta.exportedAt,
    project: {
      id: project.id,
      name: project.name,
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
    },
    // 注意：这里存的是**脱敏后**的步骤，原始真实值留在本地 IndexedDB 里。
    // 导出文件刻意不留真实值——raw 文件同样是可能被分享的产物。
    steps: sanitizedSteps,
  };
}

export function exportProject(project: Project, selectedIds?: Set<string>): ExportResult {
  const redactions: Redaction[] = [];
  const sanitizedSteps: ProjectStep[] = [];
  for (const st of project.steps) {
    // selectedIds 省略 = 全部脱敏；传集合 = 只替换勾选的（未勾选保留原文）
    const r = sanitizeStep(st, selectedIds);
    sanitizedSteps.push(r.value);
    redactions.push(...r.redactions);
  }
  return {
    postman: buildPostmanCollection(project, sanitizedSteps),
    markdown: buildMarkdown(project, sanitizedSteps),
    raw: buildRawExport(project, sanitizedSteps, { exportedAt: Date.now(), formatVersion: 1 }),
    redactions,
  };
}
