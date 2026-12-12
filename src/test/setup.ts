// 阶段 2 引入:在所有测试运行前注册 Tauri mock。
// vi.mock 会被 hoist 到文件顶部,所以即使业务代码 import 这些模块,
// 拿到的也是这里的 stub。
import { beforeEach, vi } from 'vitest'

// jsdom 不实现 Element.prototype.scrollIntoView(规格上是 HTMLElement 方法,
// 但 jsdom 团队没补)。FileTree 在行内 input 出现时调用,生产是浏览器原生支持。
if (typeof Element !== 'undefined' && !Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = function () {}
}

// jsdom 不实现 document.elementFromPoint(需要真实布局)。
// ProseMirror 的 posAtCoords → handlers.mousedown 调用它;jsdom 里会抛 TypeError。
// mock 成返回 null(posAtCoords 会返回 null,PM 按选不中处理)—— 真实浏览器走原生。
if (typeof document !== 'undefined' && !document.elementFromPoint) {
  document.elementFromPoint = () => null
}

// jsdom 不实现 CSS.escape(W3C CSSOM spec 的一部分)。linkClickPlugin 用它
// 做 querySelector `[id="..."]` 时转义 heading id 里的特殊字符。
// 这里补一个 spec 的 ASCII 子集实现,够我们用(production 用浏览器原生)。
if (typeof globalThis.CSS === 'undefined' || !globalThis.CSS.escape) {
  globalThis.CSS = {
    ...(globalThis.CSS ?? {}),
    escape(value: string): string {
      // eslint-disable-next-line no-control-regex -- CSS.escape polyfill needs to match control chars
    return String(value).replace(/[\0-\x1F\x7F!"#$%&'()*+,./:;<=>?@[\]^`{|}~\\]/g, '\\$&')
    },
  }
}

// jsdom 不实现 Blob.prototype.stream()（W3C File API）。shiki 4.6+ 的
// @shikijs/engine-oniguruma 用 `new Blob([binary]).stream().pipeThrough(new DecompressionStream("gzip"))`
// 解压内联 wasm；生产环境 WebView 原生支持。保留 jsdom 自身的 Blob/File 继承链，
// 只补 prototype.stream()。
if (typeof Blob !== 'undefined' && typeof Blob.prototype.stream !== 'function') {
  Blob.prototype.stream = function () {
    return new ReadableStream({
      start: async (controller) => {
        try {
          const buf = await this.arrayBuffer()
          controller.enqueue(new Uint8Array(buf))
          controller.close()
        }
        catch (err) {
          controller.error(err)
        }
      },
    })
  }
}

vi.mock('@tauri-apps/plugin-fs', () => ({
  readTextFile: vi.fn(),
  writeTextFile: vi.fn(),
  // Tauri 2.5 把 readBinaryFile / writeBinaryFile 合并为 readFile / writeFile(binary)
  readFile: vi.fn(),
  writeFile: vi.fn(),
  watch: vi.fn(async () => () => {}),
  // 工作区根监听走无去抖版本(见 src/tauri/fs.ts);mock 必须同步补齐该导出,
  // 否则 @/tauri/fs 模块加载就会因 "No export is defined on the mock" 整批失败。
  watchImmediate: vi.fn(async () => () => {}),
  // 草稿管理(drafts/)用到的:存在判断 / 建目录 / 列目录 / 原子 rename / 删文件
  exists: vi.fn(),
  mkdir: vi.fn(),
  readDir: vi.fn(),
  rename: vi.fn(),
  remove: vi.fn(),
  // copyFile 给潜在的图片复制场景备用
  copyFile: vi.fn(),
  // 图片预览 lightbox 展示文件大小用
  stat: vi.fn(),
}))

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: vi.fn(),
  save: vi.fn(),
  message: vi.fn(),
}))

vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({
  readText: vi.fn(async () => ''),
  writeText: vi.fn(async () => undefined),
}))

// linkClick 插件用 openUrl() 调系统浏览器打开外部 URL;
// 文件树右键"在资源管理器中显示"用 revealItemInDir()。
vi.mock('@tauri-apps/plugin-opener', () => ({
  openUrl: vi.fn(async () => {}),
  revealItemInDir: vi.fn(async () => {}),
}))

// getCurrentWindow 整个进程是单例 —— 真实 Tauri 运行时也是同一个 window 对象。
// 测试里如果每次调用都 new 一个 vi.fn(),跨次检查调用次数就废了(每次都是新 mock)。
// 这里用 module-scope 持有唯一的 setTitle,beforeEach 用 vi.resetAllMocks() 清历史。
const setTitleMock = vi.fn()
const minimizeMock = vi.fn(async () => undefined)
const toggleMaximizeMock = vi.fn(async () => undefined)
const closeWindowMock = vi.fn(async () => undefined)
const destroyWindowMock = vi.fn(async () => undefined)
const isMaximizedMock = vi.fn(async () => false)
const onResizedMock = vi.fn(async () => vi.fn())
const onCloseRequestedMock = vi.fn(async () => vi.fn())
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    label: 'main',
    setTitle: setTitleMock,
    minimize: minimizeMock,
    toggleMaximize: toggleMaximizeMock,
    close: closeWindowMock,
    destroy: destroyWindowMock,
    isMaximized: isMaximizedMock,
    onResized: onResizedMock,
    onCloseRequested: onCloseRequestedMock,
  }),
}))

// getAllWebviewWindows 在旧版用于 loadRecoverableDrafts 排除其他活跃窗口的草稿。
// Hot Exit 改为 per-workspace 后不再需要,但保留 mock 避免其他代码路径报错。
const getAllWebviewWindowsMock = vi.fn(async () => [
  { label: 'main' },
])
vi.mock('@tauri-apps/api/webviewWindow', () => ({
  getAllWebviewWindows: getAllWebviewWindowsMock,
  getCurrentWebviewWindow: () => ({ label: 'main' }),
}))

vi.mock('@tauri-apps/api/path', () => ({
  // 草稿 / 设置 / 大纲持久化都通过 appDataDir() 拿到数据目录,join() 拼路径。
  // 测试里返回固定字符串,让 readDir / writeTextFile 这类 fs 操作的 path 参数可预测。
  appDataDir: vi.fn(async () => '/appData'),
  join: vi.fn(async (...parts: string[]) => parts.join('/').replace(/\\/g, '/')),
  // imageStorage 拿 dirname(currentFilePath) 算 fileDir
  dirname: vi.fn(async (p: string) => p.split('/').slice(0, -1).join('/') || '/'),
  // FileTree rootDisplay 用 sep 拿路径分隔符
  sep: vi.fn(() => '/'),
}))

// 默认 isTauri() 在 jsdom 里返回 false(globalThis.isTauri 没注入),
// persistence.ts 的 tauriOnly() 守门会让所有草稿 IO 走 noop 分支,
// store 层的 draft 测试拿不到任何 IO 调用。测试环境一律按 "Tauri 运行时"
// 处理:让 persistence 实际调 plugin-fs mock,业务代码自身的 isTauri()
// 守门路径不归这里管(由 store 单元测试直接覆盖)。
//
// 只暴露 persistence.ts / 其它受测代码用得到的导出;其它(convertFileSrc
// / invoke 等)给个 stub,免得业务代码意外走到真实实现抛 "no IPC"。
// Channel stub:构造器接收 onmessage,测试里通过 invoke mock 拿到 channel
// 实例后手动调 onmessage 模拟 Rust 流式回传。toJSON 返回占位串(真实 Channel
// 序列化走 __TAURI_TO_IPC_KEY__,测试不需要真实 IPC)。
class ChannelStub<T = unknown> {
  onmessage: (response: T) => void
  id = 0
  constructor(onmessage?: (response: T) => void) {
    this.onmessage = onmessage ?? (() => {})
  }
  toJSON() { return '__TAURI_CHANNEL_STUB__' }
}

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: vi.fn(() => true),
  Channel: ChannelStub,
  invoke: vi.fn(async (command: string, _args?: Record<string, unknown>) => {
    if (command === 'take_window_cli_args') return { files: [], dirs: [] }
    if (command === 'new_app_window') return 'velo-window-test'
    // git 命令默认返回空结果(具体测试用 vi.mocked 覆盖)
    if (command === 'git_repo_root') return null
    if (command === 'git_file_history') return []
    if (command === 'git_show_file') return ''
    // workspace 命令默认模拟"旧版后端无此 command"→ 调用方走 JS fallback,
    // 现有依赖 plugin-fs mock 的测试行为不变;测 Rust 路径的用例自行覆盖。
    if (command === 'scan_workspace_files') throw new Error('command scan_workspace_files not found')
    if (command === 'search_workspace') throw new Error('command search_workspace not found')
    if (command === 'replace_workspace') throw new Error('command replace_workspace not found')
    if (command === 'cancel_workspace_search') return undefined
    return undefined
  }),
  convertFileSrc: vi.fn((p: string) => p),
}))

// 全局注册 v-velo-scroll 指令(工作区滚动条 hover 显示),避免每个 mount
// 用到它的组件测试(FileTree / WorkspaceSearchPanel / Sidebar / AssetPanel
// 等)单独传 global.directives。实现见 src/directives/veloScroll.ts。
import { config } from '@vue/test-utils'
import { vVeloScroll } from '@/directives/veloScroll'
config.global.directives['velo-scroll'] = vVeloScroll

// 锁定测试默认语言为 zh-CN，防止存量中文断言受宿主机 navigator.language
// 或前一个用例切语言污染。需要测英文行为的用例在自身内调 setLocalePreference('en-US')。
import { setLocalePreference } from '@/i18n'
setLocalePreference('zh-CN')
beforeEach(() => {
  setLocalePreference('zh-CN')
})
