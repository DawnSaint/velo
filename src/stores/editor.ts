import { ref, computed } from 'vue'
import { defineStore } from 'pinia'
import { DEFAULT_LIGHT_THEME, DEFAULT_DARK_THEME } from '@/lib/codeHighlight/codeBlockLangs'
import type { PersistedSettings } from './persistence'
import type { CJKFormattingSettings, RuleScopes } from '@/lib/cjkFormatter'
import { createDefaultFormatting, RULE_DEFS } from '@/lib/cjkFormatter'
import { buildFontStack, getDefaultFontKeys, isFontAvailableOnPlatform } from '@/utils/fontStacks'
import { isLinux } from '@/utils/platform'
import {
  readThemeModeMirror,
  readSystemDark,
  writeThemeModeMirror,
  readShellLayoutMirror,
  writeShellLayoutMirror,
  readSidebarWidthMirror,
  writeSidebarWidthMirror,
  readSidebarOpenMirror,
  writeSidebarOpenMirror,
  type ShellLayout,
} from '@/utils/themeBoot'
import { runThemeTransition } from '@/utils/themeTransition'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { currentLocale, localePreference, setLocalePreference, type LocalePreference } from '@/i18n'

export type { ShellLayout, LocalePreference }

// ========== 侧栏宽度常量(v0.5.5) ==========
// canonical home 在 editorStore(全局 UI 偏好);workspace.ts re-export 保持
// App.vue / composable 的 import 路径不变。
//
// **双阈值(v0.5.5 后期调整)**:A = DRAG_COLLAPSE_BELOW(80,左阈值,拖到此处及以下收起),
// B = SIDEBAR_WIDTH_MIN(200,右阈值,稳定下限)。[A, B] 是死区 —— 拖到这个范围时
// 视觉宽度 snap 到 B,不会显示 80-200 之间的瞬时值(避免用户报告的"线从中间位置
// 开始动"的视觉错位)。这两个数字由 App.vue 通过 DRAG_COLLAPSE_BELOW / SIDEBAR_WIDTH_MIN
// 各自引用。
/** 侧栏宽度稳定下限(px)。 */
export const SIDEBAR_WIDTH_MIN = 200
/** 侧栏宽度上限(px)。 */
export const SIDEBAR_WIDTH_MAX = 600
/** 侧栏宽度默认值(px)。 */
export const SIDEBAR_WIDTH_DEFAULT = 256

/** clamp 侧栏宽度到 [MIN, MAX],NaN / 非法值回退默认。 */
export function clampSidebarWidth(n: number): number {
  if (Number.isNaN(n)) return SIDEBAR_WIDTH_DEFAULT
  return Math.min(SIDEBAR_WIDTH_MAX, Math.max(SIDEBAR_WIDTH_MIN, Math.round(n)))
}

/** 启动时打开内容的选择。'last-file' = 打开上次打开的文件; 'new-doc' = 新建空白文档。 */
export type StartupMode = 'last-file' | 'new-doc'

/** 主题模式：'system' 跟随系统偏好，'light' 始终浅色，'dark' 始终暗色。 */
export type ThemeMode = 'system' | 'light' | 'dark'

/** 侧栏视图入口枚举。
 *  - 'files' / 'outline' / 'search' / 'assets' / 'history' 视图入口可拖拽重排
 *  - 'settings' 固定在侧栏底部，不参与排序 */
export type ActivityBarItem = 'files' | 'outline' | 'search' | 'assets' | 'history' | 'settings'

// ========== Zoom 常量(v0.7.12) ==========
// 走 Tauri set_webview_zoom 的全局视觉缩放范围 / 步长。
// 常量在此定义,editor/shortcuts/commands/zoomCommands.ts 与 EditorGroup.vue 复用。
/** 最小缩放级别(50%)。 */
export const ZOOM_LEVEL_MIN = 0.5
/** 最大缩放级别(200%)。 */
export const ZOOM_LEVEL_MAX = 2.0
/** 每次放大 / 缩小的步长。 */
export const ZOOM_LEVEL_STEP = 0.1
/** 默认缩放级别(100%)。 */
export const ZOOM_LEVEL_DEFAULT = 1.0

/** 把 zoomLevel clamp 到合法范围 [0.5, 2.0]。 */
export function clampZoomLevel(v: number): number {
  if (Number.isNaN(v)) return ZOOM_LEVEL_DEFAULT
  if (v === Number.POSITIVE_INFINITY) return ZOOM_LEVEL_MAX
  if (v === Number.NEGATIVE_INFINITY) return ZOOM_LEVEL_MIN
  if (!Number.isFinite(v)) return ZOOM_LEVEL_DEFAULT
  return Math.min(ZOOM_LEVEL_MAX, Math.max(ZOOM_LEVEL_MIN, v))
}

/** 可拖拽重排的视图入口默认顺序。'settings' 固定底部，不参与排序。 */
const DEFAULT_ACTIVITY_BAR_ORDER: ActivityBarItem[] = ['files', 'outline', 'search', 'assets', 'history']
const ACTIVITY_BAR_REORDERABLE: readonly ActivityBarItem[] = ['files', 'outline', 'search', 'assets', 'history']

export const useEditorStore = defineStore('editor', () => {
  const fontSize = ref('16px')
  /** 编辑器缩放级别(v0.7.12)。走 Tauri set_webview_zoom,对整个编辑器区域做全局视觉缩放。
   *  默认 1.0,范围 0.5–2.0,步长 0.1。持久化为全局 UI 偏好(同 fontSize)。 */
  const zoomLevel = ref(1.0)
  const primaryColor = ref('#1F71D9')
  // 字体选配：三类独立选择，持久化存 key（非 CSS stack 字符串）。
  // fontFamily / fontMono 为 computed，由 buildFontStack 从 key 派生出完整 CSS font-family stack。
  // 默认值按平台：macOS → charter/pingfang/sfmono，Windows → cambria/yahei/cascadiacode，Linux → ubuntu/sourcehans/jetbrains。
  // 旧设置文件的废弃字段(darkMode / fontFamily / 'system' 字体值)已在启动时被
  // migrateSettingsIfNeeded 迁移清洗,hydrate 只处理当前格式。
  const defaultFonts = getDefaultFontKeys()
  const latinFont = ref(defaultFonts.latin)
  const cjkFont = ref(defaultFonts.cjk)
  const monoFont = ref(defaultFonts.mono)
  /** 正文字体族（latin + cjk 拼接），注入编辑器 --md-font-family。 */
  const fontFamily = computed(() => buildFontStack(latinFont.value, cjkFont.value, monoFont.value).sans)
  /** 等宽字体族，注入 --font-mono。 */
  const fontMono = computed(() => buildFontStack(latinFont.value, cjkFont.value, monoFont.value).mono)
  /** 用户主题偏好：跟随系统 / 始终浅色 / 始终暗色。持久化字段。
   *  初值读 localStorage 镜像（由 public/theme-boot.js 写入首帧），而不是硬编码
   *  'system' —— 否则 Vue 首帧的 darkMode 会与首帧脚本定下的 .dark 相反，
   *  watch immediate 把 class 摘掉、hydrate 后又加回来，正是那次明暗翻面。 */
  const themeMode = ref<ThemeMode>(readThemeModeMirror())
  /** 系统当前深浅色偏好（运行时从 matchMedia 读取，不持久化）。
   *  同样在 store 创建时同步读，保证 darkMode 从第一刻起就是最终值。 */
  const systemDarkMode = ref(readSystemDark())
  /** 实际生效的暗色状态：themeMode='system' 时跟随 systemDarkMode，否则由 themeMode 决定。 */
  const darkMode = computed(() =>
    themeMode.value === 'system' ? systemDarkMode.value : themeMode.value === 'dark',
  )
  /** 切换主题模式：仅在实际发生明暗翻面时走 View Transitions / 瞬切锁，避免无意义整页快照。 */
  function setThemeMode(mode: ThemeMode): void {
    if (themeMode.value === mode) return
    const nextDark = mode === 'system' ? systemDarkMode.value : mode === 'dark'
    if (nextDark !== darkMode.value) {
      runThemeTransition(() => {
        themeMode.value = mode
      })
    }
    else {
      themeMode.value = mode
    }
  }
  /** 响应系统深浅色变更：处于跟随系统且实际明暗变化时走同一过渡管线。 */
  function setSystemDarkMode(isDark: boolean): void {
    if (systemDarkMode.value === isDark) return
    if (themeMode.value === 'system' && isDark !== darkMode.value) {
      runThemeTransition(() => {
        systemDarkMode.value = isDark
      })
    }
    else {
      systemDarkMode.value = isDark
    }
  }
  /** 界面语言偏好：'system' | 'zh-CN' | 'en-US'。双向桥接 src/i18n，驱动热切换、localStorage 镜像与磁盘持久化。 */
  const locale = computed<LocalePreference>({
    get: () => localePreference.value,
    set: (val) => {
      setLocalePreference(val)
      if (isTauri()) {
        void invoke('sync_shell_menu_locale', { locale: currentLocale.value }).catch(() => {})
      }
    },
  })
  /** 界面布局模式：Island ('island'，默认) / Zen ('zen')。全局持久化偏好，初值读首帧镜像防闪。 */
  const shellLayout = ref<ShellLayout>(readShellLayoutMirror())
  /** 代码块浅色主题 id(sloth shiki bundledThemesInfo 的 id 字段)。 */
  const codeLightTheme = ref(DEFAULT_LIGHT_THEME)
  /** 代码块深色主题 id。 */
  const codeDarkTheme = ref(DEFAULT_DARK_THEME)
  /** 启动时打开内容的选择。默认 'last-file'。 */
  const startupMode = ref<StartupMode>('last-file')
  /** 编辑器顶部面包屑(可选开关,默认开启)。
   * 纯 UI 偏好,不进 documentStore / 不持久化到 per-workspace。 */
  const showBreadcrumbs = ref(true)
  /** 主题色是否影响文档内容颜色(标题 / 加粗 / 列表 / 折叠 / 表格等)。
   * 默认 false —— 文档内容使用各规则兜底的默认色,不受用户主色影响;
   * 开启后文档内容色跟随 --md-primary-color(旧行为)。 */
  const themeColorAffectsDoc = ref(false)
  /** 括号自动配对(可选开关,默认开启)。
   * 输入开括号时自动插入闭括号。plugin `autoPairPlugin` 读这个字段。 */
  const autoPairEnabled = ref(true)
  /** 排版格式化设置。
   * 每条规则有 auto（输入时自动校准）和 format（格式化命令时校准）两个独立开关，
   * 由 RuleScopes 类型承载；RULE_DEFS 声明规则能力 + UI 元数据。
   * 实时层：cjkAutoFormatPlugin(全角标点 + 中英文间距) + autoPairPlugin(智能引号)
   *   读对应规则的 .auto
   * 手动层：cjkCommands + cjkFormatter 库(全部规则)
   *   读对应规则的 .format */
  const cjkFormatting = ref<CJKFormattingSettings>(createDefaultFormatting())
  // ========== 侧栏导航顺序(全局 UI 偏好) ==========
  //
  // 持久化走 velo-settings.json(全局),不是 per-workspace ——
  // 导航顺序是用户跨工作区一致的偏好,不应每个工作区各存一份。详见 docs/architecture/file-tree.md。
  //
  // `activityBarOrder` 始终 reassign 新数组(不 in-place mutate),保证 App.vue 浅 watch 能感知变化触发落盘。
  const activityBarOrder = ref<ActivityBarItem[]>([...DEFAULT_ACTIVITY_BAR_ORDER])

  // ========== 侧栏宽度(v0.5.5,全局 UI 偏好) ==========
  //
  // 持久化走 velo-settings.json(全局),不随工作区 / 窗口各存一份 ——
  // 与侧栏导航顺序同款语义,与 per-workspace 的 sidebarTab / openTabs 对照。
  // workspaceStore.sidebarWidth 是 computed 读 editorStore.sidebarWidth;workspaceStore.setSidebarWidth
  // 委托 editorStore.setSidebarWidth。旧 velo-workspaces.json 的 per-workspace sidebarWidth 在
  // 启动时由 migrateWorkspacesIfNeeded 迁移到此处(写回 velo-settings.json)。
  const initialSidebarWidth = readSidebarWidthMirror()
  const sidebarWidth = ref<number>(
    initialSidebarWidth !== null ? clampSidebarWidth(initialSidebarWidth) : SIDEBAR_WIDTH_DEFAULT,
  )

  /** 侧栏展开/收起态。初值读首帧镜像防启动期闪跳;首次无记录时 Island 默认展开、Zen 默认收起。 */
  const initialSidebarOpen = readSidebarOpenMirror()
  const sidebarOpen = ref<boolean>(
    initialSidebarOpen !== null ? initialSidebarOpen : shellLayout.value !== 'zen',
  )

  /** 设侧栏宽度(px):clamp 到 [MIN, MAX] 后写 ref + localStorage 镜像,驱动 UI + 落盘。 */
  function setSidebarWidth(width: number) {
    const clamped = clampSidebarWidth(width)
    sidebarWidth.value = clamped
    writeSidebarWidthMirror(clamped)
  }

  /** 设侧栏展开/收起态:写 ref + localStorage 镜像,驱动持久化落盘。 */
  function setSidebarOpen(open: boolean) {
    if (sidebarOpen.value === open) return
    sidebarOpen.value = open
    writeSidebarOpenMirror(open)
  }

  /** 拖拽重排:把 from 移到 to 的 before / after。from===to / 任一不在可重排集 → no-op。
   *  'settings' 固定底部,不走此方法。 */
  function reorderActivityBar(from: ActivityBarItem, to: ActivityBarItem, position: 'before' | 'after') {
    if (from === to) return
    if (!ACTIVITY_BAR_REORDERABLE.includes(from) || !ACTIVITY_BAR_REORDERABLE.includes(to)) return
    const arr = [...activityBarOrder.value]
    const fromIdx = arr.indexOf(from)
    const toIdx = arr.indexOf(to)
    if (fromIdx === -1 || toIdx === -1) return
    arr.splice(fromIdx, 1)
    // 移除 from 后 to 的下标可能前移,重新定位:
    const insertIdx = position === 'before' ? arr.indexOf(to) : arr.indexOf(to) + 1
    arr.splice(insertIdx, 0, from)
    activityBarOrder.value = arr
  }

  // ========== 设置持久化(v0.6.6 重构) ==========
  //
  // store 自己管 hydrate / snapshot,App.vue 只做泛化分发 —— 新增设置字段不再需要
  // 改 App.vue。字段守门(typeof / 枚举校验)内联在此,与 persistence.ts 的
  // PersistedSettings['editor'] 类型定义一一对应。

  /** 从磁盘 JSON 灌入编辑器设置。每字段独立 typeof 守门,非法值静默跳过。 */
  function hydrateSettings(e: PersistedSettings['editor']) {
    // sidebarWidth 全局偏好 hydrate(从 velo-settings.json)
    if (!e) return
    if (typeof e.fontSize === 'string') fontSize.value = e.fontSize
    if (typeof e.primaryColor === 'string') primaryColor.value = e.primaryColor
    if (typeof e.latinFont === 'string') {
      latinFont.value = isLinux && !isFontAvailableOnPlatform('latin', e.latinFont, 'linux')
        ? defaultFonts.latin
        : e.latinFont
    }
    if (typeof e.cjkFont === 'string') {
      cjkFont.value = isLinux && !isFontAvailableOnPlatform('cjk', e.cjkFont, 'linux')
        ? defaultFonts.cjk
        : e.cjkFont
    }
    if (typeof e.monoFont === 'string') {
      monoFont.value = isLinux && !isFontAvailableOnPlatform('mono', e.monoFont, 'linux')
        ? defaultFonts.mono
        : e.monoFont
    }
    if (e.locale === 'system' || e.locale === 'zh-CN' || e.locale === 'en-US') {
      setLocalePreference(e.locale)
      if (isTauri()) {
        void invoke('sync_shell_menu_locale', { locale: currentLocale.value }).catch(() => {})
      }
    }
    if (e.themeMode === 'system' || e.themeMode === 'light' || e.themeMode === 'dark') {
      themeMode.value = e.themeMode
      // 磁盘是权威数据源：hydrate 成功后立刻把最终值回写镜像，纠正
      // 「用户手改配置文件 / 镜像过期」的情况，下次启动首帧即定色。
      writeThemeModeMirror(e.themeMode)
    }
    if (e.shellLayout === 'island' || e.shellLayout === 'zen') {
      shellLayout.value = e.shellLayout
      writeShellLayoutMirror(e.shellLayout)
    }
    if (typeof e.codeLightTheme === 'string') codeLightTheme.value = e.codeLightTheme
    if (typeof e.codeDarkTheme === 'string') codeDarkTheme.value = e.codeDarkTheme
    if (e.startupMode === 'last-file' || e.startupMode === 'new-doc') startupMode.value = e.startupMode
    if (typeof e.showBreadcrumbs === 'boolean') showBreadcrumbs.value = e.showBreadcrumbs
    if (typeof e.themeColorAffectsDoc === 'boolean') themeColorAffectsDoc.value = e.themeColorAffectsDoc
    if (typeof e.autoPairEnabled === 'boolean') autoPairEnabled.value = e.autoPairEnabled
    if (typeof e.zoomLevel === 'number' && Number.isFinite(e.zoomLevel)) {
      zoomLevel.value = clampZoomLevel(e.zoomLevel)
    }
    if (typeof e.sidebarWidth === 'number' && Number.isFinite(e.sidebarWidth)) {
      const clamped = clampSidebarWidth(e.sidebarWidth)
      sidebarWidth.value = clamped
      writeSidebarWidthMirror(clamped)
    }
    if (typeof e.sidebarOpen === 'boolean') {
      sidebarOpen.value = e.sidebarOpen
      writeSidebarOpenMirror(e.sidebarOpen)
    }
    // 排版格式化设置: RuleScopes 字段向后兼容旧版 boolean，非规则字段逐字段守门
    if (e.cjkFormatting && typeof e.cjkFormatting === 'object') {
      const src = e.cjkFormatting as unknown as Record<string, unknown>
      const dst = cjkFormatting.value as unknown as Record<string, unknown>
      // RuleScopes 字段: 旧版 boolean → { auto: v, format: v }; 新版 { auto, format } → 逐字段守门
      for (const def of RULE_DEFS) {
        const val = src[def.key]
        if (typeof val === 'boolean') {
          ;(dst[def.key] as RuleScopes).auto = val
          ;(dst[def.key] as RuleScopes).format = val
        } else if (val && typeof val === 'object') {
          const obj = val as { auto?: unknown; format?: unknown }
          if (typeof obj.auto === 'boolean') (dst[def.key] as RuleScopes).auto = obj.auto
          if (typeof obj.format === 'boolean') (dst[def.key] as RuleScopes).format = obj.format
        }
      }
      // 非规则字段
      if (src.quoteStyle === 'curly' || src.quoteStyle === 'corner' || src.quoteStyle === 'guillemets') {
        cjkFormatting.value.quoteStyle = src.quoteStyle
      }
      if (typeof src.cjkCornerQuotes === 'boolean') cjkFormatting.value.cjkCornerQuotes = src.cjkCornerQuotes
      if (typeof src.skipReferenceSections === 'boolean') cjkFormatting.value.skipReferenceSections = src.skipReferenceSections
    }
    // 侧栏导航顺序:normalize 防御(未知项过滤 / 缺失项补默认)后灌入。
    activityBarOrder.value = normalizeActivityBarOrder(e.activityBarOrder)
  }

  /** 快照当前编辑器设置为可序列化对象。App.vue 落盘前调用。 */
  function snapshotSettings(): PersistedSettings['editor'] {
    return {
      fontSize: fontSize.value,
      primaryColor: primaryColor.value,
      latinFont: latinFont.value,
      cjkFont: cjkFont.value,
      monoFont: monoFont.value,
      themeMode: themeMode.value,
      locale: locale.value,
      shellLayout: shellLayout.value,
      codeLightTheme: codeLightTheme.value,
      codeDarkTheme: codeDarkTheme.value,
      startupMode: startupMode.value,
      showBreadcrumbs: showBreadcrumbs.value,
      themeColorAffectsDoc: themeColorAffectsDoc.value,
      autoPairEnabled: autoPairEnabled.value,
      zoomLevel: zoomLevel.value,
      sidebarWidth: sidebarWidth.value,
      sidebarOpen: sidebarOpen.value,
      cjkFormatting: { ...cjkFormatting.value },
      activityBarOrder: activityBarOrder.value,
    }
  }

  return {
    fontSize,
    primaryColor,
    latinFont,
    cjkFont,
    monoFont,
    fontFamily,
    fontMono,
    themeMode,
    setThemeMode,
    locale,
    shellLayout,
    systemDarkMode,
    setSystemDarkMode,
    darkMode,
    codeLightTheme,
    codeDarkTheme,
    startupMode,
    showBreadcrumbs,
    themeColorAffectsDoc,
    autoPairEnabled,
    zoomLevel,
    sidebarWidth,
    setSidebarWidth,
    sidebarOpen,
    setSidebarOpen,
    cjkFormatting,
    activityBarOrder,
    reorderActivityBar,
    hydrateSettings,
    snapshotSettings,
  }
})

/** 防御性归一化:磁盘 JSON 可能被手改 / 旧版本污染 / 缺字段。
 *  过滤未知项 + dedupe + 按默认序补齐缺失项；任何非法输入都回退到默认序,不抛。 */
export function normalizeActivityBarOrder(rawOrder: unknown): ActivityBarItem[] {
  const reorderableSet = new Set<ActivityBarItem>(ACTIVITY_BAR_REORDERABLE as ActivityBarItem[])
  const isReorderable = (k: unknown): k is ActivityBarItem =>
    typeof k === 'string' && reorderableSet.has(k as ActivityBarItem)

  const seenOrder = new Set<ActivityBarItem>()
  const order: ActivityBarItem[] = []
  if (Array.isArray(rawOrder)) {
    for (const k of rawOrder) {
      if (!isReorderable(k) || seenOrder.has(k)) continue
      seenOrder.add(k)
      order.push(k)
    }
  }
  // 按默认序补齐缺失项(保留用户已排的相对顺序,缺失项追加到末尾)
  for (const k of DEFAULT_ACTIVITY_BAR_ORDER) {
    if (!seenOrder.has(k)) order.push(k)
  }

  return order
}
