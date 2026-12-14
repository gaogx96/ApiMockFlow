import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
// 石墨薄雾字体：Hanken Grotesk（界面）+ Space Mono（URL/代码）。
// 本地 woff2 打包进 dist，满足扩展 CSP（不走 CDN）。
// 只引 latin 子集（latin-*.css，而非 400.css）：后者的入口会把 latin-ext 与 vietnamese
// 一并打进产物（每种还带 woff + woff2 两套），约 30 个文件 / 330 KB，而本界面中文走
// PingFang SC / Microsoft YaHei 回退，这两种子集一个字形都用不到。非拉丁字符（含中文、
// 少见的带变音符拉丁字母）会按 glyph 回退到系统字体，视觉上与现在一致。
import '@fontsource/hanken-grotesk/latin-400.css';
import '@fontsource/hanken-grotesk/latin-500.css';
import '@fontsource/hanken-grotesk/latin-600.css';
import '@fontsource/space-mono/latin-400.css';
import '@fontsource/space-mono/latin-700.css';
import '../styles/global.css';

// 独立窗口模式（?window=1）：让 body 填满窗口，覆盖 popup 的固定尺寸。
// 同步执行（早于 React 渲染），避免 640px → 满宽的布局闪烁。
if (new URLSearchParams(location.search).get('window') === '1') {
  document.body.classList.add('panel-window');
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
