// shared/log-view：三处 UI（弹窗日志页、App 角标、DevTools 面板）共用的判定逻辑。
// 这里守的是「口径一致性」——任何一处改判定而另一处没跟上，都是这三处对不上的根源。
import { describe, it, expect } from 'vitest';
import {
  RESOURCE_TYPES, shortTypeLabel, resourceTypeOf,
  statusOf, statusBucket, bucketOf, STATUS_BUCKET_LABEL,
  isObservedLog, belongsToTab,
} from '../shared/log-view';
import type { InterceptedRequest } from '../shared/types';

const log = (over: Partial<InterceptedRequest> = {}): InterceptedRequest => ({
  id: 'x', timestamp: 1, url: 'https://a.com/x', method: 'GET',
  ruleIds: [], ruleNames: [],
  originalRequest: { headers: {} },
  modifiedRequest: { url: 'https://a.com/x', headers: {} },
  cancelled: false, delayed: false, delayMs: 0,
  ...over,
});

describe('RESOURCE_TYPES', () => {
  it('9 项，id 唯一，且与 manifest/background 的观察类型一致', () => {
    expect(RESOURCE_TYPES.length).toBe(9);
    const ids = RESOURCE_TYPES.map(t => t.id);
    expect(new Set(ids).size).toBe(9);
    // 这两个是默认抓取类型，不能在枚举里缺席
    expect(ids).toContain('fetch');
    expect(ids).toContain('xmlhttprequest');
  });

  it('shortTypeLabel：xmlhttprequest 显示为 XHR，其余用 label', () => {
    expect(shortTypeLabel('xmlhttprequest')).toBe('XHR');
    expect(shortTypeLabel('fetch')).toBe('Fetch');
    expect(shortTypeLabel('image')).toBe('Image');
  });

  it('shortTypeLabel：未知 id 原样返回（不崩、不显示 undefined）', () => {
    expect(shortTypeLabel('websocket')).toBe('websocket');
  });

  it('resourceTypeOf：缺字段归入 other（历史日志）', () => {
    expect(resourceTypeOf(log({ resourceType: 'fetch' }))).toBe('fetch');
    expect(resourceTypeOf(log())).toBe('other');
  });
});

describe('statusOf / statusBucket', () => {
  it('优先取改写后的状态码', () => {
    const l = log({
      originalResponse: { status: 500, statusText: '', headers: {}, body: '' },
      modifiedResponse: { status: 200, statusText: '', headers: {}, body: '' },
    });
    expect(statusOf(l)).toBe(200);
  });

  it('只有原始响应时取其状态码', () => {
    expect(statusOf(log({ originalResponse: { status: 404, statusText: '', headers: {}, body: '' } }))).toBe(404);
  });

  it('无响应时返回 undefined，分段为 none', () => {
    expect(statusOf(log())).toBeUndefined();
    expect(statusBucket(undefined)).toBe('none');
    expect(bucketOf(log())).toBe('none');
  });

  it('分段边界', () => {
    expect(statusBucket(200)).toBe('2xx');
    expect(statusBucket(299)).toBe('2xx');
    expect(statusBucket(300)).toBe('3xx');
    expect(statusBucket(304)).toBe('3xx');
    expect(statusBucket(400)).toBe('4xx');
    expect(statusBucket(499)).toBe('4xx');
    expect(statusBucket(500)).toBe('5xx');
    expect(statusBucket(599)).toBe('5xx');
  });

  it('1xx 归入 5xx（异常侧）：归入 2xx 会让人误以为成功', () => {
    expect(statusBucket(101)).toBe('5xx');
    expect(statusBucket(199)).toBe('5xx');
  });

  it('每个分段都有中文标签', () => {
    for (const b of ['2xx', '3xx', '4xx', '5xx', 'none'] as const) {
      expect(STATUS_BUCKET_LABEL[b]).toBeTruthy();
    }
  });
});

describe('isObservedLog（口径一致的唯一来源）', () => {
  it('kind=observed → 观察', () => {
    expect(isObservedLog(log({ kind: 'observed' }))).toBe(true);
  });

  it('有 ruleIds → 规则日志', () => {
    expect(isObservedLog(log({ ruleIds: ['r1'] }))).toBe(false);
  });

  it('历史日志无 kind 且无 ruleIds → 观察日志', () => {
    expect(isObservedLog(log())).toBe(true);
    expect(isObservedLog(log({ kind: undefined, ruleIds: [] }))).toBe(true);
  });

  it('kind 为 rule-applied 时即便 ruleIds 为空也不算观察（显式 kind 优先）', () => {
    expect(isObservedLog(log({ kind: 'rule-applied' }))).toBe(false);
  });

  it('ruleIds 为 undefined 时不抛错', () => {
    expect(() => isObservedLog(log({ ruleIds: undefined as any }))).not.toThrow();
  });
});

describe('belongsToTab', () => {
  it('未指定 tabId 时不过滤', () => {
    expect(belongsToTab(log(), undefined)).toBe(true);
    expect(belongsToTab(log({ tabId: 7 }), undefined)).toBe(true);
  });

  it('id 相等才算属于', () => {
    expect(belongsToTab(log({ tabId: 7 }), 7)).toBe(true);
    expect(belongsToTab(log({ tabId: 8 }), 7)).toBe(false);
  });

  it('无 tabId 的历史日志不属于任何具体标签页', () => {
    expect(belongsToTab(log(), 7)).toBe(false);
  });
});
