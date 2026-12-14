// 快捷键目录、规范化、事件匹配与格式化纯工具。
//
// 所有全局快捷键（useGlobalKeybindings）与编辑器快捷键（ProseMirror / CodeMirror）
// 的默认键位、分组与展示元数据统一收口于此；用户自定义覆盖由 stores/shortcuts.ts
// 持久化到 velo-settings.json。

import { isMacOS } from './platform'
import type { MessageKey } from '@/i18n'

type ShortcutCategory = 'navigation' | 'file' | 'view' | 'text' | 'block' | 'table'

type ShortcutScope = 'global' | 'editor'

export interface ShortcutCategoryMeta {
  id: ShortcutCategory
  titleKey: MessageKey
}

export const SHORTCUT_CATEGORIES: readonly ShortcutCategoryMeta[] = [
  { id: 'navigation', titleKey: 'settings.shortcuts.categories.navigation' },
  { id: 'file', titleKey: 'settings.shortcuts.categories.file' },
  { id: 'view', titleKey: 'settings.shortcuts.categories.view' },
  { id: 'text', titleKey: 'settings.shortcuts.categories.text' },
  { id: 'block', titleKey: 'settings.shortcuts.categories.block' },
  { id: 'table', titleKey: 'settings.shortcuts.categories.table' },
] as const

export interface ShortcutDef {
  /** 稳定动作 id，同时作为 velo-settings.json 持久化覆盖的键 */
  id: string
  /** 设置页显示的动作名称 i18n key */
  labelKey: MessageKey
  /** 所属分组 */
  category: ShortcutCategory
  /** 作用域：global = 窗口级捕获；editor = 编辑器聚焦时生效 */
  scope: ShortcutScope
  /** 默认快捷键列表（canonical keySpec，如 'Mod-b' / 'Mod-Shift-p' / 'F8'） */
  defaultKeys: readonly string[]
  /** 搜索别名（英文 / 常用词） */
  keywords: readonly string[]
  /** 仅桌面端（Tauri）展示 */
  tauriOnly?: boolean
}

export const SHORTCUT_DEFS: readonly ShortcutDef[] = [
  // ---- 导航与搜索 ----
  {
    id: 'workspace.quickOpen',
    labelKey: 'settings.shortcuts.actions.quickOpen',
    category: 'navigation',
    scope: 'global',
    defaultKeys: ['Mod-p'],
    keywords: ['quick open', 'file search', '文件搜索'],
  },
  {
    id: 'app.commandPalette',
    labelKey: 'settings.shortcuts.actions.commandPalette',
    category: 'navigation',
    scope: 'global',
    defaultKeys: ['Mod-Shift-p'],
    keywords: ['command palette', '命令'],
  },
  {
    id: 'edit.find',
    labelKey: 'settings.shortcuts.actions.find',
    category: 'navigation',
    scope: 'global',
    defaultKeys: ['Mod-f'],
    keywords: ['find', 'search', '搜索'],
  },
  {
    id: 'edit.replace',
    labelKey: 'settings.shortcuts.actions.replace',
    category: 'navigation',
    scope: 'global',
    defaultKeys: ['Mod-h'],
    keywords: ['replace', '查找替换'],
  },
  {
    id: 'workspace.search',
    labelKey: 'settings.shortcuts.actions.workspaceSearch',
    category: 'navigation',
    scope: 'global',
    defaultKeys: ['Mod-Shift-f'],
    keywords: ['workspace search', 'global search', '全文搜索'],
  },
  {
    id: 'workspace.replace',
    labelKey: 'settings.shortcuts.actions.workspaceReplace',
    category: 'navigation',
    scope: 'global',
    defaultKeys: ['Mod-Shift-h'],
    keywords: ['workspace replace', '全局替换'],
  },

  // ---- 文件与窗口 ----
  {
    id: 'file.new',
    labelKey: 'settings.shortcuts.actions.fileNew',
    category: 'file',
    scope: 'global',
    defaultKeys: ['Mod-n'],
    keywords: ['new file', 'new document'],
  },
  {
    id: 'window.new',
    labelKey: 'settings.shortcuts.actions.windowNew',
    category: 'file',
    scope: 'global',
    defaultKeys: ['Mod-Shift-n'],
    keywords: ['new window'],
    tauriOnly: true,
  },
  {
    id: 'file.open',
    labelKey: 'settings.shortcuts.actions.fileOpen',
    category: 'file',
    scope: 'global',
    defaultKeys: ['Mod-o'],
    keywords: ['open file'],
  },
  {
    id: 'file.save',
    labelKey: 'settings.shortcuts.actions.fileSave',
    category: 'file',
    scope: 'global',
    defaultKeys: ['Mod-s'],
    keywords: ['save'],
  },
  {
    id: 'file.saveAs',
    labelKey: 'settings.shortcuts.actions.fileSaveAs',
    category: 'file',
    scope: 'global',
    defaultKeys: ['Mod-Shift-s'],
    keywords: ['save as'],
  },
  {
    id: 'file.export',
    labelKey: 'settings.shortcuts.actions.fileExport',
    category: 'file',
    scope: 'global',
    defaultKeys: ['Mod-Shift-e'],
    keywords: ['export', 'pdf', 'html', 'docx'],
  },
  {
    id: 'settings.open',
    labelKey: 'settings.shortcuts.actions.settingsOpen',
    category: 'file',
    scope: 'global',
    defaultKeys: ['Mod-,'],
    keywords: ['settings', 'preferences', '偏好'],
  },

  // ---- 视图与模式 ----
  {
    id: 'editor.toggleSource',
    labelKey: 'settings.shortcuts.actions.toggleSource',
    category: 'view',
    scope: 'global',
    defaultKeys: ['Mod-`'],
    keywords: ['source mode', 'wysiwyg', 'markdown'],
  },
  {
    id: 'editor.readMode',
    labelKey: 'settings.shortcuts.actions.readMode',
    category: 'view',
    scope: 'global',
    defaultKeys: ['Mod-Shift-r'],
    keywords: ['read mode', 'read only', '只读'],
  },
  {
    id: 'editor.focusMode',
    labelKey: 'settings.shortcuts.actions.focusMode',
    category: 'view',
    scope: 'global',
    defaultKeys: ['F8'],
    keywords: ['focus mode'],
  },
  {
    id: 'editor.typewriterMode',
    labelKey: 'settings.shortcuts.actions.typewriterMode',
    category: 'view',
    scope: 'global',
    defaultKeys: ['F9'],
    keywords: ['typewriter mode'],
  },
  {
    id: 'window.fullscreen',
    labelKey: 'settings.shortcuts.actions.fullscreen',
    category: 'view',
    scope: 'global',
    defaultKeys: ['F11'],
    keywords: ['fullscreen'],
    tauriOnly: true,
  },
  {
    id: 'view.zoomIn',
    labelKey: 'settings.shortcuts.actions.zoomIn',
    category: 'view',
    scope: 'global',
    defaultKeys: ['Mod-Shift-='],
    keywords: ['zoom in', '放大', '缩放'],
  },
  {
    id: 'view.zoomOut',
    labelKey: 'settings.shortcuts.actions.zoomOut',
    category: 'view',
    scope: 'global',
    defaultKeys: ['Mod-Shift--'],
    keywords: ['zoom out', '缩小', '缩放'],
  },
  {
    id: 'view.zoomReset',
    labelKey: 'settings.shortcuts.actions.zoomReset',
    category: 'view',
    scope: 'global',
    defaultKeys: ['Mod-Shift-0'],
    keywords: ['zoom reset', '重置', '缩放'],
  },

  // ---- 文本格式 ----
  {
    id: 'format.bold',
    labelKey: 'settings.shortcuts.actions.bold',
    category: 'text',
    scope: 'editor',
    defaultKeys: ['Mod-b'],
    keywords: ['bold', 'strong', '粗体'],
  },
  {
    id: 'format.italic',
    labelKey: 'settings.shortcuts.actions.italic',
    category: 'text',
    scope: 'editor',
    defaultKeys: ['Mod-i'],
    keywords: ['italic', 'emphasis'],
  },
  {
    id: 'format.strike',
    labelKey: 'settings.shortcuts.actions.strike',
    category: 'text',
    scope: 'editor',
    defaultKeys: ['Mod-Shift-x'],
    keywords: ['strikethrough', 'strike'],
  },
  {
    id: 'format.highlight',
    labelKey: 'settings.shortcuts.actions.highlight',
    category: 'text',
    scope: 'editor',
    defaultKeys: ['Mod-Alt-h'],
    keywords: ['highlight', 'mark'],
  },
  {
    id: 'format.underline',
    labelKey: 'settings.shortcuts.actions.underline',
    category: 'text',
    scope: 'editor',
    defaultKeys: ['Mod-u'],
    keywords: ['underline'],
  },
  {
    id: 'format.superscript',
    labelKey: 'settings.shortcuts.actions.superscript',
    category: 'text',
    scope: 'editor',
    defaultKeys: ['Mod-Alt-.'],
    keywords: ['superscript', 'sup'],
  },
  {
    id: 'format.subscript',
    labelKey: 'settings.shortcuts.actions.subscript',
    category: 'text',
    scope: 'editor',
    defaultKeys: ['Mod-Alt-,'],
    keywords: ['subscript', 'sub'],
  },
  {
    id: 'format.clear',
    labelKey: 'settings.shortcuts.actions.clearFormat',
    category: 'text',
    scope: 'editor',
    defaultKeys: ['Mod-\\'],
    keywords: ['clear format', 'plain text'],
  },
  {
    id: 'format.link',
    labelKey: 'settings.shortcuts.actions.link',
    category: 'text',
    scope: 'editor',
    defaultKeys: ['Mod-k'],
    keywords: ['link', 'url', '超链接'],
  },
  {
    id: 'format.image',
    labelKey: 'settings.shortcuts.actions.image',
    category: 'text',
    scope: 'editor',
    defaultKeys: ['Mod-Shift-i'],
    keywords: ['image', 'picture'],
  },
  {
    id: 'format.cjk',
    labelKey: 'settings.shortcuts.actions.cjkFormat',
    category: 'text',
    scope: 'editor',
    defaultKeys: ['Mod-Shift-l'],
    keywords: ['cjk', 'format', '排版', '中英文'],
  },

  // ---- 块级与标题 ----
  {
    id: 'block.paragraph',
    labelKey: 'settings.shortcuts.actions.paragraph',
    category: 'block',
    scope: 'editor',
    defaultKeys: ['Mod-0'],
    keywords: ['paragraph', '正文'],
  },
  {
    id: 'block.heading1',
    labelKey: 'settings.shortcuts.actions.heading1',
    category: 'block',
    scope: 'editor',
    defaultKeys: ['Mod-1'],
    keywords: ['heading 1', 'h1'],
  },
  {
    id: 'block.heading2',
    labelKey: 'settings.shortcuts.actions.heading2',
    category: 'block',
    scope: 'editor',
    defaultKeys: ['Mod-2'],
    keywords: ['heading 2', 'h2'],
  },
  {
    id: 'block.heading3',
    labelKey: 'settings.shortcuts.actions.heading3',
    category: 'block',
    scope: 'editor',
    defaultKeys: ['Mod-3'],
    keywords: ['heading 3', 'h3'],
  },
  {
    id: 'block.heading4',
    labelKey: 'settings.shortcuts.actions.heading4',
    category: 'block',
    scope: 'editor',
    defaultKeys: ['Mod-4'],
    keywords: ['heading 4', 'h4'],
  },
  {
    id: 'block.heading5',
    labelKey: 'settings.shortcuts.actions.heading5',
    category: 'block',
    scope: 'editor',
    defaultKeys: ['Mod-5'],
    keywords: ['heading 5', 'h5'],
  },
  {
    id: 'block.heading6',
    labelKey: 'settings.shortcuts.actions.heading6',
    category: 'block',
    scope: 'editor',
    defaultKeys: ['Mod-6'],
    keywords: ['heading 6', 'h6'],
  },
  {
    id: 'block.promoteHeading',
    labelKey: 'settings.shortcuts.actions.promoteHeading',
    category: 'block',
    scope: 'editor',
    defaultKeys: ['Mod-='],
    keywords: ['promote heading', 'heading up'],
  },
  {
    id: 'block.demoteHeading',
    labelKey: 'settings.shortcuts.actions.demoteHeading',
    category: 'block',
    scope: 'editor',
    defaultKeys: ['Mod--'],
    keywords: ['demote heading', 'heading down'],
  },
  {
    id: 'block.orderedList',
    labelKey: 'settings.shortcuts.actions.orderedList',
    category: 'block',
    scope: 'editor',
    defaultKeys: ['Mod-Shift-7'],
    keywords: ['ordered list', 'ol', '编号'],
  },
  {
    id: 'block.bulletList',
    labelKey: 'settings.shortcuts.actions.bulletList',
    category: 'block',
    scope: 'editor',
    defaultKeys: ['Mod-Shift-8'],
    keywords: ['bullet list', 'ul', '项目符号'],
  },
  {
    id: 'block.blockquote',
    labelKey: 'settings.shortcuts.actions.blockquote',
    category: 'block',
    scope: 'editor',
    defaultKeys: ['Mod-Shift->'],
    keywords: ['blockquote', 'quote'],
  },
  {
    id: 'block.codeBlock',
    labelKey: 'settings.shortcuts.actions.codeBlock',
    category: 'block',
    scope: 'editor',
    defaultKeys: ['Mod-Shift-c'],
    keywords: ['code block', 'fence'],
  },

  // ---- 表格操作 ----
  {
    id: 'table.insert',
    labelKey: 'settings.shortcuts.actions.tableInsert',
    category: 'table',
    scope: 'editor',
    defaultKeys: ['Mod-t'],
    keywords: ['insert table'],
  },
  {
    id: 'table.addRowAfter',
    labelKey: 'settings.shortcuts.actions.tableAddRowAfter',
    category: 'table',
    scope: 'editor',
    defaultKeys: ['Mod-Enter'],
    keywords: ['table row after', 'add row'],
  },
  {
    id: 'table.addRowBefore',
    labelKey: 'settings.shortcuts.actions.tableAddRowBefore',
    category: 'table',
    scope: 'editor',
    defaultKeys: ['Mod-Shift-Enter'],
    keywords: ['table row before'],
  },
  {
    id: 'table.deleteRow',
    labelKey: 'settings.shortcuts.actions.tableDeleteRow',
    category: 'table',
    scope: 'editor',
    defaultKeys: ['Mod-Backspace'],
    keywords: ['table delete row'],
  },
  {
    id: 'table.deleteColumn',
    labelKey: 'settings.shortcuts.actions.tableDeleteColumn',
    category: 'table',
    scope: 'editor',
    defaultKeys: ['Mod-Shift-Backspace'],
    keywords: ['table delete column'],
  },
  {
    id: 'table.moveRowUp',
    labelKey: 'settings.shortcuts.actions.tableMoveRowUp',
    category: 'table',
    scope: 'editor',
    defaultKeys: ['Alt-ArrowUp', 'Mod-Shift-ArrowUp'],
    keywords: ['table move row up'],
  },
  {
    id: 'table.moveRowDown',
    labelKey: 'settings.shortcuts.actions.tableMoveRowDown',
    category: 'table',
    scope: 'editor',
    defaultKeys: ['Alt-ArrowDown', 'Mod-Shift-ArrowDown'],
    keywords: ['table move row down'],
  },
  {
    id: 'table.moveColumnLeft',
    labelKey: 'settings.shortcuts.actions.tableMoveColumnLeft',
    category: 'table',
    scope: 'editor',
    defaultKeys: ['Alt-ArrowLeft', 'Mod-Shift-ArrowLeft'],
    keywords: ['table move column left'],
  },
  {
    id: 'table.moveColumnRight',
    labelKey: 'settings.shortcuts.actions.tableMoveColumnRight',
    category: 'table',
    scope: 'editor',
    defaultKeys: ['Alt-ArrowRight', 'Mod-Shift-ArrowRight'],
    keywords: ['table move column right'],
  },
] as const

export const SHORTCUT_DEF_MAP: ReadonlyMap<string, ShortcutDef> = new Map(
  SHORTCUT_DEFS.map(def => [def.id, def]),
)

// ========== 键位规范化 / 解析 / 匹配 / 格式化 ==========

interface ParsedKeySpec {
  mod: boolean
  ctrl: boolean
  alt: boolean
  shift: boolean
  /** 规范化后的主键名（字母小写、特殊键首字母大写如 Enter / ArrowUp / F8） */
  key: string
}

const MODIFIER_KEYS = new Set([
  'Control', 'Shift', 'Alt', 'Meta', 'OS', 'AltGraph',
  'CapsLock', 'NumLock', 'ScrollLock', 'Dead', 'Process', 'Unidentified',
])

const CODE_TO_KEY: Record<string, string> = {
  Equal: '=',
  Minus: '-',
  Backquote: '`',
  Backslash: '\\',
  BracketLeft: '[',
  BracketRight: ']',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Space: 'Space',
}

const KEY_TO_CODES: Record<string, readonly string[]> = {
  '=': ['Equal'],
  '+': ['Equal', 'NumpadAdd'],
  '-': ['Minus', 'NumpadSubtract'],
  '_': ['Minus'],
  '`': ['Backquote'],
  '~': ['Backquote'],
  '\\': ['Backslash'],
  '[': ['BracketLeft'],
  ']': ['BracketRight'],
  ';': ['Semicolon'],
  "'": ['Quote'],
  ',': ['Comma'],
  '<': ['Comma'],
  '.': ['Period'],
  '>': ['Period'],
  '/': ['Slash'],
  'Space': ['Space'],
}

const SPECIAL_KEY_NAMES: Record<string, string> = {
  enter: 'Enter',
  backspace: 'Backspace',
  delete: 'Delete',
  tab: 'Tab',
  space: 'Space',
  ' ': 'Space',
  escape: 'Escape',
  arrowup: 'ArrowUp',
  arrowdown: 'ArrowDown',
  arrowleft: 'ArrowLeft',
  arrowright: 'ArrowRight',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  insert: 'Insert',
}

const FUNCTION_KEY_RE = /^F([1-9]|1[0-2])$/i

function normalizeMainKey(raw: string): string {
  if (!raw) return ''
  const lower = raw.toLowerCase()
  if (SPECIAL_KEY_NAMES[lower]) return SPECIAL_KEY_NAMES[lower]
  if (FUNCTION_KEY_RE.test(raw)) return raw.toUpperCase()
  if (raw.length === 1) return raw.toLowerCase()
  return raw.charAt(0).toUpperCase() + raw.slice(1)
}

/** 解析 canonical 或兼容格式的快捷键字符串（支持 Mod-- 等末尾为 '-' 的键位）。 */
export function parseKeySpec(spec: string): ParsedKeySpec | null {
  if (!spec || typeof spec !== 'string') return null
  const parts = spec.trim().split(/-(?!$)/)
  if (parts.length === 0) return null
  const rawKey = parts[parts.length - 1]
  if (!rawKey) return null

  let mod = false
  let ctrl = false
  let alt = false
  let shift = false

  for (let i = 0; i < parts.length - 1; i++) {
    const m = parts[i].toLowerCase()
    if (m === 'mod') mod = true
    else if (m === 'ctrl' || m === 'control' || m === 'c') ctrl = true
    else if (m === 'alt' || m === 'option' || m === 'a') alt = true
    else if (m === 'shift' || m === 's') shift = true
    else if (m === 'cmd' || m === 'meta' || m === 'm') mod = true
    else return null
  }

  const key = normalizeMainKey(rawKey)
  if (!key) return null
  return { mod, ctrl, alt, shift, key }
}

/** 将任意合法快捷键字符串规范化为标准顺序：Mod-Ctrl-Alt-Shift-<key>。 */
export function normalizeKeySpec(spec: string): string {
  const parsed = parseKeySpec(spec)
  if (!parsed) return spec
  const tokens: string[] = []
  if (parsed.mod) tokens.push('Mod')
  if (parsed.ctrl) tokens.push('Ctrl')
  if (parsed.alt) tokens.push('Alt')
  if (parsed.shift) tokens.push('Shift')
  tokens.push(parsed.key)
  return tokens.join('-')
}

/**
 * 将录制期的 KeyboardEvent 转为 canonical keySpec。
 * - 纯修饰键 / 无法识别键 / 单独的可打印字符（无 Ctrl/Meta/Alt 修饰且非 F1-F12）→ 返回 null。
 * - Escape（无修饰）不在此处视为合法快捷键，由调用方取消录制。
 */
export function keyboardEventToKeySpec(e: KeyboardEvent, mac = isMacOS): string | null {
  if (MODIFIER_KEYS.has(e.key)) return null

  const mod = mac ? e.metaKey : e.ctrlKey
  const ctrl = mac ? e.ctrlKey : false
  const alt = e.altKey
  const shift = e.shiftKey

  // 从 e.code 优先提取字母 / 数字 / 标点，避免 Shift 或 macOS Option 改变 e.key 字符
  let mainKey: string
  if (e.code && /^Key([A-Z])$/.test(e.code)) {
    mainKey = e.code.slice(3).toLowerCase()
  }
  else if (e.code && /^Digit([0-9])$/.test(e.code)) {
    mainKey = e.code.slice(5)
  }
  else if (e.code && CODE_TO_KEY[e.code]) {
    mainKey = CODE_TO_KEY[e.code]
  }
  else if (FUNCTION_KEY_RE.test(e.key)) {
    mainKey = e.key.toUpperCase()
  }
  else if (SPECIAL_KEY_NAMES[e.key.toLowerCase()]) {
    mainKey = SPECIAL_KEY_NAMES[e.key.toLowerCase()]
  }
  else if (e.key.length === 1) {
    mainKey = e.key.toLowerCase()
  }
  else {
    return null
  }

  if (mainKey === 'Escape' && !mod && !ctrl && !alt && !shift) return null

  const isFunctionKey = FUNCTION_KEY_RE.test(mainKey)
  // 非功能键必须带至少一个主修饰键（Mod / Ctrl / Alt），避免误绑普通输入键
  if (!isFunctionKey && !mod && !ctrl && !alt) return null

  const tokens: string[] = []
  if (mod) tokens.push('Mod')
  if (ctrl) tokens.push('Ctrl')
  if (alt) tokens.push('Alt')
  if (shift) tokens.push('Shift')
  tokens.push(mainKey)
  return tokens.join('-')
}

/** 判断 KeyboardEvent 是否匹配给定的 keySpec（用于全局快捷键分发）。 */
export function matchesShortcutEvent(e: KeyboardEvent, spec: string, mac = isMacOS): boolean {
  const parsed = parseKeySpec(spec)
  if (!parsed) return false

  // 修饰键精确匹配
  const expectMeta = mac ? parsed.mod : false
  const expectCtrl = mac ? parsed.ctrl : (parsed.mod || parsed.ctrl)
  if (e.metaKey !== expectMeta) return false
  if (e.ctrlKey !== expectCtrl) return false
  if (e.altKey !== parsed.alt) return false
  if (e.shiftKey !== parsed.shift) return false

  // 主键匹配：先比对规范化 e.key，再按 e.code 回退（处理 Shift+= / Shift+- / Shift+0 / macOS Alt 变体）
  const eventKey = normalizeMainKey(e.key)
  if (eventKey === parsed.key) return true

  if (e.code) {
    if (parsed.key.length === 1 && parsed.key >= 'a' && parsed.key <= 'z') {
      if (e.code === `Key${parsed.key.toUpperCase()}`) return true
    }
    if (parsed.key.length === 1 && parsed.key >= '0' && parsed.key <= '9') {
      if (e.code === `Digit${parsed.key}`) return true
    }
    const codes = KEY_TO_CODES[parsed.key]
    if (codes && codes.includes(e.code)) return true
  }

  return false
}

const ARROW_LABELS: Record<string, string> = {
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
}

/** 将 keySpec 转为展示用 token 数组（如 ['Ctrl', 'Shift', 'P'] 或 ['⌘', '⇧', 'P']）。 */
export function formatShortcutTokens(spec: string, mac = isMacOS): string[] {
  const parsed = parseKeySpec(spec)
  if (!parsed) return [spec]

  const out: string[] = []
  if (parsed.mod) out.push(mac ? '⌘' : 'Ctrl')
  if (parsed.ctrl) out.push(mac ? '⌃' : 'Ctrl')
  if (parsed.alt) out.push(mac ? '⌥' : 'Alt')
  if (parsed.shift) out.push(mac ? '⇧' : 'Shift')

  if (ARROW_LABELS[parsed.key]) {
    out.push(ARROW_LABELS[parsed.key])
  }
  else if (parsed.key.length === 1) {
    out.push(parsed.key.toUpperCase())
  }
  else {
    out.push(parsed.key)
  }
  return out
}

/** 紧凑展示格式，用于菜单与命令面板（如 'Ctrl+Shift+P' / '⌘+⇧+P'）。 */
export function formatShortcutLabel(spec: string, mac = isMacOS): string {
  return formatShortcutTokens(spec, mac).join('+')
}
