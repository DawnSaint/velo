// 首屏主题定色：**异步读盘之前**就能确定深浅色，避免 hydrate 时整页翻面。
//
// 磁盘上的 velo-settings.json 是权威数据源，localStorage 只是一份轻量镜像：
// 让 index.html 里的 public/theme-boot.js（同步、早于所有外部 CSS）和 Vue store
// 在创建的第一刻就拿到上次保存的 themeMode，从而与异步 hydrate 后的最终值一致。
//
// ⚠️ 改动这里的 KEY / 枚举 / 色值时，必须同步改 public/theme-boot.js ——
// 那个文件是纯 JS，不能 import 本模块（CSP 的 script-src 只允许 'self'，
// 不含 'unsafe-inline'，所以首帧脚本是外部同步脚本而非内联 <script>）。
// 首帧的 system→dark 判定与 --surface-0 兜底色也在那里独立实现。

/** localStorage 镜像 key。与 public/theme-boot.js 的 KEY 保持一致。 */
const THEME_MODE_KEY = 'velo.theme-mode'
/** localStorage 镜像 key：界面布局模式。与 public/theme-boot.js 保持一致。 */
const SHELL_LAYOUT_KEY = 'velo.shell-layout'
/** localStorage 镜像 key：侧栏宽度(px)。让 Vue 首帧就拿到保存的宽度,避免启动期跳变。 */
const SIDEBAR_WIDTH_KEY = 'velo.sidebar-width'
/** localStorage 镜像 key：侧栏展开/收起态('1' | '0')。避免启动期闪现后收起。 */
const SIDEBAR_OPEN_KEY = 'velo.sidebar-open'
/** localStorage 镜像 key：侧栏当前活动面板。避免启动期首帧先闪大纲再跳回上次面板。 */
const SIDEBAR_TAB_KEY = 'velo.sidebar-tab'

export type ThemeMode = 'system' | 'light' | 'dark'
export type ShellLayout = 'island' | 'zen'

/** 读取上次保存的主题偏好；无镜像 / 非法值 / localStorage 不可用时回退 'system'。 */
export function readThemeModeMirror(): ThemeMode {
  try {
    const raw = localStorage.getItem(THEME_MODE_KEY)
    if (raw === 'system' || raw === 'light' || raw === 'dark') return raw
  }
  catch { /* 隐私模式 / 存储被禁用：按默认走，不阻塞启动 */ }
  return 'system'
}

/** 写镜像。写失败只影响下次启动的首帧定色，不影响当前会话。 */
export function writeThemeModeMirror(mode: ThemeMode): void {
  try { localStorage.setItem(THEME_MODE_KEY, mode) }
  catch { /* 存储被禁用：静默降级 */ }
}

/** 读取上次保存的界面布局偏好；无镜像 / 非法值 / localStorage 不可用时回退 'island'。 */
export function readShellLayoutMirror(): ShellLayout {
  try {
    const raw = localStorage.getItem(SHELL_LAYOUT_KEY)
    if (raw === 'island' || raw === 'zen') return raw
  }
  catch { /* 隐私模式 / 存储被禁用：按默认走 */ }
  return 'island'
}

/** 写界面布局镜像。写失败只影响下次启动的首帧定色，不影响当前会话。 */
export function writeShellLayoutMirror(layout: ShellLayout): void {
  try { localStorage.setItem(SHELL_LAYOUT_KEY, layout) }
  catch { /* 存储被禁用：静默降级 */ }
}

/** 读取上次保存的侧栏宽度镜像；无镜像 / 非法值时返回 null，由 store 回退默认。 */
export function readSidebarWidthMirror(): number | null {
  try {
    const raw = localStorage.getItem(SIDEBAR_WIDTH_KEY)
    if (raw === null) return null
    const parsed = Number(raw)
    if (Number.isFinite(parsed)) return parsed
  }
  catch { /* 存储被禁用：静默降级 */ }
  return null
}

/** 写侧栏宽度镜像。 */
export function writeSidebarWidthMirror(width: number): void {
  try { localStorage.setItem(SIDEBAR_WIDTH_KEY, String(Math.round(width))) }
  catch { /* 存储被禁用：静默降级 */ }
}

/** 读取上次保存的侧栏展开状态镜像；无镜像 / 非法值时返回 null，由 store 按布局回退默认。 */
export function readSidebarOpenMirror(): boolean | null {
  try {
    const raw = localStorage.getItem(SIDEBAR_OPEN_KEY)
    if (raw === '1') return true
    if (raw === '0') return false
  }
  catch { /* 存储被禁用：静默降级 */ }
  return null
}

/** 写侧栏展开状态镜像。 */
export function writeSidebarOpenMirror(open: boolean): void {
  try { localStorage.setItem(SIDEBAR_OPEN_KEY, open ? '1' : '0') }
  catch { /* 存储被禁用：静默降级 */ }
}

/** 读取上次保存的侧栏面板镜像；无镜像 / 非法值（含暂隐藏的 assets）返回 null，由 store 回退默认。 */
export function readSidebarTabMirror(): 'files' | 'outline' | 'search' | 'history' | null {
  try {
    const raw = localStorage.getItem(SIDEBAR_TAB_KEY)
    if (raw === 'files' || raw === 'outline' || raw === 'search' || raw === 'history') return raw
  }
  catch { /* 存储被禁用：静默降级 */ }
  return null
}

/** 写侧栏面板镜像。 */
export function writeSidebarTabMirror(tab: string): void {
  try { localStorage.setItem(SIDEBAR_TAB_KEY, tab) }
  catch { /* 存储被禁用：静默降级 */ }
}

/** 当前系统是否深色。测试环境（jsdom）没有 matchMedia，防御式返回 false。 */
export function readSystemDark(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-color-scheme: dark)').matches
}

// 深浅色判定在 editorStore 内组合 themeMode + systemDarkMode；首帧那份独立实现
// 在 public/theme-boot.js。这里不重复导出一份没人用的 resolveDark / 色值常量。
