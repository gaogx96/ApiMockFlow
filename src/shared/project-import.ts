// 项目导入：把导出的 .raw.json（或 Postman Collection v2.1）读回成 Project。
//
// 支持两种格式：
//   1. apimockflow-project（本工具 .raw.json）—— 导回主通道，保留步骤 id / 示例响应
//   2. Postman Collection v2.1 —— 别人发来的集合，也能直接变成项目步骤
//
// 导回的另一个职责：export 时敏感值被替换成 {{占位符}}，导回时若本地存在同 id 的项目，
// 用本地项目里的**真实值**把占位符换回去（restoreSecretsFromLocal）——
// 否则导一次再导回就把 token 丢了。

import type { Project, ProjectStep, ProjectStepResponse } from './project-types';
import { generateId } from './constants';
import { placeholderValueMap } from './sanitize';

const FORMAT = 'apimockflow-project';

export interface ImportResult {
  ok: boolean;
  project?: Project;
  /** 非致命提示（例如跳过了无 URL 的条目） */
  warnings?: string[];
  error?: string;
  source?: 'raw' | 'postman';
}

function pathOf(url: string): string {
  try { return new URL(url).pathname; } catch { return url; }
}

function normalizeHeaders(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof k === 'string' && k) out[k] = v == null ? '' : String(v);
  }
  return out;
}

function normalizeSampleResponse(raw: unknown): ProjectStepResponse | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const status = typeof r.status === 'number' ? r.status : parseInt(String(r.status ?? ''), 10);
  if (!Number.isFinite(status)) return undefined;
  return {
    status,
    statusText: typeof r.statusText === 'string' ? r.statusText : '',
    headers: normalizeHeaders(r.headers),
    body: typeof r.body === 'string' ? r.body : (r.body == null ? '' : String(r.body)),
  };
}

function normalizeStep(raw: unknown, warnings: string[]): ProjectStep | null {
  if (!raw || typeof raw !== 'object') { warnings.push('跳过无效步骤（不是对象）'); return null; }
  const r = raw as Record<string, unknown>;
  const method = typeof r.method === 'string' && r.method.trim() ? r.method.trim().toUpperCase() : 'GET';
  const url = typeof r.url === 'string' ? r.url : '';
  if (!url) { warnings.push('跳过缺少 url 的步骤'); return null; }
  const bodyTypeRaw = r.bodyType;
  const bodyType: ProjectStep['bodyType'] =
    bodyTypeRaw === 'form' || bodyTypeRaw === 'urlencoded' || bodyTypeRaw === 'multipart' ? bodyTypeRaw : 'raw';
  return {
    id: typeof r.id === 'string' && r.id ? r.id : generateId(),
    name: typeof r.name === 'string' && r.name.trim() ? r.name : `${method} ${pathOf(url) || url}`,
    method,
    url,
    headers: normalizeHeaders(r.headers),
    body: typeof r.body === 'string' ? r.body : undefined,
    bodyType,
    sampleResponse: normalizeSampleResponse(r.sampleResponse),
    // 保留未知扩展字段（例如后续 AI 补的 dependsOn / assert / extract），
    // 导入后再导出不丢东西。
    ...(typeof r.dependsOn !== 'undefined' ? { dependsOn: r.dependsOn } : {}),
    ...(typeof r.assert !== 'undefined' ? { assert: r.assert } : {}),
    ...(typeof r.extract !== 'undefined' ? { extract: r.extract } : {}),
    sourceLogId: typeof r.sourceLogId === 'string' ? r.sourceLogId : undefined,
    addedAt: typeof r.addedAt === 'number' ? r.addedAt : Date.now(),
  } as ProjectStep;
}

// ===== Postman Collection v2.1 =====

function postmanItemToSteps(item: any, out: ProjectStep[], warnings: string[]): void {
  if (!item || typeof item !== 'object') return;
  // 文件夹：递归子项
  if (Array.isArray(item.item)) {
    for (const sub of item.item) postmanItemToSteps(sub, out, warnings);
    return;
  }
  const req = item.request;
  if (!req || typeof req !== 'object') return;

  const method = String(req.method || 'GET').toUpperCase();
  let url = '';
  if (typeof req.url === 'string') url = req.url;
  else if (req.url && typeof req.url.raw === 'string') url = req.url.raw;
  if (!url) { warnings.push(`跳过缺少 URL 的条目：${item.name || '(未命名)'}`); return; }

  const headers: Record<string, string> = {};
  for (const h of Array.isArray(req.header) ? req.header : []) {
    if (h && h.key && h.disabled !== true) headers[String(h.key)] = String(h.value ?? '');
  }

  let body: string | undefined;
  let bodyType: ProjectStep['bodyType'] = 'raw';
  const pb = req.body;
  if (pb && typeof pb === 'object') {
    if (pb.mode === 'raw' && typeof pb.raw === 'string') body = pb.raw;
    else if (pb.mode === 'urlencoded' && Array.isArray(pb.urlencoded)) {
      const sp = new URLSearchParams();
      for (const p of pb.urlencoded) if (p && p.key) sp.append(String(p.key), String(p.value ?? ''));
      body = sp.toString();
      bodyType = 'urlencoded';
    }
  }

  let sampleResponse: ProjectStepResponse | undefined;
  const r0 = Array.isArray(item.response) && item.response.length ? item.response[0] : undefined;
  if (r0) {
    const status = parseInt(String(r0.status ?? ''), 10);
    if (Number.isFinite(status)) {
      const rh: Record<string, string> = {};
      for (const h of Array.isArray(r0.header) ? r0.header : []) {
        if (h && h.key) rh[String(h.key)] = String(h.value ?? '');
      }
      sampleResponse = {
        status,
        statusText: '',
        headers: rh,
        body: typeof r0.body === 'string' ? r0.body : '',
      };
    }
  }

  out.push({
    id: generateId(),
    name: typeof item.name === 'string' && item.name.trim() ? item.name : `${method} ${pathOf(url) || url}`,
    method,
    url,
    headers,
    body,
    bodyType,
    sampleResponse,
    addedAt: Date.now(),
  });
}

// ===== 入口 =====

export function parseProjectImport(text: string): ImportResult {
  let data: any;
  try { data = JSON.parse(text); } catch {
    return { ok: false, error: '不是有效的 JSON 文件' };
  }
  if (!data || typeof data !== 'object') {
    return { ok: false, error: '文件内容为空或格式不对' };
  }

  // 1. 本工具 raw.json
  if (data.format === FORMAT) {
    const warnings: string[] = [];
    const rawSteps = Array.isArray(data.steps) ? data.steps : null;
    if (!rawSteps) return { ok: false, error: '缺少 steps 数组' };
    const now = Date.now();
    const steps = rawSteps
      .map((s: unknown) => normalizeStep(s, warnings))
      .filter((s: ProjectStep | null): s is ProjectStep => !!s);
    if (steps.length === 0 && rawSteps.length > 0) {
      return { ok: false, error: '文件中的步骤全部无效' };
    }
    const p = data.project && typeof data.project === 'object' ? data.project : {};
    const project: Project = {
      id: typeof p.id === 'string' && p.id ? p.id : generateId(),
      name: typeof p.name === 'string' && p.name.trim() ? p.name.trim() : '导入的项目',
      steps,
      createdAt: typeof p.createdAt === 'number' ? p.createdAt : now,
      updatedAt: now,
    };
    return { ok: true, project, warnings, source: 'raw' };
  }

  // 2. Postman Collection v2.1（info.schema 或存在 item 数组）
  if (data.info && Array.isArray(data.item)) {
    const warnings: string[] = [];
    const steps: ProjectStep[] = [];
    try {
      for (const it of data.item) postmanItemToSteps(it, steps, warnings);
    } catch {
      return { ok: false, error: '解析 Postman 集合失败' };
    }
    if (steps.length === 0) return { ok: false, error: '集合里没有可导入的请求' };
    const now = Date.now();
    const name = typeof data.info.name === 'string' && data.info.name.trim() ? data.info.name.trim() : '导入的项目';
    const project: Project = {
      id: generateId(),
      name,
      steps,
      createdAt: now,
      updatedAt: now,
    };
    return { ok: true, project, warnings, source: 'postman' };
  }

  return { ok: false, error: '无法识别的项目文件（期望 .raw.json 或 Postman 集合）' };
}

function replaceAll(text: string | undefined, map: Record<string, string>): string | undefined {
  if (!text) return text;
  let out = text;
  for (const [ph, val] of Object.entries(map)) {
    if (ph && out.includes(ph)) out = out.split(ph).join(val);
  }
  return out;
}

/**
 * 导回时用本地项目里的真实值恢复占位符：
 * 优先按步骤 id 匹配（raw.json 保留了 id），匹配不上时退回「整个本地项目的占位符总表」——
 * Postman 导出的集合不带步骤 id，之所以也要能还原：按项目名合并回本地项目时，
 * 本地的真实值就是来源。
 * AI 新增的步骤若内含占位符、且本地总表里有同名的，也一并还原。
 */
export function restoreSecretsFromLocal(imported: Project, local: Project): Project {
  const byId = new Map(local.steps.map((s) => [s.id, s]));
  // 全项目占位符总表：同一占位符只取首次出现的值
  const globalMap: Record<string, string> = {};
  for (const s of local.steps) {
    const m = placeholderValueMap(s);
    for (const [k, v] of Object.entries(m)) if (!(k in globalMap)) globalMap[k] = v;
  }
  const fixed = imported.steps.map((st) => {
    const old = byId.get(st.id);
    // 同 id 步骤用它的局部映射（更精确，避免不同步骤同名占位符指向不同值）；
    // 没有同 id（如 Postman 导回）则用全局总表。
    const map = old ? placeholderValueMap(old) : globalMap;
    if (Object.keys(map).length === 0) return st;
    const headers = Object.fromEntries(
      Object.entries(st.headers || {}).map(([k, v]) => [k, replaceAll(v, map) ?? v]),
    );
    const url = replaceAll(st.url, map) ?? st.url;
    const body = replaceAll(st.body, map);
    let sampleResponse = st.sampleResponse;
    if (sampleResponse) {
      sampleResponse = {
        ...sampleResponse,
        headers: Object.fromEntries(
          Object.entries(sampleResponse.headers || {}).map(([k, v]) => [k, replaceAll(v, map) ?? v]),
        ),
        body: replaceAll(sampleResponse.body, map) ?? '',
      };
    }
    return { ...st, headers, url, body, sampleResponse };
  });
  return { ...imported, steps: fixed };
}
