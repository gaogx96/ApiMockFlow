// ==================== 匹配相关 ====================

export type MatchType = 'exact' | 'contains' | 'regex' | 'domain';

export interface RuleMatch {
  url: string;
  matchType: MatchType;
  method: string;
  resourceType: string;
}

// ==================== 动作相关 ====================

export type ActionType =
  | 'modifyRequestUrl'
  | 'modifyRequestHeader'
  | 'modifyRequestBody'
  | 'modifyResponseHeader'
  | 'modifyResponseBody'
  | 'modifyStatusCode'
  | 'redirect'
  | 'cancel'
  | 'delay'
  | 'injectScript';

export type OperateType = 'set' | 'append' | 'remove' | 'replace';

export interface Action {
  type: ActionType;
  operate: OperateType;
  key: string;
  value: string;
}

// ==================== 规则 ====================

export interface Rule {
  id: string;
  name: string;
  groupId: string;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
  match: RuleMatch;
  actions: Action[];
}

// ==================== 分组 ====================

export interface RuleGroup {
  id: string;
  name: string;
  enabled: boolean;
  color: string;
}

// ==================== 全局状态 ====================

export interface AppState {
  globalEnabled: boolean;
  rules: Rule[];
  groups: RuleGroup[];
  observeEnabled?: boolean;
  observeResourceTypes?: string[];
}

// ==================== 拦截日志 ====================

export interface InterceptedRequest {
  id: string;
  timestamp: number;
  url: string;
  method: string;
  ruleIds: string[];
  ruleNames: string[];
  originalRequest: { headers: Record<string, string>; body?: string; bodyType?: 'multipart' };
  modifiedRequest: { url: string; headers: Record<string, string>; body?: string; bodyType?: 'multipart' };
  originalResponse?: { status: number; statusText: string; headers: Record<string, string>; body: string };
  modifiedResponse?: { status: number; statusText: string; headers: Record<string, string>; body: string };
  cancelled: boolean;
  delayed: boolean;
  delayMs: number;
  /** 诊断提示（如：请求体被改写但带签名头，服务端校验可能失败） */
  warnings?: string[];
  kind?: 'rule-applied' | 'rule-cancelled' | 'rule-error' | 'observed' | 'replay';
  resourceType?: string;
  /** 来源标签页 id。由 background 从 sender / webRequest details 侧补写，页面无法伪造。 */
  tabId?: number;
  /** 来源标签页标题（写入时快照，标签页关闭后仍可读）。 */
  tabTitle?: string;
}

export interface CreateRuleContext {
  log: InterceptedRequest;
  mode: 'request' | 'response';
}

// ==================== 消息通信 ====================

export type MessageType =
  | 'GET_RULES'
  | 'SAVE_RULES'
  | 'UPSERT_RULE'
  | 'SAVE_GROUPS'
  | 'TOGGLE_RULE'
  | 'TOGGLE_GROUP'
  | 'TOGGLE_GLOBAL'
  | 'GET_STATE'
  | 'EXPORT_RULES'
  | 'IMPORT_RULES'
  | 'DELETE_RULE'
  | 'API_TEST_REQUEST'
  | 'API_TEST_HISTORY_GET'
  | 'API_TEST_HISTORY_SAVE'
  | 'API_TEST_HISTORY_CLEAR'
  | 'API_SAVED_GET'
  | 'API_SAVED_SAVE'
  | 'API_SAVED_DELETE'
  | 'LOG_SAVE'
  | 'LOG_GET'
  | 'LOG_GET_SINCE'
  | 'LOG_COUNT'
  | 'LOG_CLEAR'
  | 'LOG_CLEAR_SCOPE';

export interface ExtensionMessage {
  type: MessageType;
  payload?: unknown;
}

// ==================== 标签映射 ====================

export const ACTION_TYPE_LABELS: Record<ActionType, string> = {
  modifyRequestUrl: '修改请求 URL',
  modifyRequestHeader: '修改请求头',
  modifyRequestBody: '修改请求体',
  modifyResponseHeader: '修改响应头',
  modifyResponseBody: '修改响应体',
  modifyStatusCode: '修改状态码',
  redirect: '重定向请求',
  cancel: '拦截请求',
  delay: '延迟响应',
  injectScript: '注入脚本',
};

export const OPERATE_TYPE_LABELS: Record<OperateType, string> = {
  set: '设置',
  append: '追加',
  remove: '删除',
  replace: '替换',
};

export const MATCH_TYPE_LABELS: Record<MatchType, string> = {
  exact: '精确匹配',
  contains: '包含匹配',
  regex: '正则匹配',
  domain: '域名匹配',
};
