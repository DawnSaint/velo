// 快捷键目录、规范化、事件匹配与格式化纯工具。
//
// 所有全局快捷键（useGlobalKeybindings）与编辑器快捷键（ProseMirror / CodeMirror）
// 的默认键位、分组与展示元数据统一收口于此；用户自定义覆盖由 stores/shortcuts.ts
// 持久化到 velo-settings.json。

import { isMacOS } from './platform'

export type ShortcutCategory = 'navigation' | 'file' | 'view' | 'text' | 'block' | 'table'

export type ShortcutScope = 'global' | 'editor'

export interface ShortcutCategoryMeta {
  id: ShortcutCategory
  title: string
}

export const SHORTCUT_CATEGORIES: readonly ShortcutCategoryMeta[] = [
  { id: 'navigation', title: '导航与搜索' },
  { id: 'file', title: '文件与窗口' },
  { id: 'view', title: '视图与模式' },
  { id: 'text', title: '文本格式' },
  { id: 'block', title: '块级与标题' },
  { id: 'table', title: '表格操作' },
] as const

export interface ShortcutDef {
  /** 稳定动作 id，同时作为 velo-settings.json 持久化覆盖的键 */
  id: string
  /** 设置页显示的动作名称 */
  label: string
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
    label: '快速打开文件',
    category: 'navigation',
    scope: 'global',
    defaultKeys: ['Mod-p'],
    keywords: ['quick open', 'file search', '文件搜索'],
  },
  {
    id: 'app.commandPalette',
    label: '打开命令面板',
    category: 'navigation',
    scope: 'global',
    defaultKeys: ['Mod-Shift-p'],
    keywords: ['command palette', '命令'],
  },
  {
    id: 'edit.find',
    label: '查找',
    category: 'navigation',
    scope: 'global',
    defaultKeys: ['Mod-f'],
    keywords: ['find', 'search', '搜索'],
  },
  {
    id: 'edit.replace',
    label: '替换',
    category: 'navigation',
    scope: 'global',
    defaultKeys: ['Mod-h'],
    keywords: ['replace', '查找替换'],
  },
  {
    id: 'workspace.search',
    label: '搜索工作区',
    category: 'navigation',
    scope: 'global',
    defaultKeys: ['Mod-Shift-f'],
    keywords: ['workspace search', 'global search', '全文搜索'],
  },
  {
    id: 'workspace.replace',
    label: '替换工作区',
    category: 'navigation',
    scope: 'global',
    defaultKeys: ['Mod-Shift-h'],
    keywords: ['workspace replace', '全局替换'],
  },

  // ---- 文件与窗口 ----
  {
    id: 'file.new',
    label: '新建文件',
    category: 'file',
    scope: 'global',
    defaultKeys: ['Mod-n'],
    keywords: ['new file', 'new document'],
  },
  {
    id: 'window.new',
    label: '新窗口',
    category: 'file',
    scope: 'global',
    defaultKeys: ['Mod-Shift-n'],
    keywords: ['new window'],
    tauriOnly: true,
  },
  {
    id: 'file.open',
    label: '打开文件',
    category: 'file',
    scope: 'global',
    defaultKeys: ['Mod-o'],
    keywords: ['open file'],
  },
  {
    id: 'file.save',
    label: '保存',
    category: 'file',
    scope: 'global',
    defaultKeys: ['Mod-s'],
    keywords: ['save'],
  },
  {
    id: 'file.saveAs',
    label: '另存为',
    category: 'file',
    scope: 'global',
    defaultKeys: ['Mod-Shift-s'],
    keywords: ['save as'],
  },
  {
    id: 'file.export',
    label: '导出',
    category: 'file',
    scope: 'global',
    defaultKeys: ['Mod-Shift-e'],
    keywords: ['export', 'pdf', 'html', 'docx'],
  },
  {
    id: 'settings.open',
    label: '打开设置',
    category: 'file',
    scope: 'global',
    defaultKeys: ['Mod-,'],
    keywords: ['settings', 'preferences', '偏好'],
  },

  // ---- 视图与模式 ----
  {
    id: 'editor.toggleSource',
    label: '切换源码模式',
    category: 'view',
    scope: 'global',
    defaultKeys: ['Mod-`'],
    keywords: ['source mode', 'wysiwyg', 'markdown'],
  },
  {
    id: 'editor.readMode',
    label: '阅读模式',
    category: 'view',
    scope: 'global',
    defaultKeys: ['Mod-Shift-r'],
    keywords: ['read mode', 'read only', '只读'],
  },
  {
    id: 'editor.focusMode',
    label: '专注模式',
    category: 'view',
    scope: 'global',
    defaultKeys: ['F8'],
    keywords: ['focus mode'],
  },
  {
    id: 'editor.typewriterMode',
    label: '打字机模式',
    category: 'view',
    scope: 'global',
    defaultKeys: ['F9'],
    keywords: ['typewriter mode'],
  },
  {
    id: 'window.fullscreen',
    label: '全屏模式',
    category: 'view',
    scope: 'global',
    defaultKeys: ['F11'],
    keywords: ['fullscreen'],
    tauriOnly: true,
  },
  {
    id: 'view.zoomIn',
    label: '放大视图',
    category: 'view',
    scope: 'global',
    defaultKeys: ['Mod-Shift-='],
    keywords: ['zoom in', '放大', '缩放'],
  },
  {
    id: 'view.zoomOut',
    label: '缩小视图',
    category: 'view',
    scope: 'global',
    defaultKeys: ['Mod-Shift--'],
    keywords: ['zoom out', '缩小', '缩放'],
  },
  {
    id: 'view.zoomReset',
    label: '重置缩放',
    category: 'view',
    scope: 'global',
    defaultKeys: ['Mod-Shift-0'],
    keywords: ['zoom reset', '重置', '缩放'],
  },

  // ---- 文本格式 ----
  {
    id: 'format.bold',
    label: '加粗',
    category: 'text',
    scope: 'editor',
    defaultKeys: ['Mod-b'],
    keywords: ['bold', 'strong', '粗体'],
  },
  {
    id: 'format.italic',
    label: '斜体',
    category: 'text',
    scope: 'editor',
    defaultKeys: ['Mod-i'],
    keywords: ['italic', 'emphasis'],
  },
  {
    id: 'format.strike',
    label: '删除线',
    category: 'text',
    scope: 'editor',
    defaultKeys: ['Mod-Shift-x'],
    keywords: ['strikethrough', 'strike'],
  },
  {
    id: 'format.highlight',
    label: '高亮',
    category: 'text',
    scope: 'editor',
    defaultKeys: ['Mod-Alt-h'],
    keywords: ['highlight', 'mark'],
  },
  {
    id: 'format.underline',
    label: '下划线',
    category: 'text',
    scope: 'editor',
    defaultKeys: ['Mod-u'],
    keywords: ['underline'],
  },
  {
    id: 'format.superscript',
    label: '上标',
    category: 'text',
    scope: 'editor',
    defaultKeys: ['Mod-Alt-.'],
    keywords: ['superscript', 'sup'],
  },
  {
    id: 'format.subscript',
    label: '下标',
    category: 'text',
    scope: 'editor',
    defaultKeys: ['Mod-Alt-,'],
    keywords: ['subscript', 'sub'],
  },
  {
    id: 'format.clear',
    label: '清除格式',
    category: 'text',
    scope: 'editor',
    defaultKeys: ['Mod-\\'],
    keywords: ['clear format', 'plain text'],
  },
  {
    id: 'format.link',
    label: '插入链接',
    category: 'text',
    scope: 'editor',
    defaultKeys: ['Mod-k'],
    keywords: ['link', 'url', '超链接'],
  },
  {
    id: 'format.image',
    label: '插入图片',
    category: 'text',
    scope: 'editor',
    defaultKeys: ['Mod-Shift-i'],
    keywords: ['image', 'picture'],
  },
  {
    id: 'format.cjk',
    label: '格式化排版',
    category: 'text',
    scope: 'editor',
    defaultKeys: ['Mod-Shift-l'],
    keywords: ['cjk', 'format', '排版', '中英文'],
  },

  // ---- 块级与标题 ----
  {
    id: 'block.paragraph',
    label: '段落',
    category: 'block',
    scope: 'editor',
    defaultKeys: ['Mod-0'],
    keywords: ['paragraph', '正文'],
  },
  {
    id: 'block.heading1',
    label: '标题 1',
    category: 'block',
    scope: 'editor',
    defaultKeys: ['Mod-1'],
    keywords: ['heading 1', 'h1'],
  },
  {
    id: 'block.heading2',
    label: '标题 2',
    category: 'block',
    scope: 'editor',
    defaultKeys: ['Mod-2'],
    keywords: ['heading 2', 'h2'],
  },
  {
    id: 'block.heading3',
    label: '标题 3',
    category: 'block',
    scope: 'editor',
    defaultKeys: ['Mod-3'],
    keywords: ['heading 3', 'h3'],
  },
  {
    id: 'block.heading4',
    label: '标题 4',
    category: 'block',
    scope: 'editor',
    defaultKeys: ['Mod-4'],
    keywords: ['heading 4', 'h4'],
  },
  {
    id: 'block.heading5',
    label: '标题 5',
    category: 'block',
    scope: 'editor',
    defaultKeys: ['Mod-5'],
    keywords: ['heading 5', 'h5'],
  },
  {
    id: 'block.heading6',
    label: '标题 6',
    category: 'block',
    scope: 'editor',
    defaultKeys: ['Mod-6'],
    keywords: ['heading 6', 'h6'],
  },
  {
    id: 'block.promoteHeading',
    label: '提升标题级别',
    category: 'block',
    scope: 'editor',
    defaultKeys: ['Mod-='],
    keywords: ['promote heading', 'heading up'],
  },
  {
    id: 'block.demoteHeading',
    label: '降低标题级别',
    category: 'block',
    scope: 'editor',
    defaultKeys: ['Mod--'],
    keywords: ['demote heading', 'heading down'],
  },
  {
    id: 'block.orderedList',
    label: '有序列表',
    category: 'block',
    scope: 'editor',
    defaultKeys: ['Mod-Shift-7'],
    keywords: ['ordered list', 'ol', '编号'],
  },
  {
    id: 'block.bulletList',
    label: '无序列表',
    category: 'block',
    scope: 'editor',
    defaultKeys: ['Mod-Shift-8'],
    keywords: ['bullet list', 'ul', '项目符号'],
  },
  {
    id: 'block.blockquote',
    label: '引用',
    category: 'block',
    scope: 'editor',
    defaultKeys: ['Mod-Shift->'],
    keywords: ['blockquote', 'quote'],
  },
  {
    id: 'block.codeBlock',
    label: '代码块',
    category: 'block',
    scope: 'editor',
    defaultKeys: ['Mod-Shift-c'],
    keywords: ['code block', 'fence'],
  },

  // ---- 表格操作 ----
  {
    id: 'table.insert',
    label: '插入表格',
    category: 'table',
    scope: 'editor',
    defaultKeys: ['Mod-t'],
    keywords: ['insert table'],
  },
  {
    id: 'table.addRowAfter',
    label: '表格：下方插入行',
    category: 'table',
    scope: 'editor',
    defaultKeys: ['Mod-Enter'],
    keywords: ['table row after', 'add row'],
  },
  {
    id: 'table.addRowBefore',
    label: '表格：上方插入行',
    category: 'table',
    scope: 'editor',
    defaultKeys: ['Mod-Shift-Enter'],
    keywords: ['table row before'],
  },
  {
    id: 'table.deleteRow',
    label: '表格：删除当前行',
    category: 'table',
    scope: 'editor',
    defaultKeys: ['Mod-Backspace'],
    keywords: ['table delete row'],
  },
  {
    id: 'table.deleteColumn',
    label: '表格：删除当前列',
    category: 'table',
    scope: 'editor',
    defaultKeys: ['Mod-Shift-Backspace'],
    keywords: ['table delete column'],
  },
  {
    id: 'table.moveRowUp',
    label: '表格：上移行',
    category: 'table',
    scope: 'editor',
    defaultKeys: ['Alt-ArrowUp', 'Mod-Shift-ArrowUp'],
    keywords: ['table move row up'],
  },
  {
    id: 'table.moveRowDown',
    label: '表格：下移行',
    category: 'table',
    scope: 'editor',
    defaultKeys: ['Alt-ArrowDown', 'Mod-Shift-ArrowDown'],
    keywords: ['table move row down'],
  },
  {
    id: 'table.moveColumnLeft',
    label: '表格：左移列',
    category: 'table',
    scope: 'editor',
    defaultKeys: ['Alt-ArrowLeft', 'Mod-Shift-ArrowLeft'],
    keywords: ['table move column left'],
  },
  {
    id: 'table.moveColumnRight',
    label: '表格：右移列',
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
  let mainKey = ''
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
