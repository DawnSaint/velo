// 斜杠命令（`/` 功能速览）的条目定义、模糊过滤与编辑器执行逻辑。
//
// 纯数据 + ProseMirror 事务执行，与 Vue 浮层解耦，便于单元测试。
// 执行时优先复用既有命令（insertTable / triggerTableSizePicker / triggerNextMathBlockAutoEdit），
// 并尽量在单条事务内完成「删除 `/query` + 块转换 / 节点插入」，保证 Mod-z 一次撤销。

import { Fragment, type Node as PMNode } from 'prosemirror-model'
import { TextSelection, type EditorState } from 'prosemirror-state'
import type { EditorView } from 'prosemirror-view'
import { triggerNextMathBlockAutoEdit } from '../nodes/MathNodeViews'
import { ensureMermaidSourceVisibleAt } from '../nodes/MermaidDecoration'
import { triggerTableSizePicker } from '../editor/tableEditor'
import { insertTable } from '../editor/shortcuts/commands/tableCommands'
import { linkClickPluginKey } from './linkClick'
import { imageEditKey } from '../image/imageEditPlugin'
import { syntaxAutoFormatPlugin } from './syntaxAutoFormat'
import { t, type MessageKey } from '@/i18n'

export type SlashCommandGroup = 'basic' | 'common'

export type SlashIconName =
  | 'h1'
  | 'h2'
  | 'h3'
  | 'h4'
  | 'h5'
  | 'h6'
  | 'ordered-list'
  | 'bullet-list'
  | 'task-list'
  | 'code-block'
  | 'quote'
  | 'hr'
  | 'link'
  | 'image'
  | 'table'
  | 'math'
  | 'mermaid'
  | 'alert'
  | 'toc'
  | 'footnote'

export type SlashIconTone =
  | 'blue'
  | 'indigo'
  | 'emerald'
  | 'amber'
  | 'orange'
  | 'violet'
  | 'cyan'
  | 'rose'

export interface SlashCommandRange {
  from: number
  to: number
}

export interface SlashCommandItem {
  id: string
  labelKey: MessageKey
  group: SlashCommandGroup
  keywords: readonly string[]
  icon: SlashIconName
  iconTone: SlashIconTone
  /** 上下文可用性判定（例如表格内不可插表） */
  isAvailable?: (state: EditorState) => boolean
  execute: (view: EditorView, range: SlashCommandRange) => boolean
}

export const SLASH_GROUP_LABEL_KEYS: Record<SlashCommandGroup, MessageKey> = {
  basic: 'editor.slash.groups.basic',
  common: 'editor.slash.groups.common',
}

// ============================================================
//  上下文辅助
// ============================================================

function hasAncestor(state: EditorState, nodeName: string): boolean {
  const { $from } = state.selection
  for (let d = $from.depth; d > 0; d--) {
    if ($from.node(d).type.name === nodeName) return true
  }
  return false
}

function isTopLevelParagraph(state: EditorState): boolean {
  const { $from } = state.selection
  return $from.depth === 1 && $from.parent.type.name === 'paragraph'
}

function isInsideTable(state: EditorState): boolean {
  return hasAncestor(state, 'table')
}

function isInsideListItem(state: EditorState): boolean {
  return hasAncestor(state, 'list_item')
}

// ============================================================
//  通用块替换工具
// ============================================================

/** 删除 `/query` 后将当前段落设为指定 textblock 类型 */
function replaceWithTextblock(
  view: EditorView,
  range: SlashCommandRange,
  nodeTypeName: string,
  attrs?: Record<string, unknown>,
): boolean {
  const { state } = view
  const targetType = state.schema.nodes[nodeTypeName]
  if (!targetType) return false

  const tr = state.tr.delete(range.from, range.to)
  const $pos = tr.doc.resolve(range.from)
  const blockStart = $pos.before()
  const blockEnd = $pos.after()
  tr.setBlockType(blockStart, blockEnd, targetType, attrs)
  tr.setSelection(TextSelection.create(tr.doc, blockStart + 1))
  view.dispatch(tr.scrollIntoView())
  return true
}

/** 删除 `/query` 后将整个当前段落替换为新块节点，并按偏移落光标 */
function replaceParagraphWithBlock(
  view: EditorView,
  range: SlashCommandRange,
  buildNodes: (state: EditorState) => { nodes: PMNode[]; cursorOffset: number } | null,
): boolean {
  const { state } = view
  const built = buildNodes(state)
  if (!built) return false

  const tr = state.tr.delete(range.from, range.to)
  const $pos = tr.doc.resolve(range.from)
  const paraStart = $pos.before()
  const paraEnd = $pos.after()

  tr.replaceWith(paraStart, paraEnd, built.nodes)
  const targetPos = Math.min(paraStart + built.cursorOffset, tr.doc.content.size)
  tr.setSelection(TextSelection.create(tr.doc, targetPos))
  view.dispatch(tr.scrollIntoView())
  return true
}

function makeHeadingCommand(
  level: 1 | 2 | 3 | 4 | 5 | 6,
  labelKey: MessageKey,
  extraKeywords: string[],
): SlashCommandItem {
  return {
    id: `heading-${level}`,
    labelKey,
    group: 'basic',
    keywords: [`h${level}`, `heading${level}`, '#'.repeat(level), 'biaoti', 'bt', '标题', ...extraKeywords], // i18n-ignore
    icon: `h${level}`,
    iconTone: 'blue',
    isAvailable: (state) => !isInsideTable(state),
    execute: (view, range) => replaceWithTextblock(view, range, 'heading', { level }),
  }
}

// ============================================================
//  命令清单
// ============================================================

export const SLASH_COMMANDS: readonly SlashCommandItem[] = [
  // ── 基础 ──────────────────────────────────────────────────────────
  makeHeadingCommand(1, 'editor.slash.items.heading1', ['yiji', 'yj', 'title', '大标题', '一级标题']), // i18n-ignore
  makeHeadingCommand(2, 'editor.slash.items.heading2', ['erji', 'ej', '二级标题']), // i18n-ignore
  makeHeadingCommand(3, 'editor.slash.items.heading3', ['sanji', 'sj', '三级标题']), // i18n-ignore
  makeHeadingCommand(4, 'editor.slash.items.heading4', ['siji', '四级标题']), // i18n-ignore
  makeHeadingCommand(5, 'editor.slash.items.heading5', ['wuji', '五级标题']), // i18n-ignore
  makeHeadingCommand(6, 'editor.slash.items.heading6', ['liuji', '六级标题']), // i18n-ignore
  {
    id: 'ordered-list',
    labelKey: 'editor.slash.items.orderedList',
    group: 'basic',
    keywords: ['ol', 'ordered', 'number', 'list', '1.', 'youxu', 'yxlb', '编号', '列表', '有序列表'], // i18n-ignore
    icon: 'ordered-list',
    iconTone: 'indigo',
    isAvailable: (state) => !isInsideTable(state) && !isInsideListItem(state),
    execute: (view, range) =>
      replaceParagraphWithBlock(view, range, (state) => {
        const { ordered_list, list_item, paragraph } = state.schema.nodes
        if (!ordered_list || !list_item || !paragraph) return null
        const item = list_item.create({ listType: 'ordered', label: '1.' }, Fragment.from(paragraph.create()))
        const list = ordered_list.create({ order: 1 }, Fragment.from(item))
        return { nodes: [list], cursorOffset: 3 }
      }),
  },
  {
    id: 'bullet-list',
    labelKey: 'editor.slash.items.bulletList',
    group: 'basic',
    keywords: ['ul', 'bullet', 'list', '-', '*', 'wuxu', 'wxlb', '项目符号', '列表', '无序列表'], // i18n-ignore
    icon: 'bullet-list',
    iconTone: 'indigo',
    isAvailable: (state) => !isInsideTable(state) && !isInsideListItem(state),
    execute: (view, range) =>
      replaceParagraphWithBlock(view, range, (state) => {
        const { bullet_list, list_item, paragraph } = state.schema.nodes
        if (!bullet_list || !list_item || !paragraph) return null
        const item = list_item.create({ listType: 'bullet', label: '•' }, Fragment.from(paragraph.create()))
        const list = bullet_list.create(null, Fragment.from(item))
        return { nodes: [list], cursorOffset: 3 }
      }),
  },
  {
    id: 'code-block',
    labelKey: 'editor.slash.items.codeBlock',
    group: 'basic',
    keywords: ['code', 'codeblock', 'pre', '```', 'daima', 'dmk', '程序', '代码块'], // i18n-ignore
    icon: 'code-block',
    iconTone: 'emerald',
    isAvailable: (state) => !isInsideTable(state),
    execute: (view, range) => replaceWithTextblock(view, range, 'code_block', { language: '' }),
  },
  {
    id: 'blockquote',
    labelKey: 'editor.slash.items.blockquote',
    group: 'basic',
    keywords: ['quote', 'blockquote', '>', 'yinyong', 'yy', '引用'], // i18n-ignore
    icon: 'quote',
    iconTone: 'blue',
    isAvailable: (state) => !isInsideTable(state),
    execute: (view, range) =>
      replaceParagraphWithBlock(view, range, (state) => {
        const { blockquote, paragraph } = state.schema.nodes
        if (!blockquote || !paragraph) return null
        return { nodes: [blockquote.create(null, Fragment.from(paragraph.create()))], cursorOffset: 2 }
      }),
  },
  {
    id: 'hr',
    labelKey: 'editor.slash.items.hr',
    group: 'basic',
    keywords: ['hr', 'divider', 'line', '---', '***', 'fengexian', 'fgx', '分割线', '分隔线', '水平线'], // i18n-ignore
    icon: 'hr',
    iconTone: 'orange',
    isAvailable: (state) => !isInsideTable(state),
    execute: (view, range) =>
      replaceParagraphWithBlock(view, range, (state) => {
        const { hr, paragraph } = state.schema.nodes
        if (!hr || !paragraph) return null
        const hrNode = hr.create()
        const nextPara = paragraph.create()
        return { nodes: [hrNode, nextPara], cursorOffset: hrNode.nodeSize + 1 }
      }),
  },
  {
    id: 'link',
    labelKey: 'editor.slash.items.link',
    group: 'basic',
    keywords: ['link', 'url', 'href', 'a', 'lianjie', 'lj', '超链接', '链接'], // i18n-ignore
    icon: 'link',
    iconTone: 'blue',
    execute: (view, range) => {
      const { state } = view
      if (!state.schema.marks.link) return false
      const source = '[text](url)'
      let tr = state.tr
        .setMeta(syntaxAutoFormatPlugin, false)
        .delete(range.from, range.to)
        .insertText(source, range.from)
      // 默认选中 text，方便用户直接键入链接标题
      tr = tr.setSelection(TextSelection.create(tr.doc, range.from + 1, range.from + 5))
      tr = tr.setMeta(linkClickPluginKey, {
        type: 'start' as const,
        session: {
          editFrom: range.from,
          editTo: range.from + source.length,
          href: '',
          originalSource: source,
        },
      })
      view.dispatch(tr.scrollIntoView())
      return true
    },
  },

  // ── 常用 ──────────────────────────────────────────────────────────
  {
    id: 'task-list',
    labelKey: 'editor.slash.items.taskList',
    group: 'common',
    keywords: ['task', 'todo', 'checkbox', 'check', '[]', 'renwu', 'rw', '待办', '任务列表'], // i18n-ignore
    icon: 'task-list',
    iconTone: 'indigo',
    isAvailable: (state) => !isInsideTable(state) && !isInsideListItem(state),
    execute: (view, range) =>
      replaceParagraphWithBlock(view, range, (state) => {
        const { bullet_list, list_item, paragraph } = state.schema.nodes
        if (!bullet_list || !list_item || !paragraph) return null
        const item = list_item.create(
          { listType: 'bullet', label: '•', checked: false },
          Fragment.from(paragraph.create()),
        )
        const list = bullet_list.create(null, Fragment.from(item))
        return { nodes: [list], cursorOffset: 3 }
      }),
  },
  {
    id: 'image',
    labelKey: 'editor.slash.items.image',
    group: 'common',
    keywords: ['image', 'img', 'pic', 'photo', 'tupian', 'tp', '图片'], // i18n-ignore
    icon: 'image',
    iconTone: 'amber',
    execute: (view, range) => {
      const { state } = view
      if (!state.schema.nodes.image) return false
      const source = '![](url)'
      let tr = state.tr
        .setMeta(syntaxAutoFormatPlugin, false)
        .delete(range.from, range.to)
        .insertText(source, range.from)
      // 默认选中 url，方便用户直接粘贴图片地址或路径
      tr = tr.setSelection(TextSelection.create(tr.doc, range.from + 4, range.from + 7))
      tr = tr.setMeta(imageEditKey, {
        type: 'start' as const,
        session: {
          editFrom: range.from,
          editTo: range.from + source.length,
          originalSource: source,
          format: 'markdown' as const,
        },
      })
      view.dispatch(tr.scrollIntoView())
      return true
    },
  },
  {
    id: 'table',
    labelKey: 'editor.slash.items.table',
    group: 'common',
    keywords: ['table', 'grid', 'biaoge', 'bg', '表格'], // i18n-ignore
    icon: 'table',
    iconTone: 'cyan',
    isAvailable: (state) => !isInsideTable(state),
    execute: (view, range) => {
      // 先清除 `/query`，再弹出表格尺寸选择器；无 UI 挂载（单测）时降级插默认 3×3 表
      const tr = view.state.tr.delete(range.from, range.to)
      view.dispatch(tr)
      if (triggerTableSizePicker(view)) return true
      return insertTable(view.state.schema, 3, 3)(view.state, view.dispatch)
    },
  },
  {
    id: 'math-block',
    labelKey: 'editor.slash.items.mathBlock',
    group: 'common',
    keywords: ['math', 'latex', 'katex', 'formula', '$$', 'gongshi', 'shuxue', 'gs', '数学公式'], // i18n-ignore
    icon: 'math',
    iconTone: 'violet',
    isAvailable: (state) => !isInsideTable(state),
    execute: (view, range) =>
      replaceParagraphWithBlock(view, range, (state) => {
        const mathBlockType = state.schema.nodes.math_block
        if (!mathBlockType) return null
        const node = mathBlockType.create(null, state.schema.text('$$\n\n$$'))
        triggerNextMathBlockAutoEdit(node)
        // 光标落到 `$$\n` 之后的空行首（node open + 3 字符 = +4）
        return { nodes: [node], cursorOffset: 4 }
      }),
  },
  {
    id: 'mermaid',
    labelKey: 'editor.slash.items.mermaid',
    group: 'common',
    keywords: ['mermaid', 'diagram', 'chart', 'flow', 'tubiao', 'liuchengtu', 'tb', '流程图', '图表'], // i18n-ignore
    icon: 'mermaid',
    iconTone: 'emerald',
    isAvailable: (state) => !isInsideTable(state),
    execute: (view, range) => {
      const ok = replaceWithTextblock(view, range, 'code_block', { language: 'mermaid' })
      if (ok) {
        ensureMermaidSourceVisibleAt(view, view.state.selection.from)
      }
      return ok
    },
  },
  {
    id: 'alert',
    labelKey: 'editor.slash.items.alert',
    group: 'common',
    keywords: ['alert', 'callout', 'note', 'tip', 'warning', 'admonition', 'jinggao', 'tishi', 'jg', '提示', '警告框'], // i18n-ignore
    icon: 'alert',
    iconTone: 'amber',
    isAvailable: (state) => !isInsideTable(state),
    execute: (view, range) =>
      replaceParagraphWithBlock(view, range, (state) => {
        const { alert, paragraph } = state.schema.nodes
        if (!alert || !paragraph) return null
        return {
          nodes: [alert.create({ variant: 'note' }, Fragment.from(paragraph.create()))],
          cursorOffset: 2,
        }
      }),
  },
  {
    id: 'toc',
    labelKey: 'editor.slash.items.toc',
    group: 'common',
    keywords: ['toc', 'outline', 'contents', '[toc]', 'mulu', 'ml', '目录'], // i18n-ignore
    icon: 'toc',
    iconTone: 'blue',
    isAvailable: (state) => isTopLevelParagraph(state),
    execute: (view, range) =>
      replaceParagraphWithBlock(view, range, (state) => {
        const { toc, paragraph } = state.schema.nodes
        if (!toc || !paragraph) return null
        const tocNode = toc.create()
        const nextPara = paragraph.create()
        return { nodes: [tocNode, nextPara], cursorOffset: tocNode.nodeSize + 1 }
      }),
  },
  {
    id: 'footnote',
    labelKey: 'editor.slash.items.footnote',
    group: 'common',
    keywords: ['footnote', 'fn', '[^', 'jiaozhu', 'jz', '脚注'], // i18n-ignore
    icon: 'footnote',
    iconTone: 'rose',
    isAvailable: (state) => isTopLevelParagraph(state),
    execute: (view, range) =>
      replaceParagraphWithBlock(view, range, (state) => {
        const { footnote_definition, footnote_label, paragraph } = state.schema.nodes
        if (!footnote_definition || !footnote_label || !paragraph) return null
        const labelNode = footnote_label.create(null, state.schema.text('1'))
        const bodyPara = paragraph.create()
        const def = footnote_definition.create(null, [labelNode, bodyPara])
        // 光标落到描述段起点：def.open(1) + labelNode.nodeSize + bodyPara.open(1)
        return { nodes: [def], cursorOffset: 1 + labelNode.nodeSize + 1 }
      }),
  },
]

// ============================================================
//  过滤逻辑
// ============================================================

export function filterSlashCommands(query: string, state?: EditorState): SlashCommandItem[] {
  const q = query.trim().toLowerCase()
  const results: SlashCommandItem[] = []

  for (const item of SLASH_COMMANDS) {
    if (state && item.isAvailable && !item.isAvailable(state)) continue
    if (!q) {
      results.push(item)
      continue
    }
    if (
      t(item.labelKey).toLowerCase().includes(q)
      || item.id.toLowerCase().includes(q)
      || item.keywords.some((kw) => kw.toLowerCase().includes(q))
    ) {
      results.push(item)
    }
  }
  return results
}

export function executeSlashCommand(
  view: EditorView,
  item: SlashCommandItem,
  range: SlashCommandRange,
): boolean {
  const ok = item.execute(view, range)
  if (ok && !view.hasFocus()) {
    view.focus()
  }
  return ok
}
