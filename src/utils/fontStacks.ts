/**
 * Font Stacks — 纯函数字体族栈定义与构建。
 *
 * 三类字体（latin / cjk / mono），每类有一个 key → CSS font-family stack 的映射表。
 * `buildFontStack(latinKey, cjkKey, monoKey)` 将 latin + cjk 拼接为 sans 栈，
 * 同时将 mono + cjk 拼接为 mono 栈（避免代码中的中文落入系统默认的 NSimSun 新宋体），
 * 返回 { sans, mono } 供调用方注入 CSS 变量。
 *
 * 设计参考 vmark 的 fontStacks 模块，适配 velo 跨平台（Windows + macOS）场景：
 * - latin：跨平台衬线 + 无衬线
 * - cjk：兼顾 macOS（PingFang / Songti / Kaiti）和 Windows（微软雅黑 / 宋体 / 楷体）
 * - mono：跨平台等宽 + 各平台系统字体 + 流行编程字体
 *
 * `system` key 保留在映射表中做内部 fallback（buildFontStack 对未知 key 回退到 system），
 * 但 UI 下拉不再显示 system 选项，store 默认值改为各平台的具体字体 key。
 *
 * 关键技巧：`stripTrailingGenerics` 去掉 latin 栈尾部的 generic family（如 serif），
 * 让 CJK 字形能回退到 CJK 字体而非系统 serif/sans-serif。
 *
 * @coordinates-with stores/editor.ts — store 的 computed fontFamily/fontMono 调用 buildFontStack
 * @coordinates-with App.vue — watch store 字段变化后注入 --md-font-family / --font-mono
 * @coordinates-with lib/export/htmlRenderer.ts — 导出 HTML 写入相同的 CSS 变量
 */

// ---------------------------------------------------------------------------
// 字体栈映射表
// ---------------------------------------------------------------------------

import { currentPlatform, type Platform } from './platform'

/**
 * 每个字体条目的元信息。
 * - stack: CSS font-family 字符串
 * - platforms: 该字体原生可用的平台集合。'all' 表示跨平台可用（含内嵌/开源字体）。
 *   设置面板按当前运行平台过滤,只显示可用选项。
 */
interface FontEntry {
  stack: string
  platforms: 'all' | readonly Platform[]
}

/** satisfies 校验每个条目符合 FontEntry 形状(stack + platforms),
 *  同时保留 as const 的字面量键类型 —— buildFontStack 与 AppearanceGroup 依赖
 *  keyof typeof fontStacks.xxx 做 key 索引。 */
type FontStackMap = Record<'latin' | 'cjk' | 'mono', Record<string, FontEntry>>

export const fontStacks = {
  latin: {
    system: { stack: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif', platforms: 'all' },
    googlesans: { stack: '"Google Sans", "Segoe UI", Roboto, sans-serif', platforms: 'all' },
    georgia: { stack: 'Georgia, "Times New Roman", serif', platforms: ['macos', 'windows'] },
    palatino: { stack: '"Palatino Linotype", Palatino, Georgia, serif', platforms: ['macos', 'windows'] },
    charter: { stack: 'Charter, Georgia, serif', platforms: ['macos'] },
    sfpro: { stack: '"SF Pro Text", "Helvetica Neue", -apple-system, BlinkMacSystemFont, sans-serif', platforms: ['macos'] },
    cambria: { stack: 'Cambria, Georgia, serif', platforms: ['windows'] },
    constantia: { stack: 'Constantia, Georgia, serif', platforms: ['windows'] },
    segoe: { stack: '"Segoe UI", "Segoe UI Variable", Arial, sans-serif', platforms: ['windows'] },
    ubuntu: { stack: 'Ubuntu, "DejaVu Sans", "Liberation Sans", sans-serif', platforms: ['linux'] },
    notoserif: { stack: '"Noto Serif", "Liberation Serif", "DejaVu Serif", serif', platforms: ['linux'] },
    dejavuserif: { stack: '"DejaVu Serif", "Liberation Serif", serif', platforms: ['linux'] },
  },
  cjk: {
    system: { stack: '"PingFang SC", "Microsoft YaHei", "Noto Sans SC", "Hiragino Sans GB", sans-serif', platforms: 'all' },
    pingfang: { stack: '"PingFang SC", "PingFang TC", sans-serif', platforms: ['macos'] },
    songti: { stack: '"Songti SC", "STSong", "Velo SimSun", "SimSun", "NSimSun", "Noto Serif CJK SC", "Source Han Serif SC", "Noto Serif SC", "AR PL UMing CN", serif', platforms: ['macos', 'windows', 'linux'] },
    kaiti: { stack: '"Kaiti SC", "STKaiti", "Velo KaiTi", "KaiTi", "LXGW WenKai", "AR PL UKai CN", "FZKai-Z03", cursive, serif', platforms: ['macos', 'windows'] },
    yahei: { stack: '"Microsoft YaHei", "PingFang SC", sans-serif', platforms: ['windows'] },
    sourcehans: { stack: '"Noto Sans SC", "Source Han Sans SC", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif', platforms: 'all' },
  },
  mono: {
    system: { stack: '"SF Mono", "Cascadia Code", Consolas, Menlo, Monaco, ui-monospace, monospace', platforms: 'all' },
    googlesanscode: { stack: '"Google Sans Code", "JetBrains Mono", Consolas, Menlo, ui-monospace, monospace', platforms: 'all' },
    jetbrains: { stack: '"JetBrains Mono", Consolas, Menlo, ui-monospace, monospace', platforms: 'all' },
    consolas: { stack: 'Consolas, "Courier New", ui-monospace, monospace', platforms: ['windows'] },
    sfmono: { stack: '"SF Mono", Menlo, ui-monospace, monospace', platforms: ['macos'] },
    menlo: { stack: 'Menlo, Monaco, ui-monospace, monospace', platforms: ['macos'] },
    monaco: { stack: 'Monaco, Menlo, ui-monospace, monospace', platforms: ['macos'] },
    cascadiacode: { stack: '"Cascadia Code", "Cascadia Mono", Consolas, ui-monospace, monospace', platforms: ['windows'] },
    firacode: { stack: '"Fira Code", "JetBrains Mono", Consolas, ui-monospace, monospace', platforms: 'all' },
    hack: { stack: 'Hack, "JetBrains Mono", Consolas, ui-monospace, monospace', platforms: 'all' },
    ibmplexmono: { stack: '"IBM Plex Mono", "JetBrains Mono", Consolas, ui-monospace, monospace', platforms: 'all' },
    inconsolata: { stack: 'Inconsolata, "JetBrains Mono", Consolas, ui-monospace, monospace', platforms: 'all' },
    sourcecodepro: { stack: '"Source Code Pro", "JetBrains Mono", Consolas, Menlo, ui-monospace, monospace', platforms: 'all' },
  },
} as const satisfies FontStackMap

// ---------------------------------------------------------------------------
// 工具函数
// ---------------------------------------------------------------------------

export const DEFAULT_FONT_KEYS_BY_PLATFORM: Record<Platform, { latin: string; cjk: string; mono: string }> = {
  macos: { latin: 'charter', cjk: 'pingfang', mono: 'sfmono' },
  windows: { latin: 'cambria', cjk: 'yahei', mono: 'cascadiacode' },
  linux: { latin: 'googlesans', cjk: 'sourcehans', mono: 'jetbrains' },
}

export function getDefaultFontKeys(platform: Platform = currentPlatform) {
  return DEFAULT_FONT_KEYS_BY_PLATFORM[platform]
}

/** 系统字体 key 前缀（如 `sys:LXGW WenKai`），与预定义 key 区分。 */
export const SYSTEM_FONT_PREFIX = 'sys:'

export function isSystemFontKey(key: string): boolean {
  return key.startsWith(SYSTEM_FONT_PREFIX) && key.length > SYSTEM_FONT_PREFIX.length
}

export function makeSystemFontKey(family: string): string {
  return `${SYSTEM_FONT_PREFIX}${family}`
}

export function extractSystemFontFamily(key: string): string | null {
  return isSystemFontKey(key) ? key.slice(SYSTEM_FONT_PREFIX.length) : null
}

/** 安全包裹 CSS font-family 名称，转义反斜杠与双引号。 */
export function quoteFontFamily(family: string): string {
  const escaped = family.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
  return `"${escaped}"`
}

export function isFontAvailableOnPlatform(
  category: keyof typeof fontStacks,
  key: string,
  platform: Platform = currentPlatform,
): boolean {
  if (isSystemFontKey(key)) return true
  const entry = (fontStacks[category] as Record<string, FontEntry>)[key]
  if (!entry) return false
  return entry.platforms === 'all' || entry.platforms.includes(platform)
}

/**
 * 会在回退链中截胡 CJK 字形的 generic / 系统 UI 字体族。
 * 不仅包括尾部 serif / sans-serif，还包括栈中间的 system-ui / -apple-system / BlinkMacSystemFont：
 * 它们在各 OS 上都自带 CJK 映射，留在 latin 栈里会直接吞掉中文字符，导致切换英文字体时中文跟着变。
 */
const NON_FALLBACK_FAMILIES = new Set([
  'serif',
  'sans-serif',
  'monospace',
  'system-ui',
  '-apple-system',
  'blinkmacsystemfont',
  'cursive',
  'fantasy',
  'ui-serif',
  'ui-sans-serif',
  'ui-monospace',
  'ui-rounded',
  'math',
  'emoji',
  'fangsong',
])

/**
 * 去掉 font-family stack 中所有会截胡后续回退的 generic / 系统 UI 字体族。
 *
 * latin / mono 栈拼接 cjk 栈时，若保留 serif / sans-serif / system-ui / -apple-system 等，
 * 浏览器遇到 CJK 字符会直接命中系统默认字体，永远到不了用户选定的 CJK 字体栈。
 * CJK 栈保留自己的尾部 generic 作为最终兜底。始终保留至少一个家族名。
 */
function stripNonFallbackFamilies(stack: string): string {
  const parts = stack.split(',').map(p => p.trim()).filter(Boolean)
  const filtered = parts.filter(p => !NON_FALLBACK_FAMILIES.has(p.toLowerCase()))
  return (filtered.length > 0 ? filtered : parts.slice(0, 1)).join(', ')
}

// ---------------------------------------------------------------------------
// 构建函数
// ---------------------------------------------------------------------------

export interface FontStackResult {
  /** 正文字体族（latin + cjk 拼接），注入 --md-font-family */
  sans: string
  /** 等宽字体族，注入 --font-mono */
  mono: string
}

/**
 * 从三个字体 key 构建完整的 font-family stack。纯函数——无 DOM 访问。
 *
 * @param latinKey - latin 字体 key（fontStacks.latin 的键）
 * @param cjkKey - cjk 字体 key（fontStacks.cjk 的键）
 * @param monoKey - mono 字体 key（fontStacks.mono 的键）
 * @returns { sans, mono } 两个 CSS font-family 字符串
 */
function resolveCategoryStack(category: keyof typeof fontStacks, key: string): string {
  const sysFamily = extractSystemFontFamily(key)
  if (sysFamily) {
    const quoted = quoteFontFamily(sysFamily)
    if (category === 'cjk') return `${quoted}, ${fontStacks.cjk.system.stack}`
    if (category === 'mono') return `${quoted}, ui-monospace, monospace`
    return quoted
  }
  const entry =
    (fontStacks[category] as Record<string, FontEntry>)[key] ??
    fontStacks[category].system
  return entry.stack
}

export function buildFontStack(
  latinKey: string,
  cjkKey: string,
  monoKey: string,
): FontStackResult {
  const latinStack = resolveCategoryStack('latin', latinKey)
  const cjkStack = resolveCategoryStack('cjk', cjkKey)
  const monoStack = resolveCategoryStack('mono', monoKey)

  const cjkNamed = stripNonFallbackFamilies(cjkStack)

  return {
    sans: `${stripNonFallbackFamilies(latinStack)}, ${cjkStack}`,
    mono: `${stripNonFallbackFamilies(monoStack)}, ${cjkNamed}, ui-monospace, monospace`,
  }
}

