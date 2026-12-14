import { useState, useEffect, useMemo } from 'react';
import Icon from '@popup/components/Icon';
import { InterceptedRequest, Rule } from '@shared/types';
import {
  statusOf, statusBucket, bucketOf, isObservedLog, STATUS_BUCKET_LABEL,
} from '@shared/log-view';
import MockDialog from './MockDialog';
import ApiTester from './ApiTester';
import RulesPanel from './RulesPanel';

/**
 * DevTools 面板。
 *
 * 三个页签：
 *   请求   —— 请求列表 + 行操作（本文件的 RequestList）
 *   API    —— 简易发送器：从选中的请求带过来，改完直接发
 *   规则   —— 简易规则列表：开/关/删，新建走「从请求创建」
 *
 * 与弹窗日志页的分工：
 *   - 这里不做 diff / 详情——详细信息用户去原生 Network 看。
 *   - 数据源是扩展自己的 IndexedDB 日志（含完整 body），不用 chrome.devtools.network：
 *     HAR 的 POST body 经常是空的，而创建 Mock 恰恰需要原始请求体来预填。
 *
 * 默认只显示「当前被检查的标签页」的请求（chrome.devtools.inspectedWindow.tabId）；
 * 这是弹窗做不到的——弹窗不知道自己对应哪个页面的 DevTools。
 */

type StoredLog = InterceptedRequest & { seq?: number };
type Pane = 'req' | 'api' | 'rule';

const TIME_FMT = new Intl.DateTimeFormat('zh-CN', {
  hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit',
});

const METHOD_ORDER = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS'];

// statusBucket / statusOf / isObservedLog 来自 shared/log-view（与弹窗日志页同口径）

export default function DevToolsPanel() {
  const [pane, setPane] = useState<Pane>('req');
  const [logs, setLogs] = useState<StoredLog[]>([]);
  // 操作目标：Mock 对话框与 API 页共用「当前选中的那条请求」
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Mock 对话框打开的目标
  const [mockTarget, setMockTarget] = useState<StoredLog | null>(null);
  // 规则页高亮：刚创建的规则
  const [highlightRuleId, setHighlightRuleId] = useState<string | null>(null);

  const selectedLog = useMemo(
    () => (selectedId ? logs.find((l) => l.id === selectedId) ?? null : null),
    [logs, selectedId]
  );

  return (
    <div className="apf-shell">
      <div className="apf-ptabs" role="tablist">
        <button role="tab" aria-selected={pane === 'req'} className={`apf-ptab ${pane === 'req' ? 'active' : ''}`} onClick={() => setPane('req')}>
          请求
        </button>
        <button role="tab" aria-selected={pane === 'api'} className={`apf-ptab ${pane === 'api' ? 'active' : ''}`} onClick={() => setPane('api')}>
          API 测试
        </button>
        <button role="tab" aria-selected={pane === 'rule'} className={`apf-ptab ${pane === 'rule' ? 'active' : ''}`} onClick={() => setPane('rule')}>
          规则
        </button>
      </div>

      <div className="apf-pane">
        {pane === 'req' && (
          <RequestList
            logs={logs}
            setLogs={setLogs}
            selectedId={selectedId}
            setSelectedId={setSelectedId}
            onMock={(l) => setMockTarget(l)}
            onApi={(l) => { setSelectedId(l.id); setPane('api'); }}
          />
        )}
        {pane === 'api' && (
          selectedLog
            ? <ApiTester log={selectedLog} />
            : <div className="apf-empty">先在「请求」页选中一条请求，再切到这里。</div>
        )}
        {pane === 'rule' && <RulesPanel highlightId={highlightRuleId} />}
      </div>

      {mockTarget && (
        <MockDialog
          log={mockTarget}
          onClose={() => setMockTarget(null)}
          onSaved={(rule: Rule) => {
            setMockTarget(null);
            setHighlightRuleId(rule.id);
            setPane('rule');
          }}
        />
      )}
    </div>
  );
}

// ===== 请求列表 =====
interface ListProps {
  logs: StoredLog[];
  setLogs: (v: StoredLog[]) => void;
  selectedId: string | null;
  setSelectedId: (id: string | null) => void;
  onMock: (l: StoredLog) => void;
  onApi: (l: StoredLog) => void;
}

function RequestList({ logs, setLogs, selectedId, setSelectedId, onMock, onApi }: ListProps) {
  const [filterMethod, setFilterMethod] = useState('');
  const [filterStatus, setFilterStatus] = useState<'' | '2xx' | '3xx' | '4xx' | '5xx' | 'none'>('');
  const [search, setSearch] = useState('');
  // 默认锁定当前 DevTools 检查的标签页；取消后看全部
  const [onlyThisTab, setOnlyThisTab] = useState(true);
  const [error, setError] = useState('');
  // 用 state 而不是 useRef：tabId 在 effect 里才拿得到，ref 赋值不触发重渲染，
  // 会导致「本标签页」文案永远不带 #id、且筛选用的 useMemo 依赖不到它。
  const [tabId, setTabId] = useState<number | undefined>(undefined);

  // ---------- 拉日志 ----------
  // 刷新时给可见反馈：日志没变化时点刷新视觉上毫无反应，用户会以为按钮坏了。
  const [refreshing, setRefreshing] = useState(false);
  const loadLogs = () => {
    setRefreshing(true);
    chrome.runtime.sendMessage({ type: 'LOG_GET' }, (res: StoredLog[] | undefined) => {
      setRefreshing(false);
      const err = chrome.runtime.lastError;
      // 诊断：把本轮结果写到 storage.session，便于在 background 侧核对
      // （DevTools 面板的 Console 不在普通页面上，排查时不好看）
      try {
        chrome.storage.session.set({
          __apfPanelDiag: {
            at: Date.now(),
            tabId: (() => { try { return chrome.devtools?.inspectedWindow?.tabId ?? null; } catch { return null; } })(),
            err: err?.message || null,
            got: Array.isArray(res) ? res.length : null,
            tabIdsInRes: Array.isArray(res)
              ? Array.from(new Set(res.map((x) => (x as StoredLog).tabId))).slice(0, 10)
              : null,
          },
        });
      } catch {}
      if (err) {
        console.error('[ApiMockFlow/panel] LOG_GET 失败:', err.message);
        setError(err.message || '读取日志失败');
        return;
      }
      setError('');
      if (Array.isArray(res)) setLogs(res);
    });
  };

  useEffect(() => {
    // inspectedWindow 只在 DevTools 页/面板里可用
    let id: number | undefined;
    try { id = chrome.devtools?.inspectedWindow?.tabId; } catch { id = undefined; }
    setTabId(id);
    // 调试：面板与日志里的 tabId 是否对得上，一眼可见（尤其是 iframe 场景）
    console.info('[ApiMockFlow/panel] inspectedWindow.tabId =', id);

    loadLogs();
    // 日志写入后 background 会递增 interceptLogRev；订阅它做增量刷新（与弹窗同一信号）
    const onChanged = (changes: { [k: string]: chrome.storage.StorageChange }, area: string) => {
      if (area === 'local' && changes.interceptLogRev) loadLogs();
    };
    chrome.storage.onChanged.addListener(onChanged);
    return () => chrome.storage.onChanged.removeListener(onChanged);
  }, []);

  // ---------- 过滤 ----------
  const scoped = useMemo(() => {
    if (!onlyThisTab || tabId === undefined) return logs;
    return logs.filter((l) => l.tabId === tabId);
  }, [logs, onlyThisTab, tabId]);

  const statusOptions = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const l of scoped) {
      const b = bucketOf(l);
      counts[b] = (counts[b] || 0) + 1;
    }
    return (['2xx', '3xx', '4xx', '5xx', 'none'] as const)
      .filter((b) => counts[b])
      .map((b) => ({ b, n: counts[b], label: STATUS_BUCKET_LABEL[b] }));
  }, [scoped]);

  const filtered = useMemo(() => scoped.filter((l) => {
    if (filterMethod && l.method !== filterMethod) return false;
    if (filterStatus && bucketOf(l) !== filterStatus) return false;
    if (search && !l.url.toLowerCase().includes(search.toLowerCase())) return false;
    return true;
  }), [scoped, filterMethod, filterStatus, search]);

  // 历史日志（tabId 字段上线前写入的）没有该字段，按标签页筛时会被全部滤掉，
  // 看起来像"筛选不准 / 一条都没有"。这里单独计数，在空状态里说明。
  const untaggedCount = useMemo(
    () => (onlyThisTab && tabId !== undefined ? logs.filter((l) => l.tabId === undefined).length : 0),
    [logs, onlyThisTab, tabId]
  );

  // 诊断：日志里出现过的 tabId 分布。用于核对「面板锁定的 tabId」与「日志实际写入的 tabId」
  // 是否同一个——两者对不上时，锁定本标签页会一条也看不到，但很难从现象判断是哪个环节错了。
  // 按住 Alt 点刷新按钮时打印到 Console。
  const printTabIdDiagnostics = () => {
    const dist = new Map<string, number>();
    for (const l of logs) {
      const key = l.tabId === undefined ? '(缺省)' : String(l.tabId);
      dist.set(key, (dist.get(key) || 0) + 1);
    }
    console.info('[ApiMockFlow/panel] inspectedWindow.tabId =', tabId);
    console.info('[ApiMockFlow/panel] 日志中的 tabId 分布 =', Object.fromEntries(dist));
    console.info('[ApiMockFlow/panel] 日志总数 =', logs.length, '当前可见 =', scoped.length);
  };

  const ruleCount = filtered.filter((l) => !isObservedLog(l)).length;
  const obsCount = filtered.length - ruleCount;

  return (
    <div className="apf-panel">
      {/* 顶部：来源范围 + 搜索 + 筛选 */}
      <div className="apf-bar">
        <button
          className={`apf-scope ${onlyThisTab ? 'on' : ''}`}
          onClick={() => setOnlyThisTab((v) => !v)}
          title={onlyThisTab ? '当前只看本标签页，点击看全部' : '当前看全部标签页，点击只看本标签页'}
        >
          <Icon name="maximize-2" size={11} />
          {tabId !== undefined ? `本标签页 #${tabId}` : '本标签页'}
        </button>

        <div className="apf-search">
          <Icon name="search" size={12} />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索 URL…"
            aria-label="搜索请求 URL"
          />
        </div>

        <select
          className="apf-select"
          value={filterMethod}
          onChange={(e) => setFilterMethod(e.target.value)}
          aria-label="按方法筛选"
        >
          <option value="">请求</option>
          {METHOD_ORDER.map((m) => <option key={m} value={m}>{m}</option>)}
        </select>

        {statusOptions.length > 1 && (
          <select
            className="apf-select"
            value={filterStatus}
            onChange={(e) => setFilterStatus(e.target.value as typeof filterStatus)}
            aria-label="按状态码筛选"
          >
            <option value="">状态码</option>
            {statusOptions.map((o) => <option key={o.b} value={o.b}>{o.label} ({o.n})</option>)}
          </select>
        )}

        {(filterMethod || filterStatus || search) && (
          <button
            className="apf-reset"
            onClick={() => { setFilterMethod(''); setFilterStatus(''); setSearch(''); }}
          >重置</button>
        )}

        <button
          className={`apf-icon ${refreshing ? 'spin' : ''}`}
          onClick={(e) => { if (e.altKey) printTabIdDiagnostics(); loadLogs(); }}
          disabled={refreshing}
          title="刷新（按住 Alt 点击可打印 tabId 诊断）"
        >
          <Icon name="refresh-cw" size={13} />
        </button>
      </div>

      {/* 请求表 */}
      <div className="apf-scroll">
        {error && <div className="apf-err">{error}</div>}
        {!error && filtered.length === 0 && (
          <div className="apf-empty">
            {scoped.length === 0 ? (
              <>
                {onlyThisTab ? '本标签页没有记录。' : '暂无日志。'}
                {untaggedCount > 0 && (
                  <>
                    <br />
                    <span style={{ color: 'var(--warn)' }}>
                      另有 {untaggedCount} 条历史日志没有来源标签页信息（该字段是后加的），
                      取消上方「本标签页」即可查看。
                    </span>
                  </>
                )}
              </>
            ) : '没有匹配的请求。'}
          </div>
        )}
        {filtered.length > 0 && (
          <table className="apf-table">
            <thead>
              <tr>
                <th style={{ width: 62 }}>方法</th>
                <th style={{ width: 52 }}>状态</th>
                <th>URL</th>
                <th style={{ width: 96 }}>类型 / 规则</th>
                <th style={{ width: 60 }}>时间</th>
                <th style={{ width: 120 }} />
              </tr>
            </thead>
            <tbody>
              {filtered.map((l) => {
                const st = statusOf(l);
                const sel = selectedId === l.id;
                return (
                  <tr
                    key={l.id}
                    className={sel ? 'sel' : ''}
                    onClick={() => setSelectedId(sel ? null : l.id)}
                  >
                    <td><span className={`apf-m ${l.method}`}>{l.method}</span></td>
                    <td>{st ? <span className={`apf-st s${String(st)[0]}`}>{st}</span> : <span className="apf-st none">—</span>}</td>
                    <td><span className="apf-url" title={l.url}>{l.url}</span></td>
                    <td>
                      <span className="apf-type">{l.resourceType === 'xmlhttprequest' ? 'XHR' : (l.resourceType || '—')}</span>
                      {l.ruleNames?.length > 0 && <span className="apf-rule" title={l.ruleNames.join('\n')}>{l.ruleNames[0]}</span>}
                    </td>
                    <td className="apf-time">{TIME_FMT.format(new Date(l.timestamp))}</td>
                    <td>
                      <div className="apf-acts">
                        <button
                          className="apf-act primary"
                          title="基于该请求创建 Mock 规则"
                          // 只打开 Mock 对话框，**不**设置 selectedId：
                          // 否则「API 测试」页会莫名其妙地也带上这条请求，
                          // 但用户只想建规则、没想发请求。
                          onClick={(e) => { e.stopPropagation(); onMock(l); }}
                        >＋ Mock</button>
                        <button
                          className="apf-act"
                          title="带入 API 测试"
                          onClick={(e) => { e.stopPropagation(); onApi(l); }}
                        >→ API</button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* 底部状态。tabId 直显便于核对「面板锁定的」与「日志里写的」是否同一套编号；
          末尾括号里是当前可见条目的 tabId 去重结果——正常只应有一个值（或含 undefined 的历史日志）。 */}
      <div className="apf-foot">
        <span>共 {filtered.length} 条{filtered.length !== scoped.length && ` / ${scoped.length}`}</span>
        <span className="apf-foot-sep">·</span>
        <span>规则 {ruleCount}</span>
        <span className="apf-foot-sep">·</span>
        <span>观察 {obsCount}</span>
        <span className="apf-foot-sep">·</span>
        <span className="apf-foot-tab" title="面板锁定的标签页；括号内为当前可见条目的 tabId 去重">
          tab {tabId ?? '—'}
          {onlyThisTab && (
            <> ({Array.from(new Set(filtered.map((l) => l.tabId ?? '无'))).join(',') || '空'})</>
          )}
        </span>
      </div>
    </div>
  );
}
