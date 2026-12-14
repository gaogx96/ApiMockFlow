import React from 'react';
import ReactDOM from 'react-dom/client';
import DevToolsPanel from './DevToolsPanel';

// 样式不放这里 import：public/devtoolsPanel.css 由 public/devtools-panel.html 直接 <link> 引用。
// 绕开 vite 多入口下 CSS 产物命名的不确定性（TS 入口的 CSS 与 assetFileNames 配合容易出错）。
//
// 文件名注意：Windows 文件系统不区分大小写，panel.tsx 与 Panel.tsx 是同一个文件，
// 二者共存会互相覆盖。故组件文件叫 DevToolsPanel.tsx、入口叫 panel.tsx，名字不撞。
ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <DevToolsPanel />
  </React.StrictMode>
);
