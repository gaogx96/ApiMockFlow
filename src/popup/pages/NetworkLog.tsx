import React, { useState, useEffect, useRef, useMemo } from 'react';
import { createPortal } from 'react-dom';
import Icon from '../components/Icon';
import Select from '../components/Select';
import TabStrip from '../components/TabStrip';
import SearchBar from '../components/SearchBar';
import { Highlight, countMatches, useMatchNav } from '../components/search';
import { InterceptedRequest, RuleMatch, CreateRuleContext } from '../../shared/types';
import { ApiRequest } from '../../shared/api-types';
import { parseMultipartBody } from '../../shared/import-parser';
import { formatJsonForDisplay } from '../../shared/json-format';
import { sideBySideDiff, LCS_CELL_LIMIT, DiffLine } from '../../shared/diff';
import MultiSelect from '../components/MultiSelect';
import { showConfirm, showToast } from '../../shared/toast';

interface Props {
  onCreateRule: (context: CreateRuleContext) => void;
  observeEnabled: boolean;
  observeResourceTypes: string[];
  onObserveChange: (enabled: boolean, resourceTypes: string[]) => void;
  onOpenRequest: (request: ApiRequest, name: string) => void;
  onReplay: (request: ApiRequest, name: string) => void;
  /** 点击日志里命中的规则名 → 打开该规则的编辑器（参数为 rule id）。 */
  onOpenRule?: (ruleId: string) => void;
  onClear: () => void;
}

// 资源类型枚举：**抓取类型**（观察模式记录哪些）与**筛选类型**（日志页只看哪些）
// 共用这一份定义，避免「抓了却筛不到」。与 background 的 observeResourceTypes 同源。
const RESOURCE_TYPES = [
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

export default function NetworkLog({ onCreateRule, observeEnabled, observeResourceTypes, onObserveChange, onOpenRequest, onReplay, onOpenRule, onClear }: Props) {
  const [logs, setLogs] = useState<InterceptedRequest[]>([]);
  const [search, setSearch] = useState('');
  const [filterMethod, setFilterMethod] = useState('');
  const [filterResourceType, setFilterResourceType] = useState('');
  // 搜索范围：仅 URL（默认）/ 也搜请求体与响应体。
  const [searchBody, setSearchBody] = useState(false);
  // 按来源标签页筛选：'' = 全部；数字 = 某个 tabId。
  const [filterTabId, setFilterTabId] = useState<number | ''>('');
  // 按状态码段筛选：'' = 全部；'2xx'~'5xx'/'none'。
  const [filterStatus, setFilterStatus] = useState<'' | '2xx' | '3xx' | '4xx' | '5xx' | 'none'>('');
  const [logScope, setLogScope] = useState<'observed' | 'rule'>('observed');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  // 自动刷新按视图各自独立：观察日志、规则日志分别记忆开/关，互不联动。
  const [autoRefresh, setAutoRefresh] = useState<{ observed: boolean; rule: boolean }>({ observed: true, rule: true });
  // 关闭某视图自动刷新的「冻结时刻」：该视图只显示 timestamp <= 冻结点的日志，冻结后新增的不再冒出。
  // 与 autoRefresh 一起持久化，故关闭弹窗再打开仍冻结、开关仍为关。null = 未冻结（实时）。
  const [freezeAt, setFreezeAt] = useState<{ observed: number | null; rule: number | null }>({ observed: null, rule: null });
  const scopeAutoRefresh = autoRefresh[logScope];
  const [showObserveOptions, setShowObserveOptions] = useState(false);
  const [showTime, setShowTime] = useState(false);
  const [showResourceType, setShowResourceType] = useState(false);
  const [urlTooltip, setUrlTooltip] = useState<{ url: string; left: number; top?: number; bottom?: number; maxWidth: number; lines: number } | null>(null);
  const [createLog, setCreateLog] = useState<InterceptedRequest | null>(null);
  const invalidatedRef = useRef(false); // 上下文失效只提示一次
  const refreshHydratedRef = useRef(false); // 自动刷新状态水合完成前不回写，避免默认值覆盖已存偏好
  // 实时刷新去抖 + 防重入：高流量下 interceptLogRev 每秒递增数十次。若每次都 LOG_GET 全量拉取
  // （后台全表游标扫描 → 最多 200 条 / 32MB 经消息结构化克隆 → 整表重渲染），会打满弹窗主线程，
  // 独立窗口尤甚（常驻承压 → 表现为「不刷新，切 tab 再切回才更新」）。这里把突发合并成最多每
  // ~350ms 一次，且同一时刻只允许一次 LOG_GET 在途（在途期间的新信号收尾再补拉一次，保证最终一致）。
  const fetchInFlightRef = useRef(false);
  const fetchQueuedRef = useRef(false);
  const refreshTimerRef = useRef<number | undefined>(undefined);

  // 展开详情内的关键字搜索（同一时刻只展开一条日志，故搜索态挂在组件级即可）
  const [bodySearchOpen, setBodySearchOpen] = useState(false);
  const [bodyQuery, setBodyQuery] = useState('');
  const detailRef = useRef<HTMLDivElement>(null);
  useEffect(() => { setBodySearchOpen(false); setBodyQuery(''); }, [expandedId]);

  // 展开日志的可搜索文本段 → 全局命中计数/导航；定位时把当前 <mark> 滚到视口中央
  const expandedLog = expandedId ? logs.find((l) => l.id === expandedId) ?? null : null;
  const searchPieces = useMemo(() => (expandedLog ? collectSearchPieces(expandedLog) : []), [expandedLog]);
  const { total: matchTotal, index: matchIndex, next: matchNext, prev: matchPrev } = useMatchNav(searchPieces, bodyQuery);
  useEffect(() => {
    if (!bodyQuery) return;
    const t = window.setTimeout(() => {
      detailRef.current?.querySelector('[data-search-active]')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, 0);
    return () => window.clearTimeout(t);
  }, [matchIndex, bodyQuery, expandedId]);

  const fetchLogs = () => {
    if (fetchInFlightRef.current) { fetchQueuedRef.current = true; return; } // 已有一次在途，合并到收尾补拉
    fetchInFlightRef.current = true;
    chrome.runtime.sendMessage({ type: 'LOG_GET' }, (res) => {
      fetchInFlightRef.current = false;
      const err = chrome.runtime.lastError;
      if (err) {
        // 白盒化：context invalidated（扩展被重载/更新）时停止轮询并明确提示，而非静默吞掉
        if (err.message?.includes('Extension context invalidated') && !invalidatedRef.current) {
          invalidatedRef.current = true;
          setAutoRefresh({ observed: false, rule: false });
          setFreezeAt({ observed: Date.now(), rule: Date.now() });
          showToast('扩展已重新加载，已暂停自动刷新，请重新打开插件面板', 'warning', 5000);
        }
        return;
      }
      if (res) setLogs(res);
      // 在途期间又攒下了新的变更信号 → 收尾再拉一次，保证最终一致（仍走去抖，不会紧密连发）。
      if (fetchQueuedRef.current) { fetchQueuedRef.current = false; scheduleFetch(); }
    });
  };

  // 去抖调度：窗口内多次 rev 变更合并为一次拉取，避免高流量下每事件全量重拉打满主线程。
  const scheduleFetch = () => {
    if (refreshTimerRef.current !== undefined) return;
    refreshTimerRef.current = window.setTimeout(() => {
      refreshTimerRef.current = undefined;
      fetchLogs();
    }, 350);
  };

  useEffect(() => {
    chrome.storage.local.get('showNetworkResourceType', (res) => setShowResourceType(res.showNetworkResourceType === true));
    fetchLogs();
    if (!scopeAutoRefresh) return;
    // 事件驱动：后台写入日志后会递增 interceptLogRev（IndexedDB 无跨上下文变更事件，改用这个
    // 极小的计数器作实时刷新信号，不再投递整个大数组）。收到变化即（去抖后）LOG_GET 拉取最新日志。
    // 关掉当前视图的自动刷新即冻结视图并停止监听。
    const onChanged = (changes: { [key: string]: chrome.storage.StorageChange }, area: string) => {
      if (area === 'local' && changes.interceptLogRev) scheduleFetch();
    };
    chrome.storage.onChanged.addListener(onChanged);
    return () => {
      chrome.storage.onChanged.removeListener(onChanged);
      if (refreshTimerRef.current !== undefined) { window.clearTimeout(refreshTimerRef.current); refreshTimerRef.current = undefined; }
    };
  }, [scopeAutoRefresh]);

  // 水合：挂载时从存储恢复各视图的自动刷新开关与冻结点（关闭弹窗前的选择得以延续）。
  useEffect(() => {
    chrome.storage.local.get('logRefreshState', (res) => {
      const s = res.logRefreshState;
      if (s && typeof s === 'object') {
        if (s.autoRefresh && typeof s.autoRefresh === 'object') {
          setAutoRefresh({ observed: s.autoRefresh.observed !== false, rule: s.autoRefresh.rule !== false });
        }
        if (s.freezeAt && typeof s.freezeAt === 'object') {
          const num = (v: unknown) => (typeof v === 'number' ? v : null);
          setFreezeAt({ observed: num(s.freezeAt.observed), rule: num(s.freezeAt.rule) });
        }
      }
      refreshHydratedRef.current = true;
    });
  }, []);

  // 持久化：水合完成后，开关/冻结点任一变化即写回（防止用默认值覆盖已存偏好）。
  useEffect(() => {
    if (!refreshHydratedRef.current) return;
    chrome.storage.local.set({ logRefreshState: { autoRefresh, freezeAt } });
  }, [autoRefresh, freezeAt]);

  const clearLogs = async () => {
    const scopeLabel = logScope === 'observed' ? '观察' : '规则';
    if (!await showConfirm(`确定清空所有${scopeLabel}日志？`)) return;
    // 交后台 LOG_CLEAR_SCOPE 清空：与 LOG_SAVE 共用 logWriteQueue 串行化，避免弹窗直读直写
    // 与后台写入交错、用旧快照覆盖刚拦截的日志（静默丢日志）。语义不变：只清本视图这一类、保留另一类。
    try {
      const res = await chrome.runtime.sendMessage({ type: 'LOG_CLEAR_SCOPE', payload: { scope: logScope } });
      if (!res || !res.success) throw new Error('clear failed');
      // 立即把本视图这一类从当前 state 剔除（storage.onChanged 稍后也会回填、两者一致）。
      setLogs((prev) => prev.filter((log) => logScope === 'observed' ? !isObservedLog(log) : isObservedLog(log)));
      // 关弹窗那一刻 overlay.remove() 会在原地补发 mouseenter，把被清掉的行的 URL 卡片重新点亮；
      // 与 setLogs 同批清空 tooltip，行随之卸载，残留卡片无处依附。
      setUrlTooltip(null);
      // 徽标计数按全量统计，仅在两类都清空后才归零；否则交给 App 的 2s 轮询自愈。
      if ((res.remaining ?? 0) === 0) onClear();
    } catch (_) {
      showToast('清空失败：扩展上下文可能已失效，请重新打开面板', 'error');
    }
  };

  // 复制该请求的全部信息（请求原始/修改后 + 响应原始/修改后 + 元信息），供反馈/排障整段粘贴
  const copyLogAll = (log: InterceptedRequest) => {
    const rq = reqStrings(log, false);
    const rs = respStrings(log, false);
    const lines: string[] = [];
    lines.push(`时间: ${formatTime(log.timestamp)}`);
    lines.push(`方法: ${log.method}`);
    lines.push(`URL: ${log.url}`);
    if (log.resourceType) lines.push(`类型: ${log.resourceType === 'xmlhttprequest' ? 'XHR' : log.resourceType}`);
    if (log.ruleNames && log.ruleNames.length) lines.push(`命中规则: ${log.ruleNames.join(', ')}`);
    const flags: string[] = [];
    if (log.cancelled) flags.push('请求已取消 (403 Blocked)');
    if (log.delayed) flags.push(`延迟 ${log.delayMs}ms`);
    if (flags.length) lines.push(`标记: ${flags.join(' / ')}`);
    if (log.warnings && log.warnings.length) lines.push(`签名风险:\n${log.warnings.map((w) => '  - ' + w).join('\n')}`);

    const reqChanged = rq.orig !== rq.mod;
    lines.push('', `===== 请求${reqChanged ? '（原始）' : ''} =====`, rq.orig);
    if (reqChanged) lines.push('', '===== 请求（修改后） =====', rq.mod);

    if (rs.orig != null) {
      const respChanged = rs.mod != null && rs.orig !== rs.mod;
      lines.push('', `===== 响应${respChanged ? '（原始）' : ''} =====`, rs.orig);
      if (respChanged) lines.push('', '===== 响应（修改后） =====', rs.mod as string);
    } else {
      lines.push('', '===== 响应 =====', '（无响应信息）');
    }

    navigator.clipboard.writeText(lines.join('\n'))
      .then(() => showToast('已复制该请求的全部信息', 'success'))
      .catch(() => showToast('复制失败，请检查剪贴板权限', 'error'));
  };

  const isObservedLog = (log: InterceptedRequest) => log.kind === 'observed' || (!log.kind && (!log.ruleIds || log.ruleIds.length === 0));
  // 视图冻结：某视图自动刷新关闭时，只保留冻结时刻及之前的日志，之后新增的隐藏（重开弹窗仍冻结）。
  const capFor = (scope: 'observed' | 'rule') => (autoRefresh[scope] ? null : freezeAt[scope]);
  const withinCap = (log: InterceptedRequest, scope: 'observed' | 'rule') => {
    const c = capFor(scope);
    return c == null || log.timestamp <= c;
  };
  const observedLogs = logs.filter(log => isObservedLog(log) && withinCap(log, 'observed'));
  const ruleLogs = logs.filter(log => !isObservedLog(log) && withinCap(log, 'rule'));
  const scopedLogs = logScope === 'observed' ? observedLogs : ruleLogs;

  // body 搜索的单条扫描上限：日志单条 body 可达 10MB，500 条全扫会卡死主线程。
  // 超过上限只搜前 256KB（关键字绝大多数在 body 前段），并在底部如实提示。
  const BODY_SEARCH_MAX_CHARS = 256 * 1024;
  const bodySearchTruncated = (log: InterceptedRequest): boolean =>
    [log.originalRequest.body, log.modifiedRequest.body,
     log.originalResponse?.body, log.modifiedResponse?.body]
      .some(p => !!p && p.length > BODY_SEARCH_MAX_CHARS);
  const bodyMatches = (log: InterceptedRequest, q: string): boolean => {
    const needle = q.toLowerCase();
    for (const p of [log.originalRequest.body, log.modifiedRequest.body,
                     log.originalResponse?.body, log.modifiedResponse?.body]) {
      if (!p) continue;
      const seg = p.length > BODY_SEARCH_MAX_CHARS ? p.slice(0, BODY_SEARCH_MAX_CHARS) : p;
      if (seg.toLowerCase().includes(needle)) return true;
    }
    return false;
  };

  // 来源标签页选项：从当前视图现取。必须基于 scopedLogs（未经 tab 筛选），
  // 否则一旦选中某个标签页，选项只剩它自己，「全部」就回不去了。
  const tabOptions = useMemo(() => {
    const seen = new Map<number, string>();
    for (const log of scopedLogs) {
      if (log.tabId === undefined) continue;
      if (!seen.has(log.tabId)) seen.set(log.tabId, log.tabTitle || `标签页 ${log.tabId}`);
    }
    return [...seen.entries()].map(([id, title]) => ({ value: String(id), label: title }));
  }, [scopedLogs]);
  // 选中项已无日志时补占位，避免 Select 渲染空白（不标红、不自动清筛选）。
  const filterTabMissing = filterTabId !== '' && !tabOptions.some(o => o.value === String(filterTabId));

  const statusOf = (log: InterceptedRequest): number | undefined =>
    log.modifiedResponse?.status ?? log.originalResponse?.status;
  const statusBucket = (log: InterceptedRequest): '2xx' | '3xx' | '4xx' | '5xx' | 'none' => {
    const s = statusOf(log);
    if (!s) return 'none';
    if (s >= 500) return '5xx';
    if (s >= 400) return '4xx';
    if (s >= 300) return '3xx';
    if (s >= 200) return '2xx';
    return '5xx';
  };

  const filtered = scopedLogs.filter((log) => {
    const matchSearch = !search
      || log.url.toLowerCase().includes(search.toLowerCase())
      || (searchBody && bodyMatches(log, search));
    const matchMethod = !filterMethod || log.method === filterMethod;
    const matchResourceType = !filterResourceType || log.resourceType === filterResourceType;
    // 历史日志没有 tabId，只在「全部」下可见，不会被某个标签页筛掉。
    const matchTab = filterTabId === '' || log.tabId === filterTabId;
    const matchStatus = filterStatus === '' || statusBucket(log) === filterStatus;
    return matchSearch && matchMethod && matchResourceType && matchTab && matchStatus;
  });
  const anyBodyTruncated = searchBody && !!search && scopedLogs.some(bodySearchTruncated);

  // 状态码分段选项：只列当前视图里出现的分段，带条数。
  const statusOptions = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const log of scopedLogs) counts[statusBucket(log)] = (counts[statusBucket(log)] || 0) + 1;
    const labels: Record<string, string> = { '2xx': '2xx', '3xx': '3xx', '4xx': '4xx', '5xx': '5xx', none: '无状态' };
    return (['2xx', '3xx', '4xx', '5xx', 'none'] as const)
      .filter(b => counts[b])
      .map(b => ({ value: b, label: `${labels[b]} (${counts[b]})` }));
  }, [scopedLogs]);

  const activeFilterCount =
    (filterMethod ? 1 : 0) + (filterStatus ? 1 : 0) + (filterTabId !== '' ? 1 : 0) +
    (filterResourceType ? 1 : 0) + (search ? 1 : 0);
  const resetFilters = () => {
    setSearch(''); setFilterMethod(''); setFilterStatus('');
    setFilterTabId(''); setFilterResourceType('');
  };

  const resourceTypes = Array.from(new Set(observedLogs.map(log => log.resourceType).filter((type): type is string => !!type)));
  const resourceTypeLabel = (type: string) => type === 'xmlhttprequest' ? 'XHR' : type === 'fetch' ? 'Fetch' : type;

  const formatTime = (ts: number) => {
    const d = new Date(ts);
    return d.toLocaleTimeString('zh-CN', { hour12: false });
  };

  const getStatusColor = (status?: number) => {
    if (!status) return 'text-gray-400';
    if (status >= 200 && status < 300) return 'text-green-600';
    if (status >= 300 && status < 400) return 'text-amber-600';
    return 'text-red-500';
  };

  const headersChanged = (a: Record<string, string>, b: Record<string, string>) => {
    const ka = Object.keys(a), kb = Object.keys(b);
    if (ka.length !== kb.length) return true;
    for (const k of ka) { if (a[k] !== b[k]) return true; }
    return false;
  };

  const hasDiff = (log: InterceptedRequest) => {
    if (log.cancelled) return true;
    if (log.originalResponse && log.modifiedResponse) {
      const modH = reconcileRespTransportHeaders(log.originalResponse.headers, log.modifiedResponse.headers).headers;
      return log.originalResponse.status !== log.modifiedResponse.status ||
        log.originalResponse.body !== log.modifiedResponse.body ||
        headersChanged(log.originalResponse.headers, modH);
    }
    return log.modifiedRequest.url !== log.url ||
      headersChanged(log.modifiedRequest.headers, log.originalRequest.headers) ||
      log.modifiedRequest.body !== log.originalRequest.body;
  };

  const hasRequestDiff = (log: InterceptedRequest) =>
    log.modifiedRequest.url !== log.url ||
    headersChanged(log.modifiedRequest.headers, log.originalRequest.headers) ||
    log.modifiedRequest.body !== log.originalRequest.body;

  const hasResponseDiff = (log: InterceptedRequest) => !!(
    log.originalResponse && log.modifiedResponse && (
      log.originalResponse.status !== log.modifiedResponse.status ||
      log.originalResponse.body !== log.modifiedResponse.body ||
      headersChanged(log.originalResponse.headers, reconcileRespTransportHeaders(log.originalResponse.headers, log.modifiedResponse.headers).headers)
    )
  );

  // 单块展示（无改写时）：仅展示一份内容，不暗示"前后对比"
  // 展开详情内搜索：ctr 为一次渲染内递增的全局匹配计数器（按 DOM 渲染顺序穿过请求/响应各段）
  type SearchCtx = { query: string; activeIndex: number; ctr: { n: number } };
  const hl = (text: string, sc: SearchCtx, fallback: React.ReactNode) => {
    const base = sc.ctr.n;
    sc.ctr.n += countMatches(text, sc.query);
    if (!sc.query) return fallback;
    return <Highlight text={text} query={sc.query} base={base} activeIndex={sc.activeIndex} />;
  };

  const renderSingle = (label: string, text: string, sc: SearchCtx) => (
    <div className="space-y-1">
      <div className="text-xs font-semibold text-gray-500 uppercase">{label}</div>
      <div className="text-xs p-2 rounded font-mono whitespace-pre-wrap break-all bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-slate-700">
        {hl(text, sc, text || <span className="text-gray-300">无</span>)}
      </div>
    </div>
  );

  // 行级 Diff：高亮具体的变更行，而非整块着色
  // note：可选说明，紧贴标签下方渲染（如响应传输头自动规整脚注），避免用户滚到最底才看到
  const renderDiff = (label: string, orig: string, mod: string, sc: SearchCtx, note?: React.ReactNode) => {
    const changed = orig !== mod;
    if (!changed) {
      return (
        <div className="space-y-1">
          <div className="text-xs font-semibold text-gray-500 uppercase">{label}</div>
          {note}
          <div className="text-xs p-2 rounded font-mono whitespace-pre-wrap break-all bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-slate-700">
            <div className="text-xs text-gray-400 mb-1">原始 = 修改后（无变更）</div>
            {hl(orig, sc, orig || <span className="text-gray-300">无</span>)}
          </div>
        </div>
      );
    }

    // LCS 逐行比对，缺行补空、两栏严格对齐。原实现用「这行在另一侧存在吗」的集合判断，
    // 导致重复行改了标不出、行序变化被误判成修改、两栏行数不同时错位。
    const { left, right, degraded } = sideBySideDiff(orig || '', mod || '');

    return (
      <div className="space-y-1">
        <div className="text-xs font-semibold text-gray-500 uppercase flex items-center gap-1"><Icon name="git-compare-arrows" size={14} className="text-gray-400" aria-label="修改前后对比" />{label} <span className="text-red-500">(已修改)</span></div>
        {note}
        <div className="grid grid-cols-2 gap-2">
          <div className="text-xs p-2 rounded font-mono bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 overflow-x-auto">
            <div className="text-xs text-gray-400 mb-1">原始</div>
            {left.map((l, i) => (
              <div key={i} className={l.kind === 'del' ? 'bg-red-200 dark:bg-red-800/50 px-0.5 -mx-0.5 rounded' : l.kind === 'pad' ? 'opacity-30' : ''}>
                {hl(l.text, sc, l.text || ' ')}
              </div>
            ))}
          </div>
          <div className="text-xs p-2 rounded font-mono bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 overflow-x-auto">
            <div className="text-xs text-gray-400 mb-1">修改后</div>
            {right.map((l, i) => (
              <div key={i} className={l.kind === 'add' ? 'bg-green-200 dark:bg-green-800/50 px-0.5 -mx-0.5 rounded' : l.kind === 'pad' ? 'opacity-30' : ''}>
                {hl(l.text, sc, l.text || ' ')}
              </div>
            ))}
          </div>
        </div>
        {degraded && (
          <div className="text-[10px] text-gray-400 leading-relaxed">
            ⚠ 内容过大（超过 {LCS_CELL_LIMIT.toLocaleString()} 行对），未做逐行对齐，仅并排展示。
          </div>
        )}
      </div>
    );
  };

  const METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS'];
  const multipartBody = (req: { body?: string; bodyType?: string }, contentType: string) => {
    if (!req.body) return [];
    const parsed = parseMultipartBody(req.body, contentType);
    if (parsed.length) return parsed;
    if (req.bodyType !== 'multipart') return [];
    // XHR 的 FormData 会被浏览器自动加 boundary，脚本拿不到该请求头；日志中保留为 key=value。
    return req.body.split(/\r?\n/).filter(Boolean).map(line => {
      const index = line.indexOf('=');
      return { name: index < 0 ? line : line.slice(0, index), value: index < 0 ? '' : line.slice(index + 1) };
    }).filter(part => part.name);
  };
  const toApiRequest = (log: InterceptedRequest): ApiRequest => {
    const req = log.modifiedRequest || { url: log.url, headers: log.originalRequest.headers, body: log.originalRequest.body };
    const contentType = Object.entries(req.headers || {}).find(([k]) => k.toLowerCase() === 'content-type')?.[1] || '';
    const multipart = multipartBody(req, contentType);
    return { method: log.method, url: req.url, headers: req.headers || {}, body: multipart.length ? JSON.stringify(multipart) : req.body, bodyType: multipart.length ? 'multipart' : (/x-www-form-urlencoded/i.test(contentType) ? 'urlencoded' : 'raw') };
  };
  const toOriginalApiRequest = (log: InterceptedRequest): ApiRequest => {
    const req = { url: log.url, headers: log.originalRequest.headers, body: log.originalRequest.body };
    const contentType = Object.entries(req.headers || {}).find(([k]) => k.toLowerCase() === 'content-type')?.[1] || '';
    const multipart = multipartBody(req, contentType);
    return { method: log.method, url: req.url, headers: req.headers || {}, body: multipart.length ? JSON.stringify(multipart) : req.body, bodyType: multipart.length ? 'multipart' : (/x-www-form-urlencoded/i.test(contentType) ? 'urlencoded' : 'raw') };
  };

  const showUrlTooltip = (url: string, target: HTMLElement) => {
    const rect = target.getBoundingClientRect();
    // 左锚定在触发元素起点（留出最少展示宽度），宽度自适应内容、超出上限才换行
    const left = Math.max(12, Math.min(rect.left, window.innerWidth - 12 - 240));
    const maxWidth = Math.min(560, window.innerWidth - 12 - left);
    const below = rect.top < window.innerHeight / 2;
    // 依可用竖向空间限制最多行数，超出用省略号（避免超长 URL 顶出下边框）
    const avail = (below ? window.innerHeight - (rect.bottom + 6) : rect.top - 6) - 12;
    const lines = Math.max(2, Math.min(8, Math.floor((avail - 8) / 18)));
    setUrlTooltip(below
      ? { url, left, top: rect.bottom + 6, maxWidth, lines }
      : { url, left, bottom: window.innerHeight - rect.top + 6, maxWidth, lines });
  };

  const switchLogScope = (scope: 'observed' | 'rule') => {
    setLogScope(scope);
    setSearch('');
    setFilterMethod('');
    setFilterResourceType('');
    setShowObserveOptions(false);
    setExpandedId(null);
    setUrlTooltip(null);
    setCreateLog(null);
  };

  return (
    <div className="flex flex-col h-full">
      <TabStrip
        tabs={[
          { key: 'observed', label: '观察日志', count: observedLogs.length },
          { key: 'rule', label: '规则日志', count: ruleLogs.length },
        ]}
        active={logScope}
        onChange={(key) => switchLogScope(key as 'observed' | 'rule')}
      />
      {/* Toolbar */}
      <div className="relative px-3 py-2.5 border-b border-gray-100 dark:border-slate-700 bg-white dark:bg-slate-800">
        <div className="flex gap-2">
          <div className="relative flex-1">
            <input
              type="text" placeholder={searchBody ? '搜索 URL + 请求/响应体...' : '搜索 URL...'}
              value={search} onChange={(e) => setSearch(e.target.value)}
              className="w-full h-8 box-border pl-8 pr-9 text-xs border border-gray-200 dark:border-gray-600 rounded-md focus:outline-none focus:border-primary-400 focus:ring-1 focus:ring-primary-100 bg-gray-50 dark:bg-slate-900"
            />
            <Icon name="search" size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400" />
            {/* body 搜索开关：做成输入框右内的后缀，不额外占工具栏宽度 */}
            <button
              type="button"
              onClick={() => setSearchBody(v => !v)}
              aria-pressed={searchBody}
              className={`absolute right-1 top-1/2 -translate-y-1/2 h-[22px] px-1.5 rounded font-mono text-[10px] font-semibold border ${searchBody ? 'bg-primary-50 text-primary-600 border-primary-200 dark:bg-primary-900/30 dark:text-primary-400 dark:border-primary-800' : 'border-transparent text-gray-400 hover:bg-gray-200 dark:hover:bg-slate-700'}`}
              data-tip={searchBody ? '当前也搜索请求/响应体，点击只搜 URL' : '连同请求体 / 响应体一起搜索'}
              aria-label={searchBody ? '搜索范围：URL 与请求响应体' : '搜索范围：仅 URL'}
            >{'{ }'}</button>
          </div>
          {/* 三个筛选下拉：不设固定宽度，由内容撑开（compact 已把 justify-content 改为
              flex-start，框宽 = 文字 + 箭头 + padding）。选中长值（DELETE）时自动变宽，
              未选时只有占位文字那么宽，不再有"框很宽但字很少"的空白。 */}
          <Select
            value={filterMethod} onChange={setFilterMethod} compact
            options={[{ value: '', label: '请求' }, ...METHODS.map(m => ({ value: m, label: m }))]}
            ariaLabel="按请求方法筛选" className="shrink-0"
          />
          {statusOptions.length > 1 && (
            <Select
              value={filterStatus}
              onChange={(v) => setFilterStatus(v as typeof filterStatus)}
              compact
              options={[{ value: '', label: '状态码' }, ...statusOptions.map(o => ({
                value: o.value,
                label: o.label,
                triggerLabel: o.value === 'none' ? '无状态' : o.value,
              }))]}
              ariaLabel="按状态码筛选" className="shrink-0"
            />
          )}
          {tabOptions.length > 0 && (
            <Select
              value={String(filterTabId)}
              onChange={(v) => setFilterTabId(v === '' ? '' : Number(v))}
              compact
              options={[
                { value: '', label: '标签页' },
                ...tabOptions.map(o => ({
                  value: o.value,
                  label: o.label,
                  triggerLabel: o.label.split(' · ')[0].split(' - ')[0].slice(0, 6),
                })),
                ...(filterTabMissing ? [{ value: String(filterTabId), label: `标签页 ${filterTabId}（无日志）`, triggerLabel: `#${filterTabId}` }] : []),
              ]}
              ariaLabel="按来源标签页筛选" className="shrink-0"
            />
          )}
          <button
            onClick={() => {
              const nextOn = !autoRefresh[logScope];
              setAutoRefresh(prev => ({ ...prev, [logScope]: nextOn }));
              // 开→清冻结点恢复实时；关→记录当刻，之后新增的日志在本视图隐藏
              setFreezeAt(prev => ({ ...prev, [logScope]: nextOn ? null : Date.now() }));
            }}
            className={`shrink-0 h-7 w-7 box-border inline-flex items-center justify-center rounded-md border ${scopeAutoRefresh ? 'bg-primary-50 text-primary-600 border-primary-200 dark:bg-primary-900/30 dark:text-primary-400 dark:border-primary-800' : 'bg-white dark:bg-slate-800 text-gray-500 border-gray-200 dark:border-gray-600'}`}
            aria-label={scopeAutoRefresh ? '暂停自动刷新' : '开启自动刷新'}
            data-tip={scopeAutoRefresh ? '暂停自动刷新' : '开启自动刷新'}
          >
            <Icon name="refresh-cw" size={14} />
          </button>
          {logScope === 'observed' && <button
            onClick={() => onObserveChange(!observeEnabled, observeResourceTypes)}
            className={`shrink-0 h-7 w-7 box-border inline-flex items-center justify-center rounded-md border ${observeEnabled ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-900/30 dark:text-emerald-300 dark:border-emerald-800' : 'bg-white dark:bg-slate-800 text-gray-500 border-gray-200 dark:border-gray-600'}`}
            aria-label={observeEnabled ? '停止观察未命中规则的请求' : '开始观察未命中规则的请求'}
            data-tip={observeEnabled ? '停止观察' : '开始观察'}
          >
            <Icon name={observeEnabled ? 'eye' : 'eye-off'} size={14} />
          </button>}
          {logScope === 'observed' && (
            <MultiSelect
              values={new Set(observeResourceTypes)}
              options={RESOURCE_TYPES.map(t => ({ value: t.id, label: t.label }))}
              onChange={(next) => onObserveChange(observeEnabled, [...next])}
              renderTrigger={() => <Icon name="list-filter" size={14} />}
              iconOnly
              active={showObserveOptions}
              tip="抓取类型（观察模式记录哪些资源）"
              triggerClassName={`shrink-0 h-7 w-7 box-border inline-flex items-center justify-center rounded-md border ${showObserveOptions ? 'bg-primary-50 text-primary-600 border-primary-200 dark:bg-primary-900/30 dark:text-primary-400 dark:border-primary-800' : 'bg-white dark:bg-slate-800 text-gray-500 border-gray-200 dark:border-gray-600'}`}
            />
          )}
        </div>
      </div>

      {logScope === 'observed' && showResourceType && resourceTypes.length > 0 && (
        <div className="flex items-center gap-1 overflow-x-auto px-3 py-1.5 border-b border-gray-100 dark:border-slate-700 bg-gray-50 dark:bg-slate-900 shrink-0">
          <button onClick={() => setFilterResourceType('')} className={`shrink-0 px-2 py-0.5 text-xs rounded-md ${!filterResourceType ? 'bg-primary-500 text-white' : 'text-gray-500 hover:bg-gray-200 dark:hover:bg-slate-700'}`}>全部</button>
          {resourceTypes.map(type => {
            const count = observedLogs.filter(log => log.resourceType === type).length;
            return <button key={type} onClick={() => setFilterResourceType(type)} className={`shrink-0 px-2 py-0.5 text-xs rounded-md ${filterResourceType === type ? 'bg-primary-500 text-white' : 'text-gray-500 hover:bg-gray-200 dark:hover:bg-slate-700'}`}>{resourceTypeLabel(type)} {count}</button>;
          })}
        </div>
      )}

      {/* Log list */}
      <div className="flex-1 overflow-y-auto" onScroll={() => setUrlTooltip(null)}>
        {filtered.length === 0 ? (
          <div className="empty-state">
            <div className="icon">
              <Icon name="clipboard-list" size={32} className="text-gray-300" />
            </div>
            <div className="title">{scopedLogs.length === 0 ? `暂无${logScope === 'observed' ? '观察' : '规则'}日志` : '没有匹配的日志'}</div>
            <div className="desc">
              {scopedLogs.length === 0 ? (logScope === 'observed' ? '开启观察后访问页面即可看到请求' : '规则命中、取消或延迟后会显示在这里') : '换个搜索词试试'}
            </div>
          </div>
        ) : (
          <div className="divide-y divide-gray-50 dark:divide-gray-800">
            {filtered.map((log) => {
              const isExpanded = expandedId === log.id;
              const respStatus = log.modifiedResponse?.status ?? log.originalResponse?.status;
              // 一次渲染内递增的匹配计数器；仅展开的这条日志会用到（renderDiff/renderSingle 按 DOM 顺序取号）
              const sc = { query: isExpanded ? bodyQuery : '', activeIndex: matchIndex, ctr: { n: 0 } };

              return (
                <div key={log.id} className="group hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors">
                  {/* Summary row（两行式：方法+URL+时间 / 标签+状态·操作，复刻草稿） */}
                  <div
                    className="px-3 py-2.5 cursor-pointer"
                    onClick={() => setExpandedId(isExpanded ? null : log.id)}
                  >
                    {/* Line 1: 展开 + 方法 + URL + 时间 */}
                    <div className="flex items-center gap-2 min-w-0">
                      {isExpanded
                        ? <Icon name="chevron-down" size={14} className="text-gray-400 shrink-0" />
                        : <Icon name="chevron-right" size={14} className="text-gray-400 shrink-0" />
                      }

                      <span className={`log-method log-method-${log.method}`}>{log.method}</span>

                      <span
                        className="relative flex-1 min-w-0"
                        onMouseEnter={(e) => showUrlTooltip(log.url, e.currentTarget)}
                        onMouseLeave={() => setUrlTooltip(null)}
                      >
                        <span className="block text-xs text-gray-700 dark:text-slate-300 truncate font-mono">{log.url}</span>
                      </span>

                      {showTime && <span className="text-[11px] text-gray-400 font-mono shrink-0">{formatTime(log.timestamp)}</span>}
                    </div>

                    {/* Line 2: 标签 + 状态 + 行内操作 */}
                    <div className="flex items-center gap-1.5 mt-1.5 pl-[22px]">
                      <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                        {/* 来源标签页：只在「全部标签页」时显示（已按某页筛过时是冗余信息）。
                            点击即切到该标签页筛选——多系统并行调试时最省事。 */}
                        {filterTabId === '' && log.tabId !== undefined && (
                          <button
                            className="tag tag-gray max-w-[150px] inline-flex items-center gap-1 hover:bg-gray-200 dark:hover:bg-slate-700"
                            title={`仅看来自「${log.tabTitle || `标签页 ${log.tabId}`}」的日志`}
                            aria-label={`按来源标签页筛选：${log.tabTitle || `标签页 ${log.tabId}`}`}
                            onClick={(e) => { e.stopPropagation(); setFilterTabId(log.tabId!); }}
                          >
                            <Icon name="maximize-2" size={10} className="shrink-0 opacity-60" />
                            <span className="truncate">{log.tabTitle || `标签页 ${log.tabId}`}</span>
                          </button>
                        )}
                        {logScope === 'observed' && showResourceType && log.resourceType && <span className="tag tag-gray">{log.resourceType === 'xmlhttprequest' ? 'XHR' : log.resourceType}</span>}
                        {log.cancelled && <span className="tag tag-red">请求已取消</span>}
                        {log.delayed && <span className="tag tag-amber">延迟{log.delayMs}ms</span>}
                        {hasRequestDiff(log) && !log.cancelled && <span className="tag tag-red">请求已修改</span>}
                        {hasResponseDiff(log) && !log.cancelled && <span className="tag tag-green">响应已修改</span>}
                        {log.warnings && log.warnings.length > 0 && (
                          <span className="tag tag-amber" title={log.warnings.join('\n')}><Icon name="alert-triangle" size={11} />签名风险</span>
                        )}
                        {respStatus && (
                          <span className={`text-[11px] font-mono font-medium shrink-0 ${getStatusColor(respStatus)}`}>
                            {respStatus}
                          </span>
                        )}
                      </div>

                      {/* 行内操作（工具位：纯图标 + aria-label）——悬停/聚焦才显示，与已保存/历史一致 */}
                      <div className="ml-auto flex items-center gap-0.5 shrink-0 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                        <button
                          className="btn-ghost p-1 text-xs"
                          aria-label="创建规则"
                          data-tip="创建规则"
                          onClick={(e) => {
                            e.stopPropagation();
                            setCreateLog(log);
                          }}
                        >
                          <Icon name="plus" size={14} />
                        </button>
                        {logScope === 'observed' && <button className="btn-ghost p-1 text-xs" aria-label="复制全部信息" data-tip="复制全部信息" onClick={(e) => { e.stopPropagation(); copyLogAll(log); }}><Icon name="copy" size={14} /></button>}
                        <button className="btn-ghost p-1 text-xs" aria-label="在 API 测试中打开" data-tip="载入 API" onClick={(e) => { e.stopPropagation(); onOpenRequest(toApiRequest(log), `日志 ${log.method}`); }}><Icon name="arrow-right-to-line" size={14} /></button>
                        <button className="btn-ghost p-1 text-xs" aria-label="重放原始请求" data-tip="重放原始请求" onClick={(e) => { e.stopPropagation(); onReplay(toOriginalApiRequest(log), `重放 ${log.method}`); }}><Icon name="repeat-2" size={14} /></button>
                        {hasRequestDiff(log) && <button className="btn-ghost p-1 text-xs relative" style={{ color: 'var(--clay)' }} aria-label="重放修改后请求" data-tip="重放修改后" onClick={(e) => { e.stopPropagation(); onReplay(toApiRequest(log), `重放修改后 ${log.method}`); }}><Icon name="repeat-2" size={14} /><span className="absolute rounded-full" style={{ top: 3, right: 3, width: 5, height: 5, background: 'var(--clay)' }} /></button>}
                      </div>
                    </div>
                  </div>

                  {createLog?.id === log.id && (
                    <div className="mx-8 mb-2 p-2 rounded-md border border-primary-200 bg-primary-50 dark:bg-primary-900/20 dark:border-primary-800 flex items-center gap-2 text-xs">
                      <span className="text-primary-700 dark:text-primary-300 font-medium">创建 Mock：</span>
                      <button className="btn-secondary py-1 px-2 text-xs" onClick={() => { onCreateRule({ log, mode: 'request' }); setCreateLog(null); }}>修改请求</button>
                      {log.originalResponse && <button className="btn-primary py-1 px-2 text-xs" onClick={() => { onCreateRule({ log, mode: 'response' }); setCreateLog(null); }}>修改响应</button>}
                      <button className="btn-ghost p-1 ml-auto" onClick={() => setCreateLog(null)} aria-label="取消">取消</button>
                    </div>
                  )}

                  {/* Detail panel：缩进 + 左侧 accent 竖线表达「属于上面那行摘要」。
                      原 ml-5.5 是死类名（Tailwind 默认 spacing 只到 3.5，不生成 CSS），
                      等于详情与摘要行左对齐、没有视觉层级。 */}
                  {isExpanded && (
                    <div ref={detailRef} className="pr-3 pb-3 pl-3 ml-[22px] mr-3 space-y-3 border-l-2" style={{ borderLeftColor: 'var(--accent)' }}>
                      {/* 搜索关键字 + 定位 */}
                      <div className="flex items-center gap-2">
                        {bodySearchOpen ? (
                          <div className="flex-1">
                            <SearchBar
                              query={bodyQuery}
                              onQueryChange={setBodyQuery}
                              count={matchTotal}
                              index={matchIndex}
                              onNext={matchNext}
                              onPrev={matchPrev}
                              onClose={() => { setBodySearchOpen(false); setBodyQuery(''); }}
                              placeholder="在请求 / 响应中搜索…"
                            />
                          </div>
                        ) : (
                          <button className="btn-ghost p-1 text-xs" aria-label="搜索请求/响应" data-tip="搜索关键字" onClick={() => setBodySearchOpen(true)}>
                            <Icon name="search" size={14} />
                          </button>
                        )}
                      </div>

                      {/* 命中的规则：可点击直接打开编辑器（ruleIds[i] 与 ruleNames[i] 一一对应）。
                          规则已删除时 ruleIds 仍在日志里，点击由 App 提示「已删除」，不会跳空页。 */}
                      {log.ruleNames.length > 0 && (
                        <div className="flex gap-1.5 flex-wrap">
                          {log.ruleNames.map((name, i) => {
                            const ruleId = log.ruleIds?.[i];
                            return ruleId && onOpenRule ? (
                              <button
                                key={ruleId}
                                className="tag tag-blue hover:brightness-95 cursor-pointer"
                                title="点击查看/编辑该规则"
                                onClick={(e) => { e.stopPropagation(); onOpenRule(ruleId); }}
                              >{name}</button>
                            ) : <span key={i} className="tag tag-blue">{name}</span>;
                          })}
                        </div>
                      )}

                      {/* Sign / diagnostic warnings */}
                      {log.warnings && log.warnings.length > 0 && (
                        <div className="text-xs text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800/50 p-2 rounded space-y-1">
                          {log.warnings.map((w, i) => (
                            <div key={i} className="flex gap-1.5">
                              <Icon name="alert-triangle" size={12} className="shrink-0 mt-0.5" />
                              <span className="leading-relaxed">{w}</span>
                            </div>
                          ))}
                        </div>
                      )}

                      {/* Request diff —— 与响应共用 reqStrings，保证 body 展开口径一致 */}
                      {(() => { const rq = reqStrings(log); return renderDiff('请求', rq.orig, rq.mod, sc); })()}

                      {/* 响应：有改写时做前后 diff；仅改请求（或纯观察）时也要展示接口实际响应 */}
                      {log.originalResponse && (() => {
                        const rs = respStrings(log);
                        const reconciled = !!(log.modifiedResponse &&
                          reconcileRespTransportHeaders(log.originalResponse.headers, log.modifiedResponse.headers).reconciled);
                        const note = reconciled ? (
                          <div className="text-[11px] text-gray-400 dark:text-gray-500 leading-relaxed px-0.5">
                            ⓘ content-encoding / content-length 由扩展解码并重建响应时自动规整，非规则改动；页面实际收到的是解码后内容。
                          </div>
                        ) : undefined;
                        return log.modifiedResponse
                          ? renderDiff('响应', rs.orig as string, rs.mod as string, sc, note)
                          : renderSingle('响应', rs.orig as string, sc);
                      })()}

                      {log.cancelled && (
                        <div className="text-xs text-red-500 bg-red-50 dark:bg-red-900/20 p-2 rounded">
                          请求已被拦截，返回 403 Blocked
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {urlTooltip && createPortal(
        <div className="url-tooltip fixed z-50 px-2 py-1 rounded text-[11px] leading-relaxed font-mono break-all shadow-lg pointer-events-none" style={{ left: urlTooltip.left, top: urlTooltip.top, bottom: urlTooltip.bottom, maxWidth: urlTooltip.maxWidth, width: 'max-content', display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: urlTooltip.lines, overflow: 'hidden' }}>
          {urlTooltip.url}
        </div>,
        document.body,
      )}

      {/* Bottom bar：条数 + 有筛选时的「重置筛选」；右侧保持原有显示开关与清空按钮 */}
      <div className="flex items-center justify-between px-3 py-2 border-t border-gray-100 dark:border-slate-700 bg-gray-50 dark:bg-slate-900 shrink-0">
        <div className="flex items-center gap-2 min-w-0 text-xs text-gray-400">
          <span className="shrink-0">
            {activeFilterCount > 0
              ? <><span className="text-gray-600 dark:text-slate-300 font-medium">{filtered.length}</span> / {scopedLogs.length} 条</>
              : <>{filtered.length} 条记录</>}
          </span>
          {activeFilterCount > 0 && (
            <button
              onClick={resetFilters}
              className="shrink-0 hover:opacity-75"
              style={{ color: 'var(--accent-fg)', textDecoration: 'underline', textUnderlineOffset: 2 }}
            >重置筛选</button>
          )}
          {anyBodyTruncated && (
            <span className="shrink-0 text-amber-600 dark:text-amber-400" title={`单条 body 超过 ${BODY_SEARCH_MAX_CHARS / 1024}KB 时只搜索前 ${BODY_SEARCH_MAX_CHARS / 1024}KB`}>
              · 部分超大 body 未搜索
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          {logScope === 'observed' && <button onClick={() => { setShowResourceType(v => { const next = !v; chrome.storage.local.set({ showNetworkResourceType: next }); if (!next) setFilterResourceType(''); return next; }); }} className={`btn-ghost p-1 ${showResourceType ? 'text-primary-600 bg-primary-50 dark:bg-primary-900/30' : ''}`} data-tip={showResourceType ? '隐藏请求类型' : '显示请求类型'} aria-label={showResourceType ? '隐藏请求类型与筛选' : '显示请求类型与筛选'}>
            <Icon name="tag" size={16} />
          </button>}
          <button onClick={() => setShowTime(v => !v)} className={`btn-ghost p-1 ${showTime ? 'text-primary-600 bg-primary-50 dark:bg-primary-900/30' : ''}`} data-tip={showTime ? '隐藏时间' : '显示时间'} aria-label={showTime ? '隐藏请求时间' : '显示请求时间'}>
            <Icon name="clock-3" size={16} />
          </button>
          <button onClick={clearLogs} className="btn-danger py-1 px-2 text-xs" aria-label={`清空${logScope === 'observed' ? '观察' : '规则'}日志`}>
            <Icon name="trash-2" size={14} /> 清空
          </button>
        </div>
      </div>
    </div>
  );
}

function formatHeaders(headers: Record<string, string>): string {
  return Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join('\n');
}

// content-encoding / content-length：扩展解码并重建响应时会按解码后内容自动剥离（见 interceptor.js
// deleteHeaderCI），这属传输层规整、并非规则改动。若原样进 diff，会在响应「原始」列冒出两条假的
// 红色「已删除」行，误导为"响应被改"。此处把「原始有、修改后被剥离」的传输头按原值补回修改后快照，
// 使其在比较 / 渲染 / 复制中两侧一致、不高亮；是否发生过规整单独返回，供渲染层加脚注说明。
const TRANSPORT_HEADERS = new Set(['content-encoding', 'content-length']);
function reconcileRespTransportHeaders(
  orig: Record<string, string>,
  mod: Record<string, string>,
): { headers: Record<string, string>; reconciled: boolean } {
  const modKeysLower = new Set(Object.keys(mod).map((k) => k.toLowerCase()));
  const out: Record<string, string> = { ...mod };
  let reconciled = false;
  for (const k of Object.keys(orig)) {
    const lk = k.toLowerCase();
    if (TRANSPORT_HEADERS.has(lk) && !modKeysLower.has(lk)) {
      out[k] = orig[k];
      reconciled = true;
    }
  }
  return { headers: out, reconciled };
}

// formatBody=false 用于「复制全部信息」：粘出去是要复现的，必须与真实字节一致。
function reqStrings(log: InterceptedRequest, formatBody = true) {
  const body = (s: string | undefined) => (formatBody ? formatJsonForDisplay(s).text : (s ?? ''));
  const ob = body(log.originalRequest.body);
  const mb = body(log.modifiedRequest.body);
  return {
    orig: `${log.method} ${log.url}\n${formatHeaders(log.originalRequest.headers)}${ob ? '\n\n' + ob : ''}`,
    mod: `${log.method} ${log.modifiedRequest.url}\n${formatHeaders(log.modifiedRequest.headers)}${mb ? '\n\n' + mb : ''}`,
  };
}
function respStrings(log: InterceptedRequest, formatBody = true) {
  const modHeaders = log.originalResponse && log.modifiedResponse
    ? reconcileRespTransportHeaders(log.originalResponse.headers, log.modifiedResponse.headers).headers
    : log.modifiedResponse?.headers;
  const body = (s: string | undefined) => (formatBody ? formatJsonForDisplay(s).text : (s ?? ''));
  return {
    orig: log.originalResponse ? `${log.originalResponse.status} ${log.originalResponse.statusText}\n${formatHeaders(log.originalResponse.headers)}\n\n${body(log.originalResponse.body)}` : null,
    mod: log.modifiedResponse ? `${log.modifiedResponse.status} ${log.modifiedResponse.statusText}\n${formatHeaders(modHeaders as Record<string, string>)}\n\n${body(log.modifiedResponse.body)}` : null,
  };
}
// 展开详情内按 DOM 渲染顺序枚举可搜索文本段（changed diff 按行拆分，其余整段），供全局命中计数
function collectSearchPieces(log: InterceptedRequest): string[] {
  const pieces: string[] = [];
  const rq = reqStrings(log);
  if (rq.orig !== rq.mod) pieces.push(...rq.orig.split('\n'), ...rq.mod.split('\n'));
  else pieces.push(rq.orig);
  const rs = respStrings(log);
  if (rs.orig != null) {
    if (rs.mod != null && rs.orig !== rs.mod) pieces.push(...rs.orig.split('\n'), ...rs.mod.split('\n'));
    else pieces.push(rs.orig);
  }
  return pieces;
}
