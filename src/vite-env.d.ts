/// <reference types="vite/client" />

declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent<object, object, unknown>
  export default component
}

// node:fs / node:path / node:url —— 仅用于 vitest 测试与 src/bench/ 读取本地语料 / SCSS 源
// (vitest 跑 ?inline / ?raw 对 .scss 都返回空,见 katexCss.ts 注释)。项目本身
// 没装 @types/node(避免拉不必要的依赖,运行时 vitest 自带 Node API);这里给
// 测试与基准用到的最小 API 表面写 ambient 声明。生产代码路径不走这些。
declare module 'node:fs' {
  export function existsSync(path: string): boolean
  export function readFileSync(path: string, encoding: 'utf8'): string
  const fs: {
    existsSync: typeof existsSync
    readFileSync: typeof readFileSync
  }
  export default fs
}
declare module 'node:path' {
  export function resolve(...paths: string[]): string
  export function dirname(p: string): string
  export function join(...paths: string[]): string
  const path: {
    resolve: typeof resolve
    dirname: typeof dirname
    join: typeof join
  }
  export default path
}
declare module 'node:url' {
  export function fileURLToPath(url: string | URL): string
}

// vitest 在 ESM 测试文件里也提供 CommonJS `__dirname` 全局(Vite 的
// `import.meta.dirname` 别名)。给 TS 一个明确声明,免去 @types/node。
declare const __dirname: string

// wawoff2 的 emscripten binding 源码(?raw)。不走 wawoff2/decompress.js 包装 ——
// 它在 Vite 预构建下把 onRuntimeInitialized 注册到空 exports 对象上导致永久悬挂,
// 详见 pdfPreview/woff2Decode.ts 头部注释。
declare module 'wawoff2/build/decompress_binding.js?raw' {
  const source: string
  export default source
}
