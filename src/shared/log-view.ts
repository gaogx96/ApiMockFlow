// 日志条目的派生判定：范围归类、状态码分段、资源类型标签。
//
// 这些逻辑此前在三个地方各写一份：
//   - src/popup/pages/NetworkLog.tsx（弹窗日志页）
//   - src/popup/App.tsx（角标计数）
//   - src/devtools/DevToolsPanel.tsx（DevTools 面板）
// 三处口径必须完全一致，否则会出现「角标显示 5 条，列表只有 3 条」这类对不上的问题。
// 集中到这里后，改规则只改一处。

import type { InterceptedRequest } from './types';

// ===== 资源类型 =====
// **抓取类型**（观察模式记录哪些）与**筛选类型**（日志页只看哪些）共用这一份定义。
// 与 background 的 observeResourceTypes 同源，改这里等于同时改抓取与筛选的可选项。
export const RESOURCE_TYPES = [
  { id: 'fetch', label: 'Fetch' },
  { id: 'xmlhttprequest', label: 'XHR' },
  { id: 'document', label: 'Document' },
  { id: 'script', label: 'Script' },
  { id: 'stylesheet', label: 'Stylesheet' },
  { id: 'image', label: 'Image' },
  { id: 'font', label: 'Font' },
  { id: 'media', label: 'Media' },
  { id: 'other', label: 'Other' },
] as const;

const RESOURCE_LABEL: Record<string, string> = Object.fromEntries(
  RESOURCE_TYPES.map((t) => [t.id, t.label])
);

/** 资源类型的展示短名（xmlhttprequest → XHR）。未知类型原样返回。 */
export function shortTypeLabel(id: string): string {
  return id === 'xmlhttprequest' ? 'XHR' : RESOURCE_LABEL[id] || id;
}

/** 日志条目的资源类型 id；缺失时归入 other（历史日志可能没有该字段）。 */
export function resourceTypeOf(log: InterceptedRequest): string {
  return log.resourceType || 'other';
}

// ===== 状态码 =====
export type StatusBucket = '2xx' | '3xx' | '4xx' | '5xx' | 'none';

/**
 * 取「页面实际看到的」状态码：改写后的优先于原始响应。
 * 无响应（被 cancel、opaque 跨域）返回 undefined。
 */
export function statusOf(log: InterceptedRequest): number | undefined {
  return log.modifiedResponse?.status ?? log.originalResponse?.status;
}

/**
 * 状态码分段。1xx 不会成为 fetch/XHR 的最终响应，兜底归入 5xx（异常侧）——
 * 若归入 2xx 会让人误以为请求成功。
 */
export function statusBucket(status?: number): StatusBucket {
  if (!status) return 'none';
  if (status >= 500) return '5xx';
  if (status >= 400) return '4xx';
  if (status >= 300) return '3xx';
  if (status >= 200) return '2xx';
  return '5xx';
}

/** 便于日志条目直接取分段。 */
export function bucketOf(log: InterceptedRequest): StatusBucket {
  return statusBucket(statusOf(log));
}

export const STATUS_BUCKET_LABEL: Record<StatusBucket, string> = {
  '2xx': '2xx',
  '3xx': '3xx',
  '4xx': '4xx',
  '5xx': '5xx',
  none: '无状态',
};

// ===== 观察 / 规则 归类的唯一口径 =====
/**
 * 是否为「观察日志」（未命中任何规则、纯记录）。
 *
 * 三处曾各写一份，其中 App.tsx 的角标计数与列表口径必须严格一致，
 * 否则会出现「列表空、角标还在涨」。历史日志可能没有 kind 字段，
 * 此时按「无 ruleIds」判定为观察。
 */
export function isObservedLog(log: InterceptedRequest): boolean {
  return log.kind === 'observed' || (!log.kind && (!log.ruleIds || log.ruleIds.length === 0));
}

// ===== 来源标签页筛选 =====
/**
 * 日志是否属于某个标签页。
 *
 * `tabId === undefined` 的两种情况都返回 false：
 *   - 历史日志（tabId 字段上线前写入的），本就无法判定归属
 *   - webRequest 事件里 tabId 为 -1（非标签页发起，如扩展自身）
 * 调用方需要单独统计这类条目并在空状态里说明，否则用户会以为「筛选坏了」。
 */
export function belongsToTab(log: InterceptedRequest, tabId: number | undefined): boolean {
  if (tabId === undefined) return true; // 未指定标签页 = 不过滤
  return log.tabId === tabId;
}
