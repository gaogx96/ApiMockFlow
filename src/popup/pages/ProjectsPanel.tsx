import { useState, useEffect, useCallback, useRef } from 'react';
import Icon from '../components/Icon';
import { InterceptedRequest } from '../../shared/types';
import {
  Project, ProjectStep, PROJECTS_STORAGE_KEY, createProject, stepFromLog, stepFingerprint,
} from '../../shared/project-types';
import { exportProject, type ExportResult } from '../../shared/project-export';
import { parseProjectImport, restoreSecretsFromLocal } from '../../shared/project-import';
import { scanProject, type RedactionCandidate } from '../../shared/sanitize';
import { showConfirm, showToast } from '../../shared/toast';
import { kickCompositorPresent } from '../compositor';

/**
 * 项目（Projects）：把若干条日志里的请求快照按顺序组织成项目，用于导出给
 * Postman / ApiFox / Claude Code 生成自动化脚本。
 *
 * 本文件挂在 ApiTester 的「项目」子页签下（见 ApiTester.tsx）。
 * 交互：项目列表 → 点进项目 → 步骤列表（可重排/删除）+ 「从日志添加」+ 「导出」。
 * 数据存 chrome.storage.local，键 apiProjects（项目数通常很少，不需要 IDB）。
 */

const STORAGE_KEY = PROJECTS_STORAGE_KEY;

const loadProjects = (): Promise<Project[]> =>
  new Promise((resolve) => {
    chrome.storage.local.get(STORAGE_KEY, (res) => {
      const list = res?.[STORAGE_KEY];
      resolve(Array.isArray(list) ? (list as Project[]) : []);
    });
  });

const saveProjects = (projects: Project[]): Promise<void> =>
  new Promise((resolve) => {
    chrome.storage.local.set({ [STORAGE_KEY]: projects }, () => resolve());
  });

const fmtTime = (ts: number) => {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

function downloadText(filename: string, text: string, mime: string) {
  const blob = new Blob([text], { type: mime });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

function safeFileBase(name: string): string {
  return (name || 'project').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 60);
}

export default function ProjectsPanel() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [creating, setCreating] = useState(false);
  // 日志选择器
  const [pickerOpen, setPickerOpen] = useState(false);
  const [logs, setLogs] = useState<InterceptedRequest[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [logSearch, setLogSearch] = useState('');
  const [logsLoading, setLogsLoading] = useState(false);
  // 导出流程状态：candidates=预选阶段的候选字段；result=确认后生成的导出结果
  const [exportDialog, setExportDialog] = useState<{
    project: Project;
    candidates: RedactionCandidate[];
    selected: Set<string> | null; // null 表示尚未确认（初始化为全选）
    result: ExportResult | null;
  } | null>(null);

  const download = (file: 'postman' | 'md' | 'raw') => {
    if (!exportDialog?.result) return;
    const { project, result } = exportDialog;
    const base = safeFileBase(project.name);
    if (file === 'postman') {
      downloadText(`${base}.postman.json`, JSON.stringify(result.postman, null, 2), 'application/json');
    } else if (file === 'md') {
      downloadText(`${base}.md`, result.markdown, 'text/markdown');
    } else {
      downloadText(`${base}.raw.json`, JSON.stringify(result.raw, null, 2), 'application/json');
    }
  };
  const hydrated = useRef(false);

  // 初始加载 + 存储变更同步
  useEffect(() => {
    loadProjects().then((l) => { setProjects(l); hydrated.current = true; });
    const onChanged = (changes: { [k: string]: chrome.storage.StorageChange }, area: string) => {
      if (area === 'local' && changes[STORAGE_KEY]) {
        const v = changes[STORAGE_KEY].newValue;
        setProjects(Array.isArray(v) ? v : []);
      }
    };
    chrome.storage.onChanged.addListener(onChanged);
    return () => chrome.storage.onChanged.removeListener(onChanged);
  }, []);

  // 状态先同步落地（立即重渲染），存储写入放后台：
  // 步骤里带完整请求/响应体快照，整份 projects 可能几十~几百 KB，await 写入完成
  // 会卡住后续的弹 toast / 关弹窗等操作，感知成「删除/重排卡顿」。
  // 写入串行化：连续操作（比如快速删两个）时 chrome.storage.set 是异步的，
  // 并发写可能乱序，后一次写入被前一次完成覆盖 → 加队列保证按调用顺序落盘。
  const writeQueue = useRef<Promise<void>>(Promise.resolve());
  const persist = useCallback((next: Project[]) => {
    setProjects(next);
    writeQueue.current = writeQueue.current.then(() => saveProjects(next)).catch(() => {});
  }, []);

  const active = activeId ? projects.find((p) => p.id === activeId) ?? null : null;

  // 弹窗「推迟呈现」兜底：弹窗被判遮挡/后台时合成器会节流出帧，已改好的 DOM
  // 要等数秒才上屏。这里任何弹窗或列表状态变化都踢一下合成器（详见 compositor.ts）。
  useEffect(() => { kickCompositorPresent(); }, [exportDialog, pickerOpen, creating, projects, activeId]);

  const createNew = () => {
    const name = newName.trim();
    if (!name) { showToast('请填写项目名称', 'warning'); return; }
    const p = createProject(name);
    persist([p, ...projects]);
    setNewName('');
    setCreating(false);
    setActiveId(p.id);
    showToast(`已创建项目「${p.name}」`, 'success');
  };

  const deleteProject = async (p: Project) => {
    // showConfirm 是同步往 body 挂 DOM 的，挂完立刻踢合成器，避免确认框延迟出现
    const confirmed = showConfirm(`删除项目「${p.name}」？其 ${p.steps.length} 个步骤会一并删除。`);
    kickCompositorPresent();
    if (!await confirmed) return;
    persist(projects.filter((x) => x.id !== p.id));
    if (activeId === p.id) setActiveId(null);
    showToast('已删除项目', 'success');
  };

  const renameProject = (p: Project, name: string) => {
    const n = name.trim();
    if (!n || n === p.name) return;
    persist(projects.map((x) => (x.id === p.id ? { ...x, name: n, updatedAt: Date.now() } : x)));
  };

  // ---------- 导入 ----------
  // 支持两种文件：本工具导出的 .raw.json（按 project.id 合并回原项目、并用本地真实值
  // 还原占位符），以及 Postman Collection v2.1（新建项目）。
  const importFromFile = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.onchange = async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      let text: string;
      try { text = await file.text(); } catch { showToast('读取文件失败', 'error'); return; }
      const res = parseProjectImport(text);
      if (!res.ok || !res.project) {
        showToast(res.error || '导入失败', 'error');
        return;
      }
      const incoming = res.project;
      // 找本地可合并的项目：
      //   raw.json 按 project.id 匹配（导出时原样带回了 id）
      //   Postman 集合没有项目 id，按项目名匹配（导出时 info.name = 项目名）
      const local = res.source === 'raw'
        ? projects.find((p) => p.id === incoming.id)
        : projects.find((p) => p.name === incoming.name);
      let toSave = incoming;
      let replaceIndex = -1;
      if (local) {
        toSave = restoreSecretsFromLocal(incoming, local);
        // 合并：保留本地项目 id（否则下次再导又匹配不上），步骤用导入的（AI 可能改过）
        toSave = { ...toSave, id: local.id, createdAt: local.createdAt, updatedAt: Date.now() };
        replaceIndex = projects.findIndex((p) => p.id === local.id);
      }
      persist(replaceIndex >= 0
        ? projects.map((p, i) => (i === replaceIndex ? toSave : p))
        : [toSave, ...projects]);
      setActiveId(toSave.id);
      const w = res.warnings?.length ? `（${res.warnings.length} 条提示）` : '';
      showToast(
        local
          ? `已合并回项目「${toSave.name}」，共 ${toSave.steps.length} 步${w}`
          : `已导入项目「${toSave.name}」，共 ${toSave.steps.length} 步${w}`,
        res.warnings?.length ? 'warning' : 'success',
      );
    };
    input.click();
  };

  // ---------- 日志选择器 ----------
  const openPicker = () => {
    setPickerOpen(true);
    setPicked(new Set());
    setLogSearch('');
    setLogsLoading(true);
    chrome.runtime.sendMessage({ type: 'LOG_GET' }, (res: InterceptedRequest[] | undefined) => {
      setLogsLoading(false);
      setLogs(Array.isArray(res) ? res : []);
    });
  };

  // 可选的日志：排除 XHR/fetch 之外的资源类型（图片/脚本等对接口项目没意义）
  const pickableLogs = logs.filter((l) => {
    const t = l.resourceType || '';
    if (t && t !== 'xmlhttprequest' && t !== 'fetch') return false;
    if (logSearch && !l.url.toLowerCase().includes(logSearch.toLowerCase())) return false;
    return true;
  });

  const confirmPick = () => {
    if (!active) return;
    if (picked.size === 0) { showToast('请至少选择一条请求', 'warning'); return; }
    // 取的顺序：日志是 newest-first，按时间升序排（先发的在前），符合接口调用顺序
    const chosen = logs.filter((l) => picked.has(l.id)).sort((a, b) => a.timestamp - b.timestamp);
    const existingFps = new Set(active.steps.map(stepFingerprint));
    const added: ProjectStep[] = [];
    let dup = 0;
    for (const l of chosen) {
      const step = stepFromLog(l);
      const fp = stepFingerprint(step);
      if (existingFps.has(fp)) { dup++; continue; }
      existingFps.add(fp);
      added.push(step);
    }
    if (added.length === 0) {
      showToast(dup ? `所选 ${dup} 条请求都已在项目中` : '没有可添加的请求', 'warning');
      return;
    }
    const updated: Project = { ...active, steps: [...active.steps, ...added], updatedAt: Date.now() };
    persist(projects.map((p) => (p.id === active.id ? updated : p)));
    setPickerOpen(false);
    showToast(`已添加 ${added.length} 个步骤${dup ? `（跳过 ${dup} 条重复）` : ''}`, 'success');
  };

  // ---------- 步骤操作 ----------
  const removeStep = (idx: number) => {
    if (!active) return;
    const steps = active.steps.slice();
    steps.splice(idx, 1);
    persist(projects.map((p) => (p.id === active.id ? { ...p, steps, updatedAt: Date.now() } : p)));
  };

  const moveStep = (idx: number, dir: -1 | 1) => {
    if (!active) return;
    const j = idx + dir;
    if (j < 0 || j >= active.steps.length) return;
    const steps = active.steps.slice();
    [steps[idx], steps[j]] = [steps[j], steps[idx]];
    persist(projects.map((p) => (p.id === active.id ? { ...p, steps, updatedAt: Date.now() } : p)));
  };

  // 当前展开详情的步骤（同一时刻只展开一个）
  const [expandedStepId, setExpandedStepId] = useState<string | null>(null);

  // ---------- 导出 ----------
  // 两阶段：点「导出」先打开「脱敏预选」对话框（所有候选默认勾选）；
  // 用户确认后才生成导出结果并允许下载。未勾选的字段以原文导出。
  const doExport = (p: Project) => {
    if (p.steps.length === 0) { showToast('项目还没有步骤，先「从日志添加」', 'warning'); return; }
    setExportDialog({ project: p, candidates: scanProject(p), selected: null, result: null });
  };

  // 导出对话框的 JSX 提取为变量：列表页（导出按钮所在处）与详情页都会渲染它。
  // 之前只在详情页的 return 里渲染，导致在列表页点「导出」时 setExportDialog 有值、
  // 但界面根本不会出现对话框（看起来像点了没反应）。
  const exportDialogEl = exportDialog && (
    <ExportDialog
      project={exportDialog.project}
      candidates={exportDialog.candidates}
      selected={exportDialog.selected}
      result={exportDialog.result}
      onSelectedChange={(s) => setExportDialog((d) => (d ? { ...d, selected: s, result: null } : d))}
      onConfirm={() => {
        setExportDialog((d) => {
          if (!d) return d;
          // 未选集合（首次）默认全选；传空集合 = 都不脱敏
          const sel = d.selected ?? new Set(d.candidates.map((c) => c.id));
          return { ...d, selected: sel, result: exportProject(d.project, sel) };
        });
      }}
      onDownload={download}
      onClose={() => setExportDialog(null)}
    />
  );

  // ================= 渲染：项目列表 =================
  if (!active) {
    return (
      <>
      <div className="divide-y divide-gray-50 dark:divide-gray-700">
        <div className="flex items-center gap-1.5 px-2 py-1.5 border-b border-gray-100 dark:border-slate-700 bg-gray-50/60 dark:bg-slate-900">
          <span className="text-xs text-gray-500 dark:text-slate-400 flex-1" style={{ fontSize: 11 }}>
            把请求组织成项目，导出给 Postman / ApiFox / AI 生成自动化脚本
          </span>
          <button
            onClick={importFromFile}
            className="flex items-center gap-1 px-2 py-0.5 text-xs border border-gray-200 dark:border-slate-600 text-gray-600 dark:text-slate-300 rounded-md hover:bg-gray-100 dark:hover:bg-slate-700 shrink-0"
            style={{ fontSize: 11 }}
            title="导入本工具的 .raw.json 或 Postman 集合"
          >
            <Icon name="upload" size={12} /> 导入
          </button>
          <button
            onClick={() => setCreating(true)}
            className="flex items-center gap-1 px-2 py-0.5 text-xs border border-primary-300 text-primary-600 dark:border-primary-700 dark:text-primary-400 rounded-md hover:bg-primary-50 dark:hover:bg-primary-900/30 shrink-0"
            style={{ fontSize: 11 }}
          >
            <Icon name="plus" size={12} /> 新建项目
          </button>
        </div>

        {creating && (
          <div className="px-2 py-1.5 flex items-center gap-1.5 bg-primary-50/60 dark:bg-primary-900/10">
            <input
              autoFocus
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) createNew();
                if (e.key === 'Escape') { setCreating(false); setNewName(''); }
              }}
              placeholder="项目名称，如「订单流程」"
              className="form-input flex-1 text-xs"
              style={{ padding: '3px 6px', fontSize: 11 }}
            />
            <button onClick={createNew} className="btn-primary py-1 px-2 text-xs">创建</button>
            <button onClick={() => { setCreating(false); setNewName(''); }} className="btn-ghost p-1 text-xs">取消</button>
          </div>
        )}

        {projects.length === 0 ? (
          <div className="empty-state" style={{ padding: '24px 16px' }}>
            <Icon name="folder-input" size={24} className="text-gray-300 mx-auto" />
            <div className="title" style={{ fontSize: 12 }}>暂无项目</div>
            <div className="desc" style={{ fontSize: 11 }}>点「新建项目」开始</div>
          </div>
        ) : (
          projects.map((p) => (
            <div
              key={p.id}
              className="flex items-center gap-1.5 px-2 py-1.5 cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-800 group"
              onClick={() => setActiveId(p.id)}
            >
              <Icon name="folder-input" size={14} className="text-gray-400 shrink-0" />
              <span className="text-xs flex-1 truncate" style={{ fontSize: 11 }}>{p.name}</span>
              <span className="text-[10px] text-gray-400 shrink-0">{p.steps.length} 步</span>
              <span className="text-[10px] text-gray-300 shrink-0">{fmtTime(p.updatedAt)}</span>
              <button
                onClick={(e) => { e.stopPropagation(); doExport(p); }}
                className="btn-ghost p-0.5 opacity-0 group-hover:opacity-100 transition-opacity"
                aria-label="导出项目"
                data-tip="导出"
              >
                <Icon name="download" size={12} />
              </button>
              <button
                onClick={(e) => { e.stopPropagation(); deleteProject(p); }}
                className="btn-ghost p-0.5 opacity-0 group-hover:opacity-100 transition-opacity"
                aria-label="删除项目"
                data-tip="删除项目"
              >
                <Icon name="trash-2" size={12} />
              </button>
            </div>
          ))
        )}
      </div>
      {exportDialogEl}
      </>
    );
  }

  // ================= 渲染：项目详情 =================
  return (
    <div className="flex flex-col">
      {/* 头部：返回 + 项目名 + 添加 + 导出 */}
      <div className="flex items-center gap-1.5 px-2 py-1.5 border-b border-gray-100 dark:border-slate-700 bg-gray-50/60 dark:bg-slate-900">
        <button onClick={() => setActiveId(null)} className="btn-ghost p-0.5" aria-label="返回项目列表" data-tip="返回">
          <Icon name="chevron-left" size={14} />
        </button>
        <input
          key={active.id}
          defaultValue={active.name}
          onBlur={(e) => renameProject(active, e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur();
            if (e.key === 'Escape') { e.currentTarget.value = active.name; e.currentTarget.blur(); }
          }}
          className="flex-1 min-w-0 text-xs font-medium bg-transparent border-b border-transparent focus:border-primary-400 outline-none"
          style={{ fontSize: 11.5 }}
          aria-label="项目名称"
        />
        <button onClick={openPicker} className="btn-primary py-1 px-2 text-xs flex items-center gap-1 shrink-0">
          <Icon name="plus" size={12} /> 从日志添加
        </button>
      </div>

      {/* 步骤列表：点行展开详情（请求头 / 请求体 / 响应样例），可查看真实 token 是否已还原 */}
      {active.steps.length === 0 ? (
        <div className="empty-state" style={{ padding: '24px 16px' }}>
          <Icon name="clipboard-list" size={24} className="text-gray-300 mx-auto" />
          <div className="title" style={{ fontSize: 12 }}>还没有步骤</div>
          <div className="desc" style={{ fontSize: 11 }}>点「从日志添加」选择请求</div>
        </div>
      ) : (
        <div className="divide-y divide-gray-50 dark:divide-gray-700">
          {active.steps.map((st, i) => {
            const expanded = expandedStepId === st.id;
            return (
              <div key={st.id}>
                <div
                  className="flex items-center gap-1.5 px-2 py-1.5 group hover:bg-gray-50 dark:hover:bg-gray-800 cursor-pointer"
                  onClick={() => setExpandedStepId(expanded ? null : st.id)}
                >
                  <Icon name={expanded ? 'chevron-down' : 'chevron-right'} size={12} className="text-gray-400 shrink-0" />
                  <span className="text-[10px] text-gray-400 font-mono w-4 text-right shrink-0">{i + 1}</span>
                  <span className={`method-badge method-${st.method}`} style={{ fontSize: 9 }}>{st.method}</span>
                  <span className="text-xs text-gray-600 dark:text-slate-300 truncate flex-1 font-mono" style={{ fontSize: 10.5 }} title={st.url}>
                    {st.url}
                  </span>
                  {st.sampleResponse && (
                    <span className={`text-[10px] font-mono shrink-0 ${st.sampleResponse.status < 300 ? 'text-green-600' : st.sampleResponse.status < 400 ? 'text-amber-600' : 'text-red-500'}`}>
                      {st.sampleResponse.status}
                    </span>
                  )}
                  <div className="flex items-center gap-0 shrink-0 opacity-0 group-hover:opacity-100 transition-opacity" onClick={(e) => e.stopPropagation()}>
                    <button onClick={() => moveStep(i, -1)} disabled={i === 0} className="btn-ghost p-0.5 disabled:opacity-30" aria-label="上移" data-tip="上移">
                      <Icon name="chevron-up" size={12} />
                    </button>
                    <button onClick={() => moveStep(i, 1)} disabled={i === active.steps.length - 1} className="btn-ghost p-0.5 disabled:opacity-30" aria-label="下移" data-tip="下移">
                      <Icon name="chevron-down" size={12} />
                    </button>
                    <button onClick={() => removeStep(i)} className="btn-ghost p-0.5 text-gray-400 hover:text-red-500" aria-label="移除步骤" data-tip="移除">
                      <Icon name="x" size={12} />
                    </button>
                  </div>
                </div>
                {expanded && <StepDetail step={st} />}
              </div>
            );
          })}
        </div>
      )}

      {/* 日志选择器（模态） */}
      {pickerOpen && (
        <LogPicker
          logs={pickableLogs}
          loading={logsLoading}
          picked={picked}
          setPicked={setPicked}
          search={logSearch}
          setSearch={setLogSearch}
          onCancel={() => setPickerOpen(false)}
          onConfirm={confirmPick}
        />
      )}

      {/* 导出对话框：预选脱敏字段 → 确认 → 生成结果并可下载 */}
      {exportDialogEl}
    </div>
  );
}

// ===== 步骤详情（展开看请求头 / 请求体 / 响应样例） =====
// 导入后 / 从日志添加后，用户需要能核对步骤里到底存了什么（尤其占位符还原后的 token）。
function StepDetail({ step }: { step: ProjectStep }) {
  const [tab, setTab] = useState<'headers' | 'body' | 'response'>('headers');
  const pretty = (s: string | undefined) => {
    if (!s) return '';
    const t = s.trim();
    if (!t.startsWith('{') && !t.startsWith('[')) return s;
    try { return JSON.stringify(JSON.parse(t), null, 2); } catch { return s; }
  };
  const headers = Object.entries(step.headers || {}).filter(([k]) => !!k);
  const hasBody = !!step.body;

  const TabBtn = ({ k, label }: { k: typeof tab; label: string }) => (
    <button
      onClick={(e) => { e.stopPropagation(); setTab(k); }}
      className={`px-2 py-0.5 text-[10.5px] rounded ${tab === k ? 'bg-primary-50 text-primary-600 dark:bg-primary-900/30 dark:text-primary-400 font-medium' : 'text-gray-500 hover:bg-gray-100 dark:hover:bg-slate-700'}`}
    >{label}</button>
  );

  return (
    <div className="px-2 pb-2 pl-7 bg-gray-50/60 dark:bg-slate-900/50" onClick={(e) => e.stopPropagation()}>
      <div className="flex items-center gap-1 py-1.5">
        <TabBtn k="headers" label={`请求头 (${headers.length})`} />
        <TabBtn k="body" label="请求体" />
        <TabBtn k="response" label={step.sampleResponse ? `响应样例 (${step.sampleResponse.status})` : '响应样例'} />
      </div>
      {tab === 'headers' && (
        headers.length === 0
          ? <div className="text-[10.5px] text-gray-400 py-2">无请求头</div>
          : <div className="rounded border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-900 overflow-x-auto">
              {headers.map(([k, v]) => (
                <div key={k} className="flex gap-2 px-2 py-0.5 border-b border-gray-50 dark:border-slate-800 last:border-b-0 text-[10.5px] font-mono">
                  <span className="text-gray-500 shrink-0">{k}:</span>
                  <span className="text-gray-700 dark:text-slate-300 break-all">{v}</span>
                </div>
              ))}
            </div>
      )}
      {tab === 'body' && (
        hasBody
          ? <pre className="rounded border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-2 text-[10.5px] font-mono whitespace-pre-wrap break-all max-h-48 overflow-y-auto">{pretty(step.body)}</pre>
          : <div className="text-[10.5px] text-gray-400 py-2">无请求体</div>
      )}
      {tab === 'response' && (
        step.sampleResponse
          ? <div className="space-y-1">
              <div className="text-[10.5px] font-mono text-gray-500">{step.sampleResponse.status} {step.sampleResponse.statusText || ''}</div>
              <pre className="rounded border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-2 text-[10.5px] font-mono whitespace-pre-wrap break-all max-h-48 overflow-y-auto">{pretty(step.sampleResponse.body) || '（空）'}</pre>
            </div>
          : <div className="text-[10.5px] text-gray-400 py-2">无响应样例</div>
      )}
    </div>
  );
}

// ===== 日志选择器（简单模态） =====
function LogPicker({ logs, loading, picked, setPicked, search, setSearch, onCancel, onConfirm }: {
  logs: InterceptedRequest[];
  loading: boolean;
  picked: Set<string>;
  setPicked: (s: Set<string>) => void;
  search: string;
  setSearch: (s: string) => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const toggle = (id: string) => {
    const next = new Set(picked);
    if (next.has(id)) next.delete(id); else next.add(id);
    setPicked(next);
  };
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3" style={{ background: 'rgba(0,0,0,.45)' }}
      onMouseDown={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <div className="flex flex-col rounded-lg overflow-hidden shadow-xl"
        style={{ width: 520, maxHeight: '80vh', background: 'var(--surface)', border: '1px solid var(--border)' }}>
        <div className="flex items-center gap-2 px-3 py-2 border-b border-gray-100 dark:border-slate-700">
          <Icon name="clipboard-list" size={14} />
          <span className="text-xs font-medium">从日志选择请求</span>
          <span className="text-[10px] text-gray-400">（按时间升序加入）</span>
          <button onClick={onCancel} className="btn-ghost p-1 ml-auto" aria-label="关闭"><Icon name="x" size={14} /></button>
        </div>
        <div className="px-3 py-1.5 border-b border-gray-100 dark:border-slate-700">
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索 URL…"
            className="form-input w-full text-xs"
            style={{ padding: '3px 6px', fontSize: 11 }}
          />
        </div>
        <div className="flex-1 overflow-y-auto">
          {loading ? (
            <div className="p-4 text-center text-xs text-gray-400">读取日志中…</div>
          ) : logs.length === 0 ? (
            <div className="p-4 text-center text-xs text-gray-400">没有可选的 XHR/fetch 请求</div>
          ) : logs.map((l) => (
            <label key={l.id} className="flex items-center gap-2 px-3 py-1.5 border-b border-gray-50 dark:border-slate-800 cursor-pointer hover:bg-gray-50 dark:hover:bg-slate-800">
              <input type="checkbox" checked={picked.has(l.id)} onChange={() => toggle(l.id)} className="w-3 h-3 shrink-0" />
              <span className={`method-badge method-${l.method}`} style={{ fontSize: 9 }}>{l.method}</span>
              <span className="text-[11px] font-mono text-gray-600 dark:text-slate-300 truncate flex-1">{l.url}</span>
              {(l.originalResponse || l.modifiedResponse) && (
                <span className="text-[10px] font-mono text-gray-400 shrink-0">
                  {(l.modifiedResponse ?? l.originalResponse)!.status}
                </span>
              )}
            </label>
          ))}
        </div>
        <div className="flex items-center gap-2 px-3 py-2 border-t border-gray-100 dark:border-slate-700">
          <span className="text-[11px] text-gray-500">已选 {picked.size} 条</span>
          <button onClick={onCancel} className="btn-secondary py-1 px-2 text-xs ml-auto">取消</button>
          <button onClick={onConfirm} className="btn-primary py-1 px-2 text-xs">添加到项目</button>
        </div>
      </div>
    </div>
  );
}

// ===== 导出对话框（两阶段：预选脱敏字段 → 确认导出） =====
const WHERE_LABEL: Record<string, string> = {
  'header': '请求头',
  'query': 'URL 参数',
  'body': '请求体',
  'response-header': '响应头',
  'response-body': '响应体',
};

/** 把路径里的数组下标抹平成 []，用于把「同一字段在多条数组元素里重复出现」归成一行。
 *  例：data[0].list[0].ossTemplateId 与 data[0].list[3].ossTemplateId → 同一个组。 */
function canonicalPath(path: string): string {
  return path.replace(/\[\d+\]/g, '[]');
}

/** 取路径最后一段字段名（展示用）。`data[0].list[0].ossTemplateId` → `ossTemplateId` */
function leafKey(c: RedactionCandidate): string {
  const seg = c.path.split('.').pop() || c.key;
  return seg.replace(/\[\d+\]/g, '').replace(/^.*\[/, '') || c.key;
}

interface CandidateGroup {
  /** 组 key：stepId|where|规范化路径 */
  key: string;
  stepId: string;
  stepName: string;
  where: RedactionCandidate['where'];
  /** 展示字段名 */
  name: string;
  /** 规范化路径（列宽不够时 tooltip 看完整） */
  path: string;
  reason: RedactionCandidate['reason'];
  preview: string;
  placeholder: string;
  ids: string[];
}

function groupCandidates(candidates: RedactionCandidate[]): CandidateGroup[] {
  const map = new Map<string, CandidateGroup>();
  for (const c of candidates) {
    const cp = canonicalPath(c.path);
    const gk = `${c.stepId}|${c.where}|${cp}`;
    const existing = map.get(gk);
    if (existing) {
      existing.ids.push(c.id);
    } else {
      map.set(gk, {
        key: gk,
        stepId: c.stepId,
        stepName: c.stepName,
        where: c.where,
        name: leafKey(c),
        path: cp,
        reason: c.reason,
        preview: c.preview,
        placeholder: c.placeholder,
        ids: [c.id],
      });
    }
  }
  return [...map.values()];
}

function ExportDialog({ project, candidates, selected, result, onSelectedChange, onConfirm, onDownload, onClose }: {
  project: Project;
  candidates: RedactionCandidate[];
  selected: Set<string> | null;
  result: ExportResult | null;
  onSelectedChange: (s: Set<string>) => void;
  onConfirm: () => void;
  onDownload: (file: 'postman' | 'md' | 'raw') => void;
  onClose: () => void;
}) {
  // 未确认前用全选（首帧用户还没改动）来渲染勾选状态
  const checked: Set<string> = selected ?? new Set(candidates.map((c) => c.id));
  const checkedCount = candidates.filter((c) => checked.has(c.id)).length;

  // 按步骤分组（用 stepId 分组，避免两个步骤同名时撞到一起），
  // 组内按「规范化路径」折叠重复项（数组里同一字段出现 N 次 → 一行 ×N）。
  const groupsByStep = new Map<string, { stepName: string; groups: CandidateGroup[] }>();
  for (const g of groupCandidates(candidates)) {
    if (!groupsByStep.has(g.stepId)) groupsByStep.set(g.stepId, { stepName: g.stepName, groups: [] });
    groupsByStep.get(g.stepId)!.groups.push(g);
  }

  const isGroupOn = (g: CandidateGroup) => g.ids.some((id) => checked.has(id));
  const toggleGroup = (g: CandidateGroup) => {
    const next = new Set(checked);
    const on = isGroupOn(g);
    for (const id of g.ids) { if (on) next.delete(id); else next.add(id); }
    onSelectedChange(next);
  };
  const setAll = (on: boolean) => {
    onSelectedChange(on ? new Set(candidates.map((c) => c.id)) : new Set());
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3" style={{ background: 'rgba(0,0,0,.45)' }}
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="flex flex-col rounded-lg overflow-hidden shadow-xl"
        style={{ width: 560, maxHeight: '86vh', background: 'var(--surface)', border: '1px solid var(--border)' }}>
        <div className="flex items-center gap-2 px-3 py-2 border-b border-gray-100 dark:border-slate-700">
          <Icon name="download" size={14} />
          <span className="text-xs font-medium">导出「{project.name}」</span>
          <button onClick={onClose} className="btn-ghost p-1 ml-auto" aria-label="关闭"><Icon name="x" size={14} /></button>
        </div>

        <div className="px-3 py-2.5 space-y-2 overflow-y-auto">
          {!result ? (
            <>
              {/* 阶段一：预选脱敏字段 */}
              <div className="text-[11px] text-gray-500 leading-relaxed">
                以下字段看起来像敏感信息，<b>勾选的会被替换成 <code>{'{{占位符}}'}</code></b>；
                不勾的按原文导出。确认无误后点「确认并生成」。
              </div>

              {candidates.length === 0 ? (
                <div className="p-2 rounded-md text-[11px] flex items-center gap-2"
                  style={{ background: 'var(--ok-bg)', color: 'var(--ok)' }}>
                  <Icon name="shield-check" size={13} className="shrink-0" />
                  未检测到需要脱敏的值，可直接导出。
                </div>
              ) : (
                <>
                  <div className="flex items-center gap-2 text-[11px]">
                    <span className="text-gray-500">已选 <b className="text-gray-700 dark:text-slate-200">{checkedCount}</b> / {candidates.length}</span>
                    <button onClick={() => setAll(true)} className="underline text-gray-500 hover:text-gray-700">全选</button>
                    <button onClick={() => setAll(false)} className="underline text-gray-500 hover:text-gray-700">全不选</button>
                    <span className="ml-auto text-[10px]"
                      style={{ color: checkedCount === candidates.length ? 'var(--ok)' : 'var(--warn-fg)' }}>
                      {checkedCount === candidates.length
                        ? '全部脱敏'
                        : checkedCount === 0
                          ? '将不脱敏，原文导出'
                          : `有 ${candidates.length - checkedCount} 处不脱敏`}
                    </span>
                  </div>

                  <div className="rounded border border-gray-200 dark:border-slate-700 overflow-hidden">
                    {[...groupsByStep.entries()].map(([stepId, { stepName, groups }]) => (
                      <div key={stepId}>
                        <div className="px-2 py-1 bg-gray-50 dark:bg-slate-900 border-b border-gray-100 dark:border-slate-700 text-[10.5px] text-gray-500 truncate">
                          {stepName}
                        </div>
                        {groups.map((g) => {
                          const on = isGroupOn(g);
                          const n = g.ids.length;
                          return (
                            <label key={g.key}
                              className="flex items-center gap-2 px-2 py-1 border-b border-gray-50 dark:border-slate-800 last:border-b-0 cursor-pointer hover:bg-gray-50 dark:hover:bg-slate-800/60"
                              title={`${g.path}\n${g.reason === 'value' ? '键名不敏感，但值形态像密钥' : '键名命中敏感规则'}`}>
                              <input type="checkbox" checked={on} onChange={() => toggleGroup(g)} className="w-3 h-3 shrink-0" />
                              <span className="text-[10px] text-gray-400 shrink-0 w-[52px]">{WHERE_LABEL[g.where] || g.where}</span>
                              <span className="flex-1 min-w-0">
                                <span className="text-[11px] font-mono font-medium text-gray-700 dark:text-slate-200">{g.name}</span>
                                {n > 1 && <span className="ml-1 text-[9.5px] text-gray-400">×{n}</span>}
                                <span className="block text-[9.5px] font-mono text-gray-400 truncate">{g.path}</span>
                              </span>
                              <span className="text-[10px] font-mono text-gray-400 shrink-0 max-w-[160px] truncate" title={g.preview}>
                                {on ? g.placeholder : g.preview}
                              </span>
                              {g.reason === 'value' && <span className="text-[9px] px-1 rounded bg-gray-100 dark:bg-slate-700 text-gray-500 shrink-0">值</span>}
                            </label>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                </>
              )}
            </>
          ) : (
            <>
              {/* 阶段二：已生成，展示结果与下载 */}
              <div className="flex items-center gap-2 p-2 rounded-md text-[11px]"
                style={{
                  background: result.redactions.length ? 'var(--warn-bg)' : 'var(--ok-bg)',
                  color: result.redactions.length ? 'var(--warn-fg)' : 'var(--ok)',
                }}>
                <Icon name={result.redactions.length ? 'alert-triangle' : 'shield-check'} size={13} className="shrink-0" />
                {result.redactions.length
                  ? <>已脱敏 {result.redactions.length} 处（替换为 <code>{'{{占位符}}'}</code>）。导出文件不含这些真实值。</>
                  : <>导出内容未包含需要脱敏的值。</>}
              </div>
              {result.redactions.length > 0 && (
                <div className="max-h-24 overflow-y-auto rounded border border-gray-200 dark:border-slate-700 p-2 text-[10.5px] font-mono space-y-0.5">
                  {result.redactions.map((r, i) => (
                    <div key={i} className="flex gap-2">
                      <span className="text-gray-400">{r.where}</span>
                      <span className="text-amber-600 dark:text-amber-400">{r.key}</span>
                    </div>
                  ))}
                </div>
              )}
              <div className="text-[11px] text-gray-500 leading-relaxed space-y-1">
                <div><b>Postman / ApiFox</b>：<code>.postman.json</code>（Collection v2.1）</div>
                <div><b>Claude Code / 人</b>：<code>.md</code>（请求 + 响应样例 + 变量说明）</div>
                <div><b>导回本工具</b>：<code>.raw.json</code></div>
              </div>
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5 px-3 py-2 border-t border-gray-100 dark:border-slate-700">
          {!result ? (
            <>
              <button onClick={onClose} className="btn-secondary py-1 px-2 text-xs">取消</button>
              <button onClick={onConfirm} className="btn-primary py-1 px-2 text-xs ml-auto">确认并生成</button>
            </>
          ) : (
            <>
              <button onClick={() => onDownload('postman')} className="btn-primary py-1 px-2 text-xs">下载 Postman JSON</button>
              <button onClick={() => onDownload('md')} className="btn-secondary py-1 px-2 text-xs">下载 Markdown</button>
              <button onClick={() => onDownload('raw')} className="btn-secondary py-1 px-2 text-xs">下载 raw.json</button>
              <button onClick={onClose} className="btn-ghost py-1 px-2 text-xs ml-auto">关闭</button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
