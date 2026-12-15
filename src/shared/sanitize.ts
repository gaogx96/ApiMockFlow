// 导出脱敏：把令牌/密钥类值替换成 {{键名}} 占位符。
//
// 两阶段流程（供「导出前预选」使用）：
//   1. scanStep(step)   —— 只识别、不改动，产出候选脱敏字段（含定位 / 预览 / 占位符）
//   2. sanitizeStep(step, selectedIds) —— 只替换用户勾选的那些；未勾选的保持原文
//   selectedIds 省略 = 全部替换（兼容旧调用）。
//
// 三层判定，命中任一即成为候选：
//   1. 头部精确名单（authorization / cookie …）
//   2. 键名模式（token|secret|password|sign|session|auth|api-key …，大小写不敏感）
//   3. 值的形态兜底（JWT、32+ 长十六进制、长 base64）—— 键名绕开了也拦得住
//
// 方案前缀保留：`Authorization: Bearer eyJ...` → `Authorization: Bearer {{authorization}}`。
// 不保留前缀，导回后拼出来的就是裸 token，后端直接 401（且这种故障很难排查）。

import { MANAGED_HEADERS } from './http-headers';
import type { Project, ProjectStep } from './project-types';

// ===== 规则 =====

/** 头部精确匹配（小写） */
export const SENSITIVE_HEADER_NAMES = new Set([
  'authorization', 'proxy-authorization', 'cookie', 'set-cookie',
  'api-key', 'x-api-key', 'x-auth-token', 'x-access-token', 'x-csrf-token',
]);

/** 键名模式：query 参数名 / JSON 字段名 / 表单字段名 / 头部名都用它 */
const SENSITIVE_KEY_RE = /(^|[-_])(authorization|auth|cookie|session|sessionid|token|access_?token|refresh_?token|id_?token|passwor[dt]?|passwd|pwd|secret|sign|signature|credential|api[-_]?key|apikey|private[-_]?key|access[-_]?key)([-_]|$)/i;

/** 值的方案前缀：`Bearer ` / `Token ` / `Basic ` / `JWT ` 等，脱敏后保留 */
const SCHEME_PREFIX_RE = /^([A-Za-z][\w.-]*\s+)(.+)$/;

/** JWT：三段 base64url，以 eyJ 开头 */
const JWT_RE = /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/;
/** 长十六进制（>=32 位）——可能是 hex 编码的密钥/签名 */
const LONG_HEX_RE = /^[0-9a-fA-F]{32,}$/;
/** 长 base64/url-safe 串（>=32 位且无明显空格）—— 不误伤普通英文句子的判据：无空格 */
const LONG_B64_RE = /^[A-Za-z0-9+/_=-]{32,}$/;

export type RedactionWhere = 'header' | 'query' | 'body' | 'response-header' | 'response-body';

export interface Redaction {
  where: RedactionWhere;
  key: string;
}

export interface SanitizeResult<T> {
  value: T;
  redactions: Redaction[];
}

/** 一个「候选脱敏字段」（导出前给用户预选/取消）。 */
export interface RedactionCandidate {
  /** 稳定 id：`stepId|where|pointer`，用于选择集合 */
  id: string;
  stepId: string;
  stepName: string;
  where: RedactionWhere;
  /** 定位：JSON 为 `/data/token`，头/query/表单为字段名，multipart 为 `/multipart/0/token` */
  pointer: string;
  /** 字段名（占位符取名用） */
  key: string;
  /** 展示用路径：`data.rows[0].bookId` / `Authorization` */
  path: string;
  /** 替换后的完整值（含保留的方案前缀，如 `Bearer {{authorization}}`） */
  placeholder: string;
  /** 原值掩码预览，供用户辨认 */
  preview: string;
  /** 命中原因：键名命中 / 仅值形态像密钥 */
  reason: 'key' | 'value';
}

/** 内部命中记录（扫描与替换共用同一次遍历）。 */
interface RawHit {
  where: RedactionWhere;
  pointer: string;
  path: string;
  key: string;
  value: string;
  placeholder: string;
  reason: 'key' | 'value';
}

/** 键名是否敏感（头部名、query 参数名、JSON 字段名通用）。 */
export function isSensitiveKey(key: string): boolean {
  const k = key.trim();
  const lower = k.toLowerCase();
  if (SENSITIVE_HEADER_NAMES.has(lower)) return true;
  return SENSITIVE_KEY_RE.test(k);
}

/** 值是否「看起来像密钥」（JWT / 长 hex / 长 base64），与键名无关的兜底。 */
export function looksLikeSecretValue(v: string): boolean {
  const s = (v || '').trim();
  if (!s) return false;
  // 带方案前缀的值，看前缀之后的部分
  const m = SCHEME_PREFIX_RE.exec(s);
  const core = m ? m[2].trim() : s;
  return JWT_RE.test(core) || LONG_HEX_RE.test(core) || LONG_B64_RE.test(core);
}

/** 占位符名：按键名（小写、非字母数字归一成下划线）。 */
export function placeholderFor(key: string): string {
  const name = key.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'secret';
  return `{{${name}}}`;
}

/** 判断一个键值对是否是候选敏感项，给出替换结果与原因。 */
function computeReplacement(key: string, value: string | undefined | null): { replaced: string; reason: 'key' | 'value' } | null {
  if (value == null || value === '') return null;
  const keySensitive = isSensitiveKey(key);
  if (!keySensitive && !looksLikeSecretValue(value)) return null;
  const m = SCHEME_PREFIX_RE.exec(value);
  const replaced = m && m[2].trim() ? `${m[1]}${placeholderFor(key)}` : placeholderFor(key);
  return { replaced, reason: keySensitive ? 'key' : 'value' };
}

/**
 * 脱敏单个值：保留 `Bearer ` 这类方案前缀，其余换成占位符。
 * 返回 null 表示不需要脱敏。
 */
export function redactValue(key: string, value: string): string | null {
  const c = computeReplacement(key, value);
  return c ? c.replaced : null;
}

/** 原值掩码预览：保留方案前缀；值只露头尾几位。 */
export function maskPreview(value: string): string {
  const s = value || '';
  const m = SCHEME_PREFIX_RE.exec(s);
  if (m && m[2].trim()) {
    return `${m[1]}${maskCore(m[2].trim())}`;
  }
  return maskCore(s);
}
function maskCore(core: string): string {
  if (core.length <= 4) return '••••';
  if (core.length <= 10) return `${core.slice(0, 2)}••••${core.slice(-1)}`;
  return `${core.slice(0, 4)}••••••${core.slice(-2)}`;
}

// ===== 定位工具 =====

function segsToPointer(segs: string[]): string {
  return segs.map((s) => '/' + s.replace(/~/g, '~0').replace(/\//g, '~1')).join('');
}
function segsToPath(segs: string[]): string {
  let out = '';
  for (const s of segs) {
    if (/^\d+$/.test(s)) out += `[${s}]`;
    else out += out ? `.${s}` : s;
  }
  return out || 'body';
}

export function candidateId(stepId: string, where: RedactionWhere, pointer: string): string {
  return `${stepId}|${where}|${pointer}`;
}

function isSelected(stepId: string, hit: RawHit, selected: Set<string> | undefined): boolean {
  if (selected === undefined) return true; // 未提供选择集合 = 全选（兼容旧调用）
  return selected.has(candidateId(stepId, hit.where, hit.pointer));
}

// ===== 各区域的扫描 + 替换（同一次遍历） =====

function transformHeaders(
  headers: Record<string, string>,
  where: 'header' | 'response-header',
  stepId: string,
  selected: Set<string> | undefined,
  hits: RawHit[],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers || {})) {
    if (MANAGED_HEADERS.has(k.toLowerCase())) continue; // 托管头导出本就剔除
    const s = String(v);
    const c = computeReplacement(k, s);
    if (!c) { out[k] = v; continue; }
    const hit: RawHit = { where, pointer: k, path: k, key: k, value: s, placeholder: c.replaced, reason: c.reason };
    hits.push(hit);
    out[k] = isSelected(stepId, hit, selected) ? c.replaced : v;
  }
  return out;
}

function transformUrl(
  url: string,
  stepId: string,
  selected: Set<string> | undefined,
  hits: RawHit[],
): string {
  try {
    const u = new URL(url);
    let changed = false;
    for (const [k, v] of [...u.searchParams.entries()]) {
      const c = computeReplacement(k, v);
      if (!c) continue;
      const hit: RawHit = { where: 'query', pointer: k, path: k, key: k, value: v, placeholder: c.replaced, reason: c.reason };
      hits.push(hit);
      if (isSelected(stepId, hit, selected)) {
        u.searchParams.set(k, c.replaced);
        changed = true;
      }
    }
    if (!changed) return url;
    // URLSearchParams 会把 {{token}} 编码成 %7B%7Btoken%7D%7D，而 Postman / 模板引擎
    // 只认字面量 {{token}}。把编码后的花括号还原回来（braces 在 query 值里只可能来自占位符）。
    return u.toString().replace(/%7B%7B/g, '{{').replace(/%7D%7D/g, '}}');
  } catch {
    return url; // 非合法 URL：原样返回
  }
}

function transformJson(
  node: unknown,
  segs: string[],
  keyHint: string,
  where: RedactionWhere,
  stepId: string,
  selected: Set<string> | undefined,
  hits: RawHit[],
): unknown {
  if (Array.isArray(node)) {
    return node.map((item, i) => transformJson(item, [...segs, String(i)], keyHint, where, stepId, selected, hits));
  }
  if (node && typeof node === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      out[k] = transformJson(v, [...segs, k], k, where, stepId, selected, hits);
    }
    return out;
  }
  if (typeof node === 'string') {
    const c = computeReplacement(keyHint || 'body', node);
    if (!c) return node;
    const hit: RawHit = {
      where,
      pointer: segsToPointer(segs) || '/',
      path: segsToPath(segs),
      key: keyHint || 'body',
      value: node,
      placeholder: c.replaced,
      reason: c.reason,
    };
    hits.push(hit);
    return isSelected(stepId, hit, selected) ? c.replaced : node;
  }
  return node;
}

function transformBody(
  body: string | undefined,
  where: 'body' | 'response-body',
  stepId: string,
  selected: Set<string> | undefined,
  hits: RawHit[],
): string | undefined {
  if (!body) return body;
  const trimmed = body.trim();

  // JSON
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      const cleaned = transformJson(parsed, [], '', where, stepId, selected, hits);
      return JSON.stringify(cleaned);
    } catch { /* 不是合法 JSON，继续按其它类型处理 */ }
  }

  // application/x-www-form-urlencoded
  if (!trimmed.includes('{') && trimmed.includes('=') && !trimmed.includes('\n')) {
    try {
      const params = new URLSearchParams(trimmed);
      let changed = false;
      for (const [k, v] of [...params.entries()]) {
        const c = computeReplacement(k, v);
        if (!c) continue;
        const hit: RawHit = { where, pointer: k, path: k, key: k, value: v, placeholder: c.replaced, reason: c.reason };
        hits.push(hit);
        if (isSelected(stepId, hit, selected)) {
          params.set(k, c.replaced);
          changed = true;
        }
      }
      if (changed) {
        return params.toString().replace(/%7B%7B/g, '{{').replace(/%7D%7D/g, '}}');
      }
      return body;
    } catch { /* fallthrough */ }
  }

  // multipart 文本（浏览器序列化后的形态）
  if (trimmed.includes('Content-Disposition')) {
    let idx = 0;
    return body.replace(/^(Content-Disposition:[^\n]*name="([^"]+)"[^\n]*\r?\n\r?\n)(.+)$/gm,
      (m, head: string, key: string, val: string) => {
        const i = idx++;
        const c = computeReplacement(key, val);
        if (!c) return m;
        const pointer = `/multipart/${i}/${key.replace(/~/g, '~0').replace(/\//g, '~1')}`;
        const hit: RawHit = { where, pointer, path: `multipart[${i}].${key}`, key, value: val, placeholder: c.replaced, reason: c.reason };
        hits.push(hit);
        return head + (isSelected(stepId, hit, selected) ? c.replaced : val);
      });
  }

  // 纯文本：仅整段像单个密钥时整体替换
  const c = computeReplacement('body', trimmed);
  if (c) {
    const hit: RawHit = { where, pointer: '/__text__', path: 'body', key: 'body', value: trimmed, placeholder: c.replaced, reason: c.reason };
    hits.push(hit);
    if (isSelected(stepId, hit, selected)) return c.replaced;
  }
  return body;
}

// ===== 步骤级 =====

function transformStep(
  step: ProjectStep,
  selected: Set<string> | undefined,
  hits: RawHit[],
): ProjectStep {
  const out: ProjectStep = { ...step };
  out.headers = transformHeaders(step.headers, 'header', step.id, selected, hits);
  out.url = transformUrl(step.url, step.id, selected, hits);
  out.body = transformBody(step.body, 'body', step.id, selected, hits);
  if (step.sampleResponse) {
    out.sampleResponse = {
      ...step.sampleResponse,
      headers: transformHeaders(step.sampleResponse.headers, 'response-header', step.id, selected, hits),
      body: transformBody(step.sampleResponse.body, 'response-body', step.id, selected, hits) ?? '',
    };
  }
  return out;
}

/** 只扫描不改动：列出该步骤里全部候选脱敏字段。 */
export function scanStep(step: ProjectStep): RedactionCandidate[] {
  const hits: RawHit[] = [];
  transformStep(step, new Set<string>(), hits); // 空集合 = 全部不替换，仅收集
  return hits.map((h) => ({
    id: candidateId(step.id, h.where, h.pointer),
    stepId: step.id,
    stepName: step.name,
    where: h.where,
    pointer: h.pointer,
    key: h.key,
    path: h.path,
    placeholder: h.placeholder,
    preview: maskPreview(h.value),
    reason: h.reason,
  }));
}

/** 扫描整个项目的候选脱敏字段。 */
export function scanProject(project: Project): RedactionCandidate[] {
  const out: RedactionCandidate[] = [];
  for (const st of project.steps) out.push(...scanStep(st));
  return out;
}

/**
 * 占位符 → 原值（去掉方案前缀的核心部分）映射。
 * 供导回时还原本地真实凭据：导出 `Bearer {{authorization}}` 对应原始 `Bearer eyJ...`，
 * 这里给出 `{{authorization}} → eyJ...`，把占位符换回去后拼回 `Bearer eyJ...` 正好。
 * 同一占位符在一个步骤里出现多次时取首次出现的值。
 */
export function placeholderValueMap(step: ProjectStep): Record<string, string> {
  const hits: RawHit[] = [];
  transformStep(step, new Set<string>(), hits);
  const map: Record<string, string> = {};
  for (const h of hits) {
    const m = /\{\{([^{}]+)\}\}/.exec(h.placeholder);
    if (!m) continue;
    const token = `{{${m[1]}}}`;
    if (!(token in map)) {
      const pm = SCHEME_PREFIX_RE.exec(h.value);
      map[token] = pm && pm[2].trim() ? pm[2].trim() : h.value;
    }
  }
  return map;
}

/**
 * 按选择脱敏步骤。
 * @param selected 选中的候选 id 集合；**省略 = 全部脱敏**（兼容旧调用）。
 *                 传空集合 = 完全不脱敏（原文导出）。
 */
export function sanitizeStep(step: ProjectStep, selected?: Set<string>): SanitizeResult<ProjectStep> {
  const hits: RawHit[] = [];
  const out = transformStep(step, selected === undefined ? undefined : selected, hits);
  // redactions 只报告「实际被替换」的那些（供导出对话框显示）
  const redactions: Redaction[] = hits
    .filter((h) => isSelected(step.id, h, selected))
    .map((h) => ({ where: h.where, key: h.key }));
  return { value: out, redactions };
}

// ===== 整对象接口（保持原有语义：全部脱敏） =====

export function sanitizeHeaders(headers: Record<string, string>): SanitizeResult<Record<string, string>> {
  const hits: RawHit[] = [];
  const value = transformHeaders(headers, 'header', '', undefined, hits);
  return { value, redactions: hits.map((h) => ({ where: h.where, key: h.key })) };
}

export function sanitizeUrl(url: string): SanitizeResult<string> {
  const hits: RawHit[] = [];
  const value = transformUrl(url, '', undefined, hits);
  return { value, redactions: hits.map((h) => ({ where: h.where, key: h.key })) };
}

export function sanitizeBody(body: string | undefined, where: 'body' | 'response-body' = 'body'): SanitizeResult<string | undefined> {
  const hits: RawHit[] = [];
  const value = transformBody(body, where, '', undefined, hits);
  return { value, redactions: hits.map((h) => ({ where: h.where, key: h.key })) };
}
