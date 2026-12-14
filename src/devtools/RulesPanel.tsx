import { useState, useEffect, useCallback } from 'react';
import Icon from '@popup/components/Icon';
import { Rule, RuleGroup } from '@shared/types';

/**
 * 简易规则列表（DevTools 面板内）。
 *
 * 「简易」的边界：
 *   - 列出全部规则，可按名称/URL 过滤，可开/关（与弹窗共用同一份存储，改完即时同步）
 *   - 可删除
 *   - **不做**规则编辑器：复杂编辑（多动作、正则、injectScript）去弹窗做，
 *     面板里新建规则走「从请求创建」那条路（MockDialog 已经覆盖 90% 场景）。
 *
 * 数据全部经 background 的 GET_STATE / TOGGLE_RULE / DELETE_RULE，
 * 与弹窗是同一套消息，不存在两套存储。
 */
interface Props {
  /** 从 Mock 对话框保存成功后传进来的新规则 id，用于高亮 */
  highlightId?: string | null;
  onOpenInPopup?: () => void;
}

export default function RulesPanel({ highlightId, onOpenInPopup }: Props) {
  const [rules, setRules] = useState<Rule[]>([]);
  const [groups, setGroups] = useState<RuleGroup[]>([]);
  const [search, setSearch] = useState('');
  const [err, setErr] = useState('');

  const load = useCallback(() => {
    chrome.runtime.sendMessage({ type: 'GET_STATE' }, (res: { rules?: Rule[]; groups?: RuleGroup[] } | undefined) => {
      const e = chrome.runtime.lastError;
      if (e) { setErr(e.message || '读取规则失败'); return; }
      setErr('');
      if (res) {
        setRules(res.rules || []);
        setGroups(res.groups || []);
      }
    });
  }, []);

  useEffect(() => { load(); }, [load]);

  // 规则变更时刷新（弹窗里改了也能同步过来）
  useEffect(() => {
    const onChanged = (changes: { [k: string]: chrome.storage.StorageChange }, area: string) => {
      if (area === 'local' && (changes.rules || changes.groups)) load();
    };
    chrome.storage.onChanged.addListener(onChanged);
    return () => chrome.storage.onChanged.removeListener(onChanged);
  }, [load]);

  const toggle = (r: Rule) => {
    chrome.runtime.sendMessage({ type: 'TOGGLE_RULE', payload: { ruleId: r.id, enabled: !r.enabled } }, () => {
      if (chrome.runtime.lastError) setErr(chrome.runtime.lastError.message || '切换失败');
    });
  };

  const remove = (r: Rule) => {
    chrome.runtime.sendMessage({ type: 'DELETE_RULE', payload: { id: r.id } }, () => {
      if (chrome.runtime.lastError) setErr(chrome.runtime.lastError.message || '删除失败');
    });
  };

  const filtered = rules.filter((r) => {
    if (!search) return true;
    const q = search.toLowerCase();
    return r.name.toLowerCase().includes(q) || (r.match?.url || '').toLowerCase().includes(q);
  });

  const groupName = (id: string) => groups.find((g) => g.id === id)?.name || '';
  const enabledCount = rules.filter((r) => r.enabled).length;

  return (
    <div className="apf-rules">
      <div className="apf-bar">
        <div className="apf-search">
          <Icon name="search" size={12} />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索规则名称或 URL…"
            aria-label="搜索规则"
          />
        </div>
        <button className="apf-icon" onClick={load} title="刷新">
          <Icon name="refresh-cw" size={13} />
        </button>
        {onOpenInPopup && (
          <button className="apf-btn" onClick={onOpenInPopup} title="在弹窗里编辑规则（含完整编辑器）">
            完整编辑器
          </button>
        )}
      </div>

      <div className="apf-scroll">
        {err && <div className="apf-err">{err}</div>}
        {!err && filtered.length === 0 && (
          <div className="apf-empty">
            {rules.length === 0
              ? '还没有规则。在「请求」页选中一条请求，点「＋ Mock」即可创建。'
              : '没有匹配的规则。'}
          </div>
        )}
        {filtered.map((r) => (
          <div key={r.id} className={`apf-rule-row ${r.id === highlightId ? 'hl' : ''}`}>
            <button
              className={`apf-switch ${r.enabled ? 'on' : ''}`}
              role="switch"
              aria-checked={r.enabled}
              aria-label={r.enabled ? '禁用规则' : '启用规则'}
              onClick={() => toggle(r)}
            >
              <span />
            </button>
            <div className="apf-rule-main">
              <div className="apf-rule-name">{r.name}</div>
              <div className="apf-rule-meta">
                <span className="apf-rule-match" title={r.match?.url}>
                  {MATCH_LABEL[r.match?.matchType] || r.match?.matchType}
                  {' '}
                  {r.match?.url}
                </span>
                {r.match?.method && <span className="apf-rule-chip">{r.match.method}</span>}
                {groupName(r.groupId) && <span className="apf-rule-chip">{groupName(r.groupId)}</span>}
                <span className="apf-rule-acts">
                  {r.actions?.map((a, i) => (
                    <span key={i} className="apf-rule-chip">{ACTION_LABEL[a.type] || a.type}</span>
                  ))}
                </span>
              </div>
            </div>
            <button
              className="apf-act"
              onClick={() => remove(r)}
              title="删除规则"
            >删除</button>
          </div>
        ))}
      </div>

      <div className="apf-foot">
        <span>共 {rules.length} 条，启用 {enabledCount} 条</span>
        {filtered.length !== rules.length && (
          <>
            <span className="apf-foot-sep">·</span>
            <span>筛选后 {filtered.length} 条</span>
          </>
        )}
      </div>
    </div>
  );
}

const MATCH_LABEL: Record<string, string> = {
  exact: '精确', contains: '包含', regex: '正则', domain: '域名',
};
const ACTION_LABEL: Record<string, string> = {
  modifyRequestUrl: '改URL', modifyRequestHeader: '改请求头', modifyRequestBody: '改请求体',
  modifyResponseHeader: '改响应头', modifyResponseBody: '改响应体', modifyStatusCode: '改状态码',
  redirect: '重定向', cancel: '拦截', delay: '延迟', injectScript: '注入脚本',
};
