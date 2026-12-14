// 输入法（IME）安全的 Enter 判定 —— 中文/日文/韩文输入时，用 Enter 选定候选词的那一下
// 同样会触发 keydown(key === 'Enter')。若不拦截，用户拼音还没上屏就被拿去提交/重命名，
// 表现为「分组名被截断成拼音前缀」「搜索框一按回车就跳到下一个匹配」。
//
// 判据必须两条都留（Modern Web Guidance · ime-safe-enter-submit）：
//   - isComposing 为真：组合进行中，最直接的一条。
//   - keyCode === 229：部分浏览器（Safari / WebKit bug 165004）会把 compositionend 先派发给
//     脚本、再派发确认用的 Enter keydown，此时 isComposing 已被重置为 false，只靠它挡不住。
//     229 是 VK_PROCESSKEY，IME 组合期间的 keydown 都会带这个码。
//
// 兼容 React 合成事件与原生事件：传入合成事件时取其 nativeEvent。
type KeyEventLike = {
  isComposing?: boolean;
  keyCode?: number;
  nativeEvent?: { isComposing?: boolean; keyCode?: number } | null;
};

export function isImeComposing(e: KeyEventLike): boolean {
  const src = e.nativeEvent ?? e;
  if (!src) return false;
  return src.isComposing === true || src.keyCode === 229;
}
