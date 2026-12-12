import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'

// Lightning CSS 目标版本编码：(major << 16) | (minor << 8)
// 覆盖 Tauri 2 三端 WebView 基线：Windows WebView2 (Chrome/Edge 111+)、
// macOS WKWebView / Linux WebKitGTK (Safari 16.0+)，降级 CSS Nesting 与静态 color-mix()
const cssVer = (major: number, minor = 0) => (major << 16) | (minor << 8)

export default defineConfig({
  base: './',
  plugins: [vue(), tailwindcss()],
  css: {
    transformer: 'lightningcss',
    lightningcss: {
      targets: {
        chrome: cssVer(111),
        edge: cssVer(111),
        safari: cssVer(16, 0),
      },
    },
  },
  resolve: {
    tsconfigPaths: true,
    // C1: decode-named-character-reference（remark-parse 传递依赖）有条件导出:
    //   "worker": index.js（纯 JS 查表）
    //   "browser": index.dom.js（document.createElement）
    // Vite dev server 用主 resolve.conditions 解析 Worker 的依赖（worker.resolve.conditions
    // 只在 build 时生效），所以必须把 'worker' 加到主 resolve.conditions 才能在 dev 模式
    // 让 Worker 拿到 index.js 而非 index.dom.js。index.js 在浏览器主线程也能正常工作。
    conditions: ['module', 'worker', 'browser', 'development', 'production', 'default'],
  },
  worker: {
    format: 'es',
  },
  server: {
    port: 5273,
    strictPort: true,
    watch: {
      ignored: [
        '**/src-tauri/**',
        '**/__tests__/**',
        '**/docs/**',
        '**/scripts/**',
        '**/readme.md',
        '**/README.md',
        '**/CHANGELOG.md',
        '**/AGENTS.md',
        '**/LICENSE',
      ],
    },
    proxy: {
      // dev 环境代理 GitHub API,避免 WebView2 跨域/CSP/混合内容拦截
      '/github-api': {
        target: 'https://api.github.com',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/github-api/, ''),
      },
      // dev 环境代理 raw.githubusercontent.com,用于 fetch docs/RELEASE_NOTES.md
      '/github-raw': {
        target: 'https://raw.githubusercontent.com',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/github-raw/, ''),
      },
      // dev 环境代理 jsdelivr(RELEASE_NOTES.md 镜像降级源),避免 WebView2 跨域/CSP 拦截
      '/github-jsdelivr': {
        target: 'https://cdn.jsdelivr.net',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/github-jsdelivr/, ''),
      },
    },
  },
  build: {
    cssCodeSplit: false,
    cssMinify: 'lightningcss',
    cssTarget: ['chrome111', 'edge111', 'safari16.0'],
    chunkSizeWarningLimit: 20000,
  },
})
