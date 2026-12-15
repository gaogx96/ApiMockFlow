// 接口项目（Project）：把若干条日志里的请求快照按顺序组织起来，用于导出成
// 自动化脚本/Postman 集合的素材。
//
// 关键约束：步骤里存的是**完整请求快照**，不是日志 id 引用。
// 日志有 500 条上限、会从最旧开始淘汰——存引用的话被引用那条被淘汰后项目就残了。

import type { InterceptedRequest } from './types';
import { generateId } from './constants';

export const PROJECTS_STORAGE_KEY = 'apiProjects';

export interface ProjectStepResponse {
  status: number;
  statusText?: string;
  headers: Record<string, string>;
  body: string;
}

export interface ProjectStep {
  id: string;
  /** 展示名，默认「METHOD path」 */
  name: string;
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: string;
  bodyType?: 'raw' | 'form' | 'urlencoded' | 'multipart';
  /** 真实响应样例（用于 AI 写断言、Postman 示例） */
  sampleResponse?: ProjectStepResponse;
  /** 来源日志 id（去重 / 溯源用，不是外键） */
  sourceLogId?: string;
  addedAt: number;
}

export interface Project {
  id: string;
  name: string;
  steps: ProjectStep[];
  createdAt: number;
  updatedAt: number;
}

function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

/**
 * 从一条日志生成步骤快照。
 *
 * 取 originalRequest / originalResponse 而不是 modified*：
 * 项目用于生成「打真实接口」的自动化脚本，要的是浏览器实际发出的原始请求
 * 和服务端真实返回；规则改写后的版本属于 mock 场景，不是被测对象。
 */
export function stepFromLog(log: InterceptedRequest): ProjectStep {
  const method = log.method || 'GET';
  const path = pathOf(log.url);
  return {
    id: generateId(),
    name: `${method} ${path || log.url}`,
    method,
    url: log.url,
    headers: { ...(log.originalRequest?.headers || {}) },
    body: log.originalRequest?.body,
    bodyType: log.originalRequest?.bodyType === 'multipart' ? 'multipart' : 'raw',
    sampleResponse: log.originalResponse
      ? {
          status: log.originalResponse.status,
          statusText: log.originalResponse.statusText,
          headers: { ...(log.originalResponse.headers || {}) },
          body: log.originalResponse.body || '',
        }
      : undefined,
    sourceLogId: log.id,
    addedAt: Date.now(),
  };
}

/** 步骤指纹：method + url + body，用于「重复添加同一接口」的去重判断。 */
export function stepFingerprint(step: Pick<ProjectStep, 'method' | 'url' | 'body'>): string {
  return `${step.method} ${step.url}\n${step.body || ''}`;
}

export function createProject(name: string): Project {
  const now = Date.now();
  return {
    id: generateId(),
    name: name.trim() || '未命名项目',
    steps: [],
    createdAt: now,
    updatedAt: now,
  };
}
