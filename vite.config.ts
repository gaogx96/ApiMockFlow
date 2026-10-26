import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve, dirname } from 'path';
import { existsSync, renameSync, rmdirSync, readFileSync } from 'fs';

export default defineConfig({
  plugins: [react(), {
    name: 'move-html',
    writeBundle() {
      // Move popup.html
      const src = resolve(__dirname, 'dist/src/popup/index.html');
      const dst = resolve(__dirname, 'dist/popup.html');
      if (existsSync(src)) {
        renameSync(src, dst);
        try { rmdirSync(dirname(src)); } catch {}
        try { rmdirSync(dirname(dirname(src))); } catch {}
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
        background: resolve(__dirname, 'src/background/index.ts'),
        content: resolve(__dirname, 'src/content/index.ts'),
      },
      output: {
        entryFileNames: '[name].js',
        chunkFileNames: 'chunks/[name].[hash].js',
        assetFileNames: (assetInfo) => {
          if (assetInfo.name === 'popup.css') return 'assets/popup.css';
          return 'assets/[name].[ext]';
        },
      },
    },
    minify: 'esbuild',
    sourcemap: false,
  },
});
