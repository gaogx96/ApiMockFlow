import { useState, useEffect } from 'react';
import Icon from '@popup/components/Icon';
import { InterceptedRequest, Rule, RuleGroup, MatchType } from '@shared/types';
import { generateId } from '@shared/constants';
import { formatJsonForDisplay } from '@shared/json-format';

/**
 * 从一条日志快速创建 Mock 规则。
 *
 * 预填策略（尽量少让用户敲键盘）：
 *   - 匹配方式默认「包含」，值取 URL 的 path（去掉 query）——比整个 URL 更稳，
 *     query 里的分页/时间戳变一下就不该失配。
 *   - 方法跟日志一致；日志是 GET 但用户要 mock 响应时也能改成 ALL。
 *   - 内容预填「原响应体」或「原请求体」，取决于用户选了改哪个。
 *
 * 写入走背景的 UPSERT_RULE，和弹窗规则页共用同一份存储——在这里建的规则，
 * 弹窗里能立刻看到、能编辑、能导出。
 */
interface Props {
  log: InterceptedRequest;
  onClose: () => void;
  onSaved: (rule: Rule) => void;
}

type Target = 'response' | 'request';

const METHODS = ['ALL', 'GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS'];

function pathOf(url: string): string {
  try {
    const u = new URL(url);
    return u.pathname + (u.search ? '' : ''); // 去掉 query：分页/时间戳变一下不该失配
  } catch {
    return url;
  }
}

export default function MockDialog({ log, onClose, onSaved }: Props) {
  const [name, setName] = useState('');
  const [matchValue, setMatchValue] = useState('');
  const [matchType, setMatchType] = useState<MatchType>('contains');
  const [method, setMethod] = useState('ALL');
  const [target, setTarget] = useState<Target>('response');
  const [body, setBody] = useState('');
  const [group, setGroup] = useState('default');
  const [groups, setGroups] = useState<RuleGroup[]>([]);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');

  // 初始化预填
  useEffect(() => {
    setName(`Mock ${log.method} ${pathOf(log.url).split('/').filter(Boolean).pop() || 'request'}`);
    setMatchValue(pathOf(log.url));
    setMethod(log.method);
    // 有响应体就默认改响应，否则改请求
    const hasResp = !!log.originalResponse?.body;
    setTarget(hasResp ? 'response' : 'request');
    setBody((hasResp ? log.originalResponse?.body : log.originalRequest.body) || '');
    // 拉分组，供选择
    chrome.runtime.sendMessage({ type: 'GET_STATE' }, (res: { groups?: RuleGroup[] } | undefined) => {
      if (chrome.runtime.lastError || !res?.groups) return;
      setGroups(res.groups);
      if (res.groups.length && !res.groups.some((g) => g.id === group)) setGroup(res.groups[0].id);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [log.id]);

  // 切换「改请求 / 改响应」时同步换内容
  const switchTarget = (t: Target) => {
    setTarget(t);
    setBody((t === 'response' ? log.originalResponse?.body : log.originalRequest.body) || '');
  };

  const save = () => {
    if (!matchValue.trim()) { setErr('匹配内容不能为空'); return; }
    if (!body.trim()) { setErr('内容不能为空'); return; }
    setSaving(true);
    setErr('');

    const now = Date.now();
    const rule: Rule = {
      id: generateId(),
      name: name.trim() || '未命名规则',
      groupId: group,
      enabled: true,
      createdAt: now,
      updatedAt: now,
      match: {
        url: matchValue.trim(),
        matchType,
        method: method === 'ALL' ? '' : method,
        resourceType: '',
      },
      actions: [{
        type: target === 'response' ? 'modifyResponseBody' : 'modifyRequestBody',
        operate: 'set',
        key: '',
        value: body,
      }],
    };

    chrome.runtime.sendMessage({ type: 'UPSERT_RULE', payload: rule }, (res: { success?: boolean; error?: string } | undefined) => {
      setSaving(false);
      const e = chrome.runtime.lastError;
      if (e) { setErr(e.message || '保存失败'); return; }
      if (!res?.success) { setErr(res?.error || '保存失败'); return; }
      onSaved(rule);
    });
  };

  return (
    <div className="apf-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="apf-dialog" role="dialog" aria-modal="true" aria-label="创建 Mock 规则">
        <div className="apf-dlg-head">
          <Icon name="plus" size={13} />
          创建 Mock 规则
          <span className="apf-dlg-sub">{log.method} {pathOf(log.url)}</span>
          <button className="apf-dlg-x" onClick={onClose} aria-label="关闭">
            <Icon name="x" size={14} />
          </button>
        </div>

        <div className="apf-dlg-body">
          <label className="apf-field">
            <span>规则名称</span>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="给这条规则起个名字" />
          </label>

          <div className="apf-row2">
            <label className="apf-field">
              <span>匹配方式</span>
              <select value={matchType} onChange={(e) => setMatchType(e.target.value as MatchType)}>
                <option value="contains">URL 包含</option>
                <option value="exact">URL 完全相同</option>
                <option value="regex">URL 正则</option>
                <option value="domain">域名</option>
              </select>
            </label>
            <label className="apf-field">
              <span>请求方法</span>
              <select value={method} onChange={(e) => setMethod(e.target.value)}>
                {METHODS.map((m) => <option key={m} value={m}>{m === 'ALL' ? '全部方法' : m}</option>)}
              </select>
            </label>
          </div>

          <label className="apf-field">
            <span>匹配内容</span>
            <input value={matchValue} onChange={(e) => setMatchValue(e.target.value)} spellCheck={false} />
          </label>

          <div className="apf-field">
            <span>改什么</span>
            <div className="apf-seg" role="radiogroup">
              <button
                role="radio" aria-checked={target === 'request'}
                className={target === 'request' ? 'on' : ''}
                onClick={() => switchTarget('request')}
              >修改请求体</button>
              <button
                role="radio" aria-checked={target === 'response'}
                className={target === 'response' ? 'on' : ''}
                onClick={() => switchTarget('response')}
                disabled={!log.originalResponse}
              >修改响应体{!log.originalResponse && '（无响应）'}</button>
            </div>
          </div>

          <div className="apf-field">
            <span className="apf-field-head">
              内容（整体替换）
              <button
                type="button"
                className="apf-mini-btn"
                onClick={() => { const r = formatJsonForDisplay(body); if (r.formatted) setBody(r.text); }}
                title="如果内容是 JSON，格式化成缩进样式（不改值）"
              >{'{}'} 格式化</button>
            </span>
            <textarea
              value={body}
              onChange={(e) => setBody(e.target.value)}
              spellCheck={false}
              rows={8}
            />
          </div>

          {groups.length > 1 && (
            <label className="apf-field">
              <span>分组</span>
              <select value={group} onChange={(e) => setGroup(e.target.value)}>
                {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
              </select>
            </label>
          )}

          {err && <div className="apf-dlg-err">{err}</div>}

          <div className="apf-hint">
            已预填 URL、方法、原始内容。保存后<b>立即生效</b>，页面刷新即可验证；
            规则会写进完整规则列表，弹窗里也能看到和编辑。
          </div>
        </div>

        <div className="apf-dlg-foot">
          <button className="apf-btn" onClick={onClose}>取消</button>
          <button className="apf-btn primary" onClick={save} disabled={saving}>
            {saving ? '保存中…' : '保存并启用'}
          </button>
        </div>
      </div>
    </div>
  );
}
