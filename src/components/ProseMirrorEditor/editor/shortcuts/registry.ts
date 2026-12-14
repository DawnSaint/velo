// 快捷键注册表(declarative registry)
//
// 设计目标(可维护 / 可扩展):
// 1. 新加快捷键 = 写 1 个 command + 在 bindings.ts 加 1 行 registerShortcut,不碰 EditorInner
// 2. 所有键位在 registry.ts / bindings.ts 一处可见,统一审视
// 3. command 是工厂函数(schema 参数化),不绑死 schema —— 测试 / 多实例可替换
// 4. 支持运行时自定义覆盖:buildShortcutKeymap 返回动态 Plugin,通过版本号缓存
//    keydownHandler,用户在设置页修改快捷键后即时生效,无需重建 EditorState。

import { keydownHandler } from 'prosemirror-keymap'
import { Plugin, type EditorState } from 'prosemirror-state'
import type { EditorView } from 'prosemirror-view'
import { flushMarkSourceEdit } from '../../plugins/markSourceEdit'
import { getActiveShortcutOverrides, getActiveShortcutVersion } from '@/stores/shortcuts'

// Dispatch 类型 prosemirror-state 和 prosemirror-view 都导出,这里从 prosemirror-state 拿
type Dispatch = (tr: import('prosemirror-state').Transaction) => void

export type ShortcutCommand = (
  state: EditorState,
  dispatch?: Dispatch,
  view?: EditorView,
) => boolean

export interface ShortcutSpec {
  /** 可选动作 id（对齐 src/utils/shortcuts.ts 的 SHORTCUT_DEFS），用于关联用户自定义覆盖 */
  id?: string
  /** prosemirror-keymap 兼容的主键字符串,如 'Mod-b' / 'Ctrl-1' / 'Shift-Tab' */
  key: string
  /** 可选附加默认键位（如表格行/列移动同时支持 Alt-Arrow 与 Mod-Shift-Arrow） */
  extraKeys?: readonly string[]
  /** 命令实现。接收 state,可选 dispatch / view;返回是否消费此快捷键 */
  command: ShortcutCommand
  /** 给人看的简短描述(后续命令面板 / tooltip 用)，支持函数以响应语言切换 */
  label: string | (() => string)
  /** 分组(text / block / table / system),仅作 UI 展示 */
  group: 'text' | 'block' | 'table' | 'system'
  /**
   * 可选 -- 与一个 TableAction 值绑定。右键表格菜单依此在当前菜单项旁展示该快捷键,
   * 未绑定 / 未注册的表格快捷键不在菜单里出现("如果有的话")。
   * 串型用 TableAction 魔术字符串,registry 不依赖 TableContextMenu 避免循环导入。
   */
  tableAction?: string
}

const _registry: ShortcutSpec[] = []
let _registryVersion = 0

/** 注册或覆盖同名快捷键(HMR 友好;同 id 或同 key 多次 register 时后者覆盖) */
export function registerShortcut(spec: ShortcutSpec): void {
  const existing = _registry.findIndex(s =>
    (spec.id && s.id === spec.id) || (!spec.id && !s.id && s.key === spec.key),
  )
  if (existing >= 0) _registry[existing] = spec
  else _registry.push(spec)
  _registryVersion += 1
}

export function getShortcuts(): readonly ShortcutSpec[] {
  return _registry
}

function resolveSpecKeys(spec: ShortcutSpec): readonly string[] {
  if (spec.id) {
    const overrides = getActiveShortcutOverrides()
    if (Object.prototype.hasOwnProperty.call(overrides, spec.id)) {
      return overrides[spec.id]
    }
  }
  return spec.extraKeys?.length ? [spec.key, ...spec.extraKeys] : [spec.key]
}

/**
 * 读取注册表,返回 tableAction → 当前生效主 prosemirror-key 字符串的映射。
 * 仅含声明了 tableAction 且至少绑定了 1 个键位的表格快捷键。
 */
export function getTableActionShortcutMap(): Record<string, string> {
  const map: Record<string, string> = {}
  for (const s of _registry) {
    if (!s.tableAction) continue
    const keys = resolveSpecKeys(s)
    if (keys.length > 0) map[s.tableAction] = keys[0]
  }
  return map
}

// 平台判定:Mac 走 ⌘ glyphs,其它平台走 Ctrl / Shift 字样(与 FootnoteNodeViews 一致)。
let _isMac: boolean | null = null
function isMac(): boolean {
  if (_isMac === null) {
    const p = (typeof navigator !== 'undefined' && (navigator.platform || navigator.userAgent)) || ''
    _isMac = /Mac|iPhone|iPad/.test(p)
  }
  return _isMac
}

/**
 * 把 prosemirror-keymap 字符串 (如 'Mod-Shift-Enter') 格式化成菜单展示串。
 *   Mac → '⌘+⇧+Enter'    非 Mac → 'Ctrl+Shift+Enter'
 */
export function formatShortcutKey(key: string): string {
  const tokens = key.split(/-(?!$)/)
  const labels = tokens.map((tok) => {
    if (tok === 'Mod') return isMac() ? '⌘' : 'Ctrl'
    if (tok === 'Shift') return isMac() ? '⇧' : 'Shift'
    if (tok === 'Alt') return isMac() ? '⌥' : 'Alt'
    const arrowMap: Record<string, string> = {
      ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
    }
    if (arrowMap[tok]) return arrowMap[tok]
    return tok.charAt(0).toUpperCase() + tok.slice(1)
  })
  return labels.join('+')
}

function buildKeymapBindings(): Record<string, ShortcutCommand> {
  const map: Record<string, ShortcutCommand> = {}
  for (const s of _registry) {
    // 带 tableAction 的表格操作快捷键一律走"整表 replaceWith"。执行前必须先结束
    // mark 源码编辑会话(光标在带 mark 的单元格里时它是开着的):否则那条 tr 会把
    // 会话的 [editFrom, editTo] 整体替换掉,apply 的 ±1 bias 把两端映射到新区间
    // 两侧之外 → 区间翻转 → commit 执行 delete(from > to),而 PM 的
    // Fragment.replace 是 cut(0,from)+content+cut(to)、不校验先后 → 把 [to,from)
    // 整段复制一遍(表现:表格下方多出一份同样的表格)。
    // 键盘路径没有预计算锚点,flush 后直接重读 view.state 即可;
    // 右键菜单 / insertHandle 各自有"flush + 锚点映射",不走这里。
    const cmd: ShortcutCommand = s.tableAction
      ? (state, dispatch, view) => {
          if (dispatch && view) flushMarkSourceEdit(view)
          return s.command(dispatch && view ? view.state : state, dispatch, view)
        }
      : s.command

    for (const key of resolveSpecKeys(s)) {
      map[key] = cmd
    }
  }
  return map
}

/**
 * 把 registry 转成动态 prosemirror-keymap Plugin。
 * 缓存 keydownHandler，仅当 shortcutsStore 版本或 registry 变化时按需重建，
 * 让用户在设置页修改快捷键后无需重建 EditorState 即可立即生效。
 */
export function buildShortcutKeymap() {
  let cachedOverrideVersion = -1
  let cachedRegVersion = -1
  let cachedHandler: ((view: EditorView, event: KeyboardEvent) => boolean) | null = null

  return new Plugin({
    props: {
      handleKeyDown(view, event) {
        const ov = getActiveShortcutVersion()
        if (!cachedHandler || ov !== cachedOverrideVersion || _registryVersion !== cachedRegVersion) {
          cachedHandler = keydownHandler(buildKeymapBindings())
          cachedOverrideVersion = ov
          cachedRegVersion = _registryVersion
        }
        return cachedHandler(view, event)
      },
    },
  })
}

/** 测试用:清空 registry */
export function _resetShortcutRegistry(): void {
  _registry.length = 0
  _registryVersion += 1
}
