// 请求头的文本互转，以及「不该手动带」的头名单。
//
// 场景：把一条捕获的请求带进 API 测试器时，原始请求头里有若干由浏览器/扩展
// 自动管理的头，硬塞进去会报错或引发诡异行为（比如 content-length 与实际体长不符）。

/** 由浏览器或扩展托管、不应手动设置的头（小写比较）。 */
export const MANAGED_HEADERS = new Set([
  'content-length',
  'host',
  'connection',
  'upgrade-insecure-requests',
  'sec-fetch-site',
  'sec-fetch-mode',
  'sec-fetch-dest',
  'sec-fetch-user',
]);

/**
 * 把请求头对象转成「每行一个 Key: Value」的文本，供 textarea 编辑。
 * 默认剔除托管头——用户看到它们只会困惑（改了也没用）。
 */
export function headersToText(h: Record<string, string>, keepManaged = false): string {
  return Object.entries(h || {})
    .filter(([k]) => keepManaged || !MANAGED_HEADERS.has(k.toLowerCase()))
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n');
}

/** 文本转请求头对象。忽略空行与不含冒号的行。 */
export function textToHeaders(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of (text || '').split('\n')) {
    const i = line.indexOf(':');
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}
