import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve, dirname } from 'path';
import { existsSync, renameSync, rmdirSync, readFileSync, readdirSync } from 'fs';

export default defineConfig({
  plugins: [react(), {
    name: 'move-html',
    writeBundle() {
      // 把 HTML 从 outDir 的子路径搬到根目录，与 manifest 引用的路径对齐。
      // 各入口源文件都在 src/<dir>/index.html，构建产物在 dist/src/<dir>/index.html，
      // 而 manifest 里写的是 dist 根下的文件名（popup.html / devtools.html / devtools-panel.html）。
      // 搬完顺手清掉空目录，避免 dist 里残留 src/ 壳子。
      const moves: Array<[string, string]> = [
        ['src/popup/index.html', 'popup.html'],
        ['src/devtools/devtools.html', 'devtools.html'],
      ];
      for (const [from, to] of moves) {
        const src = resolve(__dirname, 'dist', from);
        const dst = resolve(__dirname, 'dist', to);
        if (existsSync(src)) {
          renameSync(src, dst);
          try { rmdirSync(dirname(src)); } catch {}
        }
      }
      // 所有 HTML 搬完后，清理可能残留的 dist/src 空目录（自底向上）
      for (const d of ['dist/src/popup', 'dist/src/devtools', 'dist/src']) {
        try { rmdirSync(resolve(__dirname, d)); } catch {}
      }
      // 守卫：background.js / content.js 若含 ESM import/export，必须与 manifest 声明一致。
      // MV3 的 service worker 默认按【经典脚本】解析，一旦产物含 import 且 manifest 未声明
      // "type":"module"，Chrome 注册 SW 直接失败（Status 15 + Cannot use import statement
      // outside a module），且弹窗/拦截全部不可用——这类「构建产物与声明不匹配」必须构建期就炸。
      // 注意：压缩产物写作 `import{...}from"./chunks/..."`，import 后紧跟 `{`/`*`/引号而非空格，
      // 故用「行首或语句分隔后的 import/export 关键字 + 后随非标识符字符」判定，别只认 `import\s`。
      const manifest = JSON.parse(readFileSync(resolve(__dirname, 'public/manifest.json'), 'utf8'));
      const hasEsmSyntax = (file: string) => {
        const p = resolve(__dirname, 'dist', file);
        if (!existsSync(p)) return false;
        const code = readFileSync(p, 'utf8');
        return /(?:^|[;\n}])\s*(?:import|export)\s*(?:[{*"']|[A-Za-z_$])/.test(code);
      };
      if (hasEsmSyntax('background.js') && manifest.background?.type !== 'module') {
        throw new Error('[build] dist/background.js 含 ESM import/export，但 manifest.background.type 不是 "module"（MV3 SW 会注册失败）');
      }
      if (hasEsmSyntax('content.js')) {
        throw new Error('[build] content script 产物含 ESM import/export —— content scripts 不支持模块语法，必须打成自包含脚本');
      }
      // 守卫：manifest 引用的每个页面文件都必须真实存在。devtools_page 路径写错时
      // Chrome 会直接拒绝加载整个扩展（不是只坏这一个功能），必须在构建期就发现。
      const required = [
        manifest.background?.service_worker,
        manifest.devtools_page,
        manifest.action?.default_popup,
      ].filter((f): f is string => typeof f === 'string');
      const missing = required.filter((f) => !existsSync(resolve(__dirname, 'dist', f)));
      if (missing.length) {
        throw new Error(`[build] manifest 引用了不存在的产物：${missing.join(', ')}`);
      }
      // 守卫：每个 HTML 入口都必须真的挂上了自己的脚本。
      // 面板 HTML 来自 public/（静态拷贝），其余两个来自 vite 的 HTML 入口构建。
      for (const [html, script] of [
        ['popup.html', 'popup.js'],
        ['devtools.html', 'devtools.js'],
        ['devtools-panel.html', 'devtoolsPanel.js'],
      ] as Array<[string, string]>) {
        const p = resolve(__dirname, 'dist', html);
        if (!existsSync(p)) continue;
        const code = readFileSync(p, 'utf8');
        if (!code.includes(script)) {
          const refs = [...code.matchAll(/src="([^"]+)"/g)].map((m) => m[1]);
          throw new Error(`[build] ${html} 没有引用 ${script}。实际引用：${JSON.stringify(refs)}`);
        }
      }
      // 面板的 CSS 必须与 JS 一起产出，否则面板加载后是裸 HTML。
      // vite 对 TS 入口的 CSS 提取依赖 cssCodeSplit（默认 true），产物名跟着入口走。
      const cssCandidates = ['devtoolsPanel.css', 'assets/devtoolsPanel.css'];
      if (!cssCandidates.some((f) => existsSync(resolve(__dirname, 'dist', f)))) {
        const all = readdirSync(resolve(__dirname, 'dist'), { recursive: true } as any)
          .filter((f: any) => String(f).endsWith('.css'));
        throw new Error(`[build] 缺少面板 CSS。现有 css：${JSON.stringify(all)}`);
      }
    },
  }],
  resolve: {
    alias: {
      '@shared': resolve(__dirname, 'src/shared'),
      '@popup': resolve(__dirname, 'src/popup'),
    },
  },
  build: {
    outDir: 'dist',
    rollupOptions: {
      input: {
        popup: resolve(__dirname, 'src/popup/index.html'),
        devtools: resolve(__dirname, 'src/devtools/devtools.html'),
        // panel 用 TS 入口而不是 HTML 入口：多个 HTML 入口共享同名 chunk 时，
        // vite 会把 HTML 的 entry name 推成 index 并互相覆盖，导致面板代码整个丢失。
        // 静态 HTML 放 public/devtools-panel.html，这里只产出 JS 与 CSS。
        devtoolsPanel: resolve(__dirname, 'src/devtools/entry.tsx'),
        background: resolve(__dirname, 'src/background/index.ts'),
        content: resolve(__dirname, 'src/content/index.ts'),
      },
      output: {
        // entryFileNames 用函数而不是 '[name].js'：主入口（popup/devtools/devtoolsPanel）
        // 固定落到根目录同名文件；其余（React 共享 chunk 等）进 chunks/。
        // '[name].js' 在多入口场景下会把 HTML 入口推成 'index'，导致两个 HTML 撞名、
        // 后一个入口的代码整个丢失（产物 HTML 里只剩共享 chunk，静默失败）。
        entryFileNames: (chunkInfo) => {
          const entryNames = ['popup', 'devtools', 'devtoolsPanel', 'background', 'content'];
          return entryNames.includes(chunkInfo.name) ? `${chunkInfo.name}.js` : 'chunks/[name].[hash].js';
        },
        chunkFileNames: 'chunks/[name].[hash].js',
        assetFileNames: (assetInfo) => {
          if (assetInfo.name === 'popup.css') return 'assets/popup.css';
          if (assetInfo.name === 'devtoolsPanel.css' || assetInfo.name === 'panel.css') return 'devtoolsPanel.css';
          return 'assets/[name].[ext]';
        },
        // 诊断：打印所有产出的 asset
        // （临时，确认 panel.css 是否被收集）
      },
    },
    minify: 'esbuild',
    sourcemap: false,
  },
});
