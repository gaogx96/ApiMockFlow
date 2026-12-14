import { useState, useEffect } from 'react';
import Icon from '@popup/components/Icon';
import { InterceptedRequest } from '@shared/types';
import { ApiRequest } from '@shared/api-types';
import { formatJsonForDisplay } from '@shared/json-format';
import { headersToText, textToHeaders } from '@shared/http-headers';

/**
 * 简易 API 测试器（DevTools 面板内）。
 *
 * 与弹窗里的完整 ApiTester 的区别：这里**只做一件事**——把一条已捕获的请求
 * 原样带过来（URL / 方法 / 头 / 体），用户改完点发送、看响应。
 * 没有多标签、历史、保存、cURL 导入、动态变量这些。需要那些就去弹窗。
 *
 * 请求实际由 background 的 API_TEST_REQUEST 发出（绕过 CORS，带浏览器 Cookie），
 * 与弹窗用的是同一条通道，行为一致。
 */
interface Props {
  log: InterceptedRequest;
}

const METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS'];

// headersToText / textToHeaders 来自 shared/http-headers（含托管头剔除规则）

export default function ApiTester({ log }: Props) {
  const [method, setMethod] = useState('GET');
  const [url, setUrl] = useState('');
  const [headersText, setHeadersText] = useState('');
  const [body, setBody] = useState('');
  const [sending, setSending] = useState(false);
  const [resp, setResp] = useState<{ status: number; statusText: string; headers: Record<string, string>; body: string; duration: number; size: number } | null>(null);
  const [err, setErr] = useState('');
  const [showRespHeaders, setShowRespHeaders] = useState(false);
  const [rawResp, setRawResp] = useState(false);

  // 从日志预填
  useEffect(() => {
    if (!log) return;
    // 优先用「修改后」的请求：用户多半是想重放经过规则改写的那一版。
    // 注意 originalRequest 没有 url 字段（原始 URL 就是 log.url），
    // 所以两个分支的取值方式不同，不能直接三元挑对象。
    const mod = log.modifiedRequest;
    const useMod = !!mod?.url;
    setMethod(log.method);
    setUrl(useMod ? mod!.url : log.url);
    setHeadersText(headersToText((useMod ? mod!.headers : log.originalRequest.headers) || {}));
    setBody((useMod ? mod!.body : log.originalRequest.body) || '');
    setResp(null);
    setErr('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [log.id]);

  const send = () => {
    if (!/^https?:\/\//i.test(url.trim())) { setErr('仅支持 http:// 和 https:// 的地址'); return; }
    setSending(true);
    setErr('');
    setResp(null);

    const payload: ApiRequest = {
      method,
      url: url.trim(),
      headers: textToHeaders(headersText),
      body: (method === 'GET' || method === 'HEAD') ? undefined : (body || undefined),
      bodyType: 'raw',
    };

    chrome.runtime.sendMessage({ type: 'API_TEST_REQUEST', payload: { ...payload, refreshCookie: true } }, (res: any) => {
      setSending(false);
      const e = chrome.runtime.lastError;
      if (e) { setErr(e.message || '发送失败'); return; }
      if (!res) { setErr('没有收到响应'); return; }
      if (res.error) { setErr(res.error); return; }
      setResp(res);
    });
  };

  const prettyBody = (() => {
    if (!resp?.body) return '';
    try { return JSON.stringify(JSON.parse(resp.body), null, 2); } catch { return resp.body; }
  })();

  return (
    <div className="apf-api">
      {/* 请求行 */}
      <div className="apf-api-row">
        <select
          className="apf-select"
          value={method}
          onChange={(e) => setMethod(e.target.value)}
          aria-label="请求方法"
        >
          {METHODS.map((m) => <option key={m} value={m}>{m}</option>)}
        </select>
        <input
          className="apf-api-url"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) send(); }}
          placeholder="https://…"
          spellCheck={false}
          aria-label="请求 URL"
        />
        <button className="apf-btn primary" onClick={send} disabled={sending}>
          {sending ? '发送中…' : '发送'}
        </button>
      </div>

      <div className="apf-api-cols">
        {/* 左：请求头 + 请求体 */}
        <div className="apf-api-col">
          <label className="apf-field">
            <span>请求头</span>
            <textarea
              value={headersText}
              onChange={(e) => setHeadersText(e.target.value)}
              rows={6}
              spellCheck={false}
              placeholder="Key: Value（每行一个）"
            />
          </label>
          {method !== 'GET' && method !== 'HEAD' && (
            <div className="apf-field">
              <span className="apf-field-head">
                请求体
                <button
                  type="button"
                  className="apf-mini-btn"
                  onClick={() => { const r = formatJsonForDisplay(body); if (r.formatted) setBody(r.text); }}
                  title="如果请求体是 JSON，格式化成缩进样式（不改值）"
                >{'{}'} 格式化</button>
              </span>
              <textarea
                value={body}
                onChange={(e) => setBody(e.target.value)}
                rows={8}
                spellCheck={false}
                placeholder="请求体"
              />
            </div>
          )}
        </div>

        {/* 右：响应 */}
        <div className="apf-api-col">
          {err && <div className="apf-err">{err}</div>}
          {!err && !resp && !sending && (
            <div className="apf-empty" style={{ padding: '30px 10px' }}>点「发送」查看响应</div>
          )}
          {resp && (
            <>
              <div className="apf-api-status">
                <span className={`apf-st s${String(resp.status)[0]}`}>{resp.status} {resp.statusText}</span>
                <span className="apf-api-meta">{resp.duration}ms · {(resp.size / 1024).toFixed(1)} kB</span>
                <button className="apf-api-toggle" onClick={() => setShowRespHeaders((v) => !v)}>
                  {showRespHeaders ? '收起响应头' : '响应头'}
                </button>
                {/* 响应体默认格式化；有些场景要看原始字节（如对接签名/调试压缩），可切回原文 */}
                <button className="apf-api-toggle" onClick={() => setRawResp((v) => !v)}>
                  {rawResp ? '格式化' : '原始'}
                </button>
              </div>
              {showRespHeaders && (
                <pre className="apf-api-pre small">{Object.entries(resp.headers).map(([k, v]) => `${k}: ${v}`).join('\n')}</pre>
              )}
              <pre className="apf-api-pre">{rawResp ? resp.body : prettyBody}</pre>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
