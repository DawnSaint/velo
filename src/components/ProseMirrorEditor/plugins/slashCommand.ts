// 行首 `/` 斜杠命令（功能速览）ProseMirror 插件。
//
// 用户在空段落行首键入 `/` 时激活，状态由 EditorState 推导，
// 浮层 UI 通过回调交给 Vue 组件（SlashCommandMenu.vue）渲染，
// 从而直接消费 @lucide/vue 图标与自绘 SVG，保持与 EditorContextMenu 同范式。
//
// 行为要点：
// - 仅在 paragraph 行首（整段匹配 `/^\/([^\s]*)$/` 且光标在段末）触发
// - 不在 code mark 或源码编辑 session（mark / html / emoji）内激活
// - query 为空时在 `/` 后挂 `Decoration.widget` 渲染浅灰行内占位「输入关键词」
// - handleKeyDown 拦截 ArrowUp/Down/Enter/Tab/Escape（IME 组合态不抢键）
// - 排在 CANONICAL_PLUGIN_ORDER 的 Suggest 段，确保早于 Enter keymap

import { Plugin, PluginKey, type EditorState } from 'prosemirror-state'
import { Decoration, DecorationSet, type EditorView } from 'prosemirror-view'
import { markSourceEditKey } from './markSourceEdit'
import { htmlSourceEditKey } from './htmlSourceEdit'
import { emojiSourceEditKey } from './emojiSourceEdit'
import {
  executeSlashCommand,
  filterSlashCommands,
  type SlashCommandItem,
} from './slashCommands'
import { currentLocale, t } from '@/i18n'

const SLASH_PATTERN = /^\/([^\s]*)$/

export interface SlashCommandState {
  active: boolean
  query: string
  /** `/` 在 doc 中的位置（即段落内容起点） */
  slashPos: number
  /** 当前光标位置 */
  cursorPos: number
  highlightIndex: number
  dismissed: boolean
}

export interface SlashCommandSnapshot {
  active: boolean
  query: string
  slashPos: number
  cursorPos: number
  highlightIndex: number
  items: SlashCommandItem[]
  /** 锚点横坐标（`/` 左侧） */
  x: number
  /** 锚点下边缘纵坐标（`/` 下方） */
  y: number
  /** 锚点上边缘纵坐标（空间不足向上翻转用） */
  anchorTop: number
}

const IDLE: SlashCommandState = {
  active: false,
  query: '',
  slashPos: -1,
  cursorPos: -1,
  highlightIndex: 0,
  dismissed: false,
}

export const INACTIVE_SLASH_SNAPSHOT: SlashCommandSnapshot = {
  active: false,
  query: '',
  slashPos: -1,
  cursorPos: -1,
  highlightIndex: 0,
  items: [],
  x: 0,
  y: 0,
  anchorTop: 0,
}

export const slashCommandKey = new PluginKey<SlashCommandState>('slashCommand')

// ============================================================
//  状态检测
// ============================================================

function detectSlashCommand(state: EditorState): SlashCommandState {
  const { selection } = state
  if (!selection.empty) return IDLE

  const { $from } = selection
  if ($from.parent.type.name !== 'paragraph') return IDLE
  if ($from.parentOffset !== $from.parent.content.size) return IDLE

  // 段落必须仅含文本（避免行首含图片/emoji 等 inline atom 时误触发）
  let textOnly = true
  $from.parent.forEach((child) => {
    if (!child.isText) textOnly = false
  })
  if (!textOnly) return IDLE

  // code mark 内不激活
  const marks = $from.marks()
  if (marks.some((m) => m.type.name === 'code')) return IDLE

  // 源码编辑 session 活跃时不激活
  const markSession = markSourceEditKey.getState(state)
  if (markSession?.session) return IDLE
  const htmlSession = htmlSourceEditKey.getState(state) as { session?: unknown } | undefined
  if (htmlSession?.session) return IDLE
  const emojiSession = emojiSourceEditKey.getState(state) as { session?: unknown } | undefined
  if (emojiSession?.session) return IDLE

  const paraStart = $from.start()
  const text = state.doc.textBetween(paraStart, $from.pos, '\n', '\n')
  const match = SLASH_PATTERN.exec(text)
  if (!match) return IDLE

  return {
    active: true,
    query: match[1],
    slashPos: paraStart,
    cursorPos: $from.pos,
    highlightIndex: 0,
    dismissed: false,
  }
}

// ============================================================
//  外部控制辅助（供 Vue 浮层回调调用）
// ============================================================

export function dismissSlashCommand(view: EditorView): void {
  const s = slashCommandKey.getState(view.state)
  if (!s || !s.active) return
  view.dispatch(view.state.tr.setMeta(slashCommandKey, { dismissed: true }))
}

export function setSlashHighlightIndex(view: EditorView, index: number): void {
  const s = slashCommandKey.getState(view.state)
  if (!s || !s.active || s.highlightIndex === index) return
  view.dispatch(view.state.tr.setMeta(slashCommandKey, { highlightIndex: index }))
}

export function commitSlashCommandItem(view: EditorView, item: SlashCommandItem): boolean {
  const s = slashCommandKey.getState(view.state)
  if (!s || !s.active) return false
  return executeSlashCommand(view, item, { from: s.slashPos, to: s.cursorPos })
}

// ============================================================
//  Plugin 工厂
// ============================================================

export interface SlashCommandPluginOptions {
  onStateChange?: (snapshot: SlashCommandSnapshot) => void
}

export function createSlashCommandPlugin(
  opts: SlashCommandPluginOptions = {},
): Plugin<SlashCommandState> {
  return new Plugin<SlashCommandState>({
    key: slashCommandKey,
    state: {
      init: () => IDLE,
      apply(tr, prev, _oldState, newState) {
        const meta = tr.getMeta(slashCommandKey) as
          | { highlightIndex?: number; dismissed?: boolean }
          | undefined
        if (meta) {
          if (meta.dismissed) {
            return { ...IDLE, dismissed: true }
          }
          if (meta.highlightIndex !== undefined && prev.active) {
            return { ...prev, highlightIndex: meta.highlightIndex }
          }
        }

        // 用户继续键入/删除时解除 dismissed 状态
        const dismissed = tr.docChanged ? false : prev.dismissed

        const detected = detectSlashCommand(newState)
        if (!detected.active || dismissed) {
          return { ...IDLE, dismissed }
        }

        // query 未变时保留当前高亮索引（不越界）
        if (detected.query === prev.query && prev.active) {
          const filtered = filterSlashCommands(detected.query, newState)
          const clamped = filtered.length > 0
            ? Math.min(Math.max(0, prev.highlightIndex), filtered.length - 1)
            : 0
          return { ...detected, highlightIndex: clamped, dismissed }
        }

        return { ...detected, highlightIndex: 0, dismissed }
      },
    },

    props: {
      // query 为空时在 `/` 后渲染行内浅灰提示「输入关键词」（飞书同款）
      decorations(state) {
        const s = slashCommandKey.getState(state)
        if (!s || !s.active || s.query.length > 0) return DecorationSet.empty
        const widget = Decoration.widget(
          s.cursorPos,
          () => {
            const span = document.createElement('span')
            span.className = 'velo-slash-placeholder'
            span.textContent = t('editor.slash.placeholder')
            span.setAttribute('contenteditable', 'false')
            return span
          },
          { side: 1, key: `velo-slash-placeholder:${currentLocale.value}` },
        )
        return DecorationSet.create(state.doc, [widget])
      },

      handleKeyDown(view, event) {
        if (!view.editable) return false
        // CJK IME 组合输入期间不抢占方向键与 Enter
        if (event.isComposing) return false

        const s = slashCommandKey.getState(view.state)
        if (!s || !s.active) return false

        const key = event.key

        if (key === 'Escape') {
          event.preventDefault()
          dismissSlashCommand(view)
          return true
        }

        const filtered = filterSlashCommands(s.query, view.state)

        if (key === 'ArrowDown' || key === 'ArrowUp') {
          if (filtered.length === 0) return false
          event.preventDefault()
          const nextIdx = key === 'ArrowDown'
            ? (s.highlightIndex + 1) % filtered.length
            : (s.highlightIndex - 1 + filtered.length) % filtered.length
          view.dispatch(view.state.tr.setMeta(slashCommandKey, { highlightIndex: nextIdx }))
          return true
        }

        if (key === 'Enter' || key === 'Tab') {
          if (filtered.length === 0) return false
          const target = filtered[s.highlightIndex] ?? filtered[0]
          if (!target) return false
          event.preventDefault()
          return executeSlashCommand(view, target, { from: s.slashPos, to: s.cursorPos })
        }

        return false
      },
    },

    view(view: EditorView) {
      let wasActive = false

      function emitSnapshot(v: EditorView): void {
        if (!opts.onStateChange) return
        const s = slashCommandKey.getState(v.state)
        if (!v.editable || !s || !s.active) {
          if (wasActive) {
            wasActive = false
            opts.onStateChange(INACTIVE_SLASH_SNAPSHOT)
          }
          return
        }

        let coords: { left: number; bottom: number; top: number }
        try {
          coords = v.coordsAtPos(s.slashPos)
        } catch {
          if (wasActive) {
            wasActive = false
            opts.onStateChange(INACTIVE_SLASH_SNAPSHOT)
          }
          return
        }

        wasActive = true
        opts.onStateChange({
          active: true,
          query: s.query,
          slashPos: s.slashPos,
          cursorPos: s.cursorPos,
          highlightIndex: s.highlightIndex,
          items: filterSlashCommands(s.query, v.state),
          x: coords.left,
          y: coords.bottom + 4,
          anchorTop: coords.top,
        })
      }

      const onReposition = () => {
        if (!wasActive || view.isDestroyed) return
        emitSnapshot(view)
      }

      window.addEventListener('scroll', onReposition, { capture: true, passive: true })
      window.addEventListener('resize', onReposition)

      return {
        update(v: EditorView) {
          emitSnapshot(v)
        },
        destroy() {
          window.removeEventListener('scroll', onReposition, { capture: true } as EventListenerOptions)
          window.removeEventListener('resize', onReposition)
          if (wasActive) {
            wasActive = false
            opts.onStateChange?.(INACTIVE_SLASH_SNAPSHOT)
          }
        },
      }
    },
  })
}
