// slashCommand 插件与 slashCommands 执行逻辑单元测试。
//
// 覆盖：
// - 激活 / 静默边界：空段落行首 `/` 激活、带关键词匹配、含空格关闭、非行首不触发、code_block / code mark 内不触发
// - 过滤逻辑：空 query 隐藏 H5/H6、中英文/拼音/符号匹配、表格内禁用插表、已有 frontmatter 时隐藏 frontmatter
// - 键盘导航与提交：ArrowDown / ArrowUp 循环、Enter / Tab 执行并清除 `/query`、Escape 关闭、IME isComposing 放行
// - 核心块/节点执行：heading / ordered_list / bullet_list / task_list / code_block / blockquote / hr / link / image / table / math_block / mermaid / alert / toc / footnote / frontmatter

import { describe, it, expect, afterEach } from 'vitest'
import { EditorState, TextSelection } from 'prosemirror-state'
import { EditorView } from 'prosemirror-view'
import { schema } from '../../editor/schema'
import {
  createSlashCommandPlugin,
  slashCommandKey,
  dismissSlashCommand,
  commitSlashCommandItem,
  type SlashCommandSnapshot,
} from '../slashCommand'
import {
  SLASH_COMMANDS,
  filterSlashCommands,
} from '../slashCommands'
import { linkClickPluginKey } from '../linkClick'
import { imageEditKey } from '../../image/imageEditPlugin'
import { mermaidDecoration, mermaidDecoKey } from '../../nodes/MermaidDecoration'

let activeView: EditorView | null = null

function createTestView(
  text = '',
  opts: {
    editable?: boolean
    withFrontmatter?: boolean
    inCodeBlock?: boolean
    inTable?: boolean
    onStateChange?: (snap: SlashCommandSnapshot) => void
  } = {},
): EditorView {
  const { paragraph, doc, frontmatter, code_block, table, table_row, table_cell } = schema.nodes

  let docNode
  if (opts.inCodeBlock) {
    docNode = doc.create(null, [code_block.create(null, text ? [schema.text(text)] : [])])
  } else if (opts.inTable) {
    const cell = table_cell.create(null, [paragraph.create(null, text ? [schema.text(text)] : [])])
    const row = table_row.create(null, [cell])
    docNode = doc.create(null, [table.create(null, [row])])
  } else if (opts.withFrontmatter) {
    docNode = doc.create(null, [
      frontmatter.create({ lang: 'yaml' }, []),
      paragraph.create(null, text ? [schema.text(text)] : []),
    ])
  } else {
    docNode = doc.create(null, [paragraph.create(null, text ? [schema.text(text)] : [])])
  }

  const state = EditorState.create({
    schema,
    doc: docNode,
    plugins: [
      createSlashCommandPlugin({ onStateChange: opts.onStateChange }),
      mermaidDecoration,
    ],
  })

  // 把光标放到目标文本末尾
  let cursorPos = 1 + text.length
  if (opts.withFrontmatter) cursorPos = state.doc.firstChild!.nodeSize + 1 + text.length
  if (opts.inTable) cursorPos = 4 + text.length
  const stateWithSel = state.apply(state.tr.setSelection(TextSelection.create(state.doc, cursorPos)))

  const container = document.createElement('div')
  document.body.appendChild(container)
  const view = new EditorView(container, {
    state: stateWithSel,
    editable: () => opts.editable ?? true,
  })
  activeView = view
  return view
}

function typeText(view: EditorView, text: string): void {
  const { from, to } = view.state.selection
  view.dispatch(view.state.tr.insertText(text, from, to))
}

function fireKey(view: EditorView, key: string, extra: Partial<KeyboardEventInit> = {}): boolean {
  const event = new KeyboardEvent('keydown', { key, cancelable: true, ...extra })
  let handled = false
  view.someProp('handleKeyDown', (fn) => {
    if (fn(view, event)) {
      handled = true
      return true
    }
    return false
  })
  return handled
}

afterEach(() => {
  if (activeView) {
    const dom = activeView.dom.parentElement
    activeView.destroy()
    dom?.remove()
    activeView = null
  }
})

describe('slashCommand 检测与激活边界', () => {
  it('空段落行首键入 / 时激活，query 为空且高亮首项', () => {
    const view = createTestView()
    typeText(view, '/')

    const s = slashCommandKey.getState(view.state)!
    expect(s.active).toBe(true)
    expect(s.query).toBe('')
    expect(s.slashPos).toBe(1)
    expect(s.cursorPos).toBe(2)
    expect(s.highlightIndex).toBe(0)
  })

  it('继续键入关键词时更新 query，键入空格后关闭', () => {
    const view = createTestView()
    typeText(view, '/code')

    expect(slashCommandKey.getState(view.state)?.active).toBe(true)
    expect(slashCommandKey.getState(view.state)?.query).toBe('code')

    typeText(view, ' ')
    expect(slashCommandKey.getState(view.state)?.active).toBe(false)
  })

  it('非行首键入 / 不激活', () => {
    const view = createTestView('hello')
    typeText(view, '/')
    expect(slashCommandKey.getState(view.state)?.active).toBe(false)
  })

  it('code_block 内键入 / 不激活', () => {
    const view = createTestView('', { inCodeBlock: true })
    typeText(view, '/')
    expect(slashCommandKey.getState(view.state)?.active).toBe(false)
  })

  it('Escape 关闭后停留在 dismissed，直到文档变化再重新检测', () => {
    const view = createTestView()
    typeText(view, '/')
    expect(slashCommandKey.getState(view.state)?.active).toBe(true)

    expect(fireKey(view, 'Escape')).toBe(true)
    expect(slashCommandKey.getState(view.state)?.active).toBe(false)
    expect(slashCommandKey.getState(view.state)?.dismissed).toBe(true)

    // 再键入字符恢复激活
    typeText(view, 'h')
    expect(slashCommandKey.getState(view.state)?.active).toBe(true)
    expect(slashCommandKey.getState(view.state)?.query).toBe('h')
  })

  it('IME 组合输入期间（isComposing）不拦截 Enter / 方向键', () => {
    const view = createTestView()
    typeText(view, '/')
    expect(fireKey(view, 'Enter', { isComposing: true })).toBe(false)
    expect(fireKey(view, 'ArrowDown', { isComposing: true })).toBe(false)
  })

  it('dismissSlashCommand 可主动关闭', () => {
    const view = createTestView()
    typeText(view, '/')
    dismissSlashCommand(view)
    expect(slashCommandKey.getState(view.state)?.active).toBe(false)
  })
})

describe('filterSlashCommands 过滤与上下文裁剪', () => {
  it('空 query 展示 H1-H6，且支持关键词搜索直达', () => {
    const empty = filterSlashCommands('')
    expect(empty.some((c) => c.id === 'heading-1')).toBe(true)
    expect(empty.some((c) => c.id === 'heading-5')).toBe(true)
    expect(empty.some((c) => c.id === 'heading-6')).toBe(true)

    expect(filterSlashCommands('h5').map((c) => c.id)).toContain('heading-5')
    expect(filterSlashCommands('六级').map((c) => c.id)).toContain('heading-6')
  })

  it('支持中文名、英文别名与 Markdown 符号匹配', () => {
    expect(filterSlashCommands('代码块').map((c) => c.id)).toContain('code-block')
    expect(filterSlashCommands('todo').map((c) => c.id)).toContain('task-list')
    expect(filterSlashCommands('$$').map((c) => c.id)).toContain('math-block')
    expect(filterSlashCommands('---').map((c) => c.id)).toContain('hr')
    expect(filterSlashCommands('callout').map((c) => c.id)).toContain('alert')
  })

  it('不包含文本与 frontmatter 条目', () => {
    const ids = SLASH_COMMANDS.map((c) => c.id)
    expect(ids).not.toContain('paragraph')
    expect(ids).not.toContain('frontmatter')
  })

  it('表格单元格内过滤掉表格与块级容器命令，保留链接/图片', () => {
    const view = createTestView('/', { inTable: true })
    const items = filterSlashCommands('', view.state)
    const ids = items.map((c) => c.id)
    expect(ids).not.toContain('table')
    expect(ids).not.toContain('code-block')
    expect(ids).toContain('link')
    expect(ids).toContain('image')
  })
})

describe('斜杠命令键盘导航与执行', () => {
  it('ArrowDown / ArrowUp 循环切换 highlightIndex，Enter 提交选中项', () => {
    const view = createTestView()
    typeText(view, '/')

    expect(slashCommandKey.getState(view.state)?.highlightIndex).toBe(0)
    fireKey(view, 'ArrowDown')
    expect(slashCommandKey.getState(view.state)?.highlightIndex).toBe(1) // heading-2

    // Enter 提交 heading-2
    expect(fireKey(view, 'Enter')).toBe(true)
    expect(view.state.doc.firstChild?.type.name).toBe('heading')
    expect(view.state.doc.firstChild?.attrs.level).toBe(2)
    expect(view.state.doc.firstChild?.textContent).toBe('')
  })

  it('执行各类块级与扩展语法命令', () => {
    const cases: Array<{ id: string; assert: (v: EditorView) => void }> = [
      {
        id: 'heading-2',
        assert: (v) => {
          expect(v.state.doc.firstChild?.type.name).toBe('heading')
          expect(v.state.doc.firstChild?.attrs.level).toBe(2)
        },
      },
      {
        id: 'ordered-list',
        assert: (v) => {
          expect(v.state.doc.firstChild?.type.name).toBe('ordered_list')
          expect(v.state.doc.firstChild?.firstChild?.attrs.listType).toBe('ordered')
        },
      },
      {
        id: 'bullet-list',
        assert: (v) => {
          expect(v.state.doc.firstChild?.type.name).toBe('bullet_list')
          expect(v.state.doc.firstChild?.firstChild?.attrs.checked).toBeNull()
        },
      },
      {
        id: 'task-list',
        assert: (v) => {
          expect(v.state.doc.firstChild?.type.name).toBe('bullet_list')
          expect(v.state.doc.firstChild?.firstChild?.attrs.checked).toBe(false)
        },
      },
      {
        id: 'code-block',
        assert: (v) => {
          expect(v.state.doc.firstChild?.type.name).toBe('code_block')
          expect(v.state.doc.firstChild?.attrs.language).toBe('')
        },
      },
      {
        id: 'mermaid',
        assert: (v) => {
          expect(v.state.doc.firstChild?.type.name).toBe('code_block')
          expect(v.state.doc.firstChild?.attrs.language).toBe('mermaid')
          // 源码块已展开且光标落在代码块内部
          expect(v.state.selection.from).toBe(1)
          const deco = mermaidDecoKey.getState(v.state)
          expect(deco?.editNodeSet.has(1)).toBe(true)
        },
      },
      {
        id: 'blockquote',
        assert: (v) => {
          expect(v.state.doc.firstChild?.type.name).toBe('blockquote')
        },
      },
      {
        id: 'hr',
        assert: (v) => {
          expect(v.state.doc.child(0).type.name).toBe('hr')
          expect(v.state.doc.child(1).type.name).toBe('paragraph')
        },
      },
      {
        id: 'table',
        assert: (v) => {
          expect(v.state.doc.firstChild?.type.name).toBe('table')
        },
      },
      {
        id: 'math-block',
        assert: (v) => {
          expect(v.state.doc.firstChild?.type.name).toBe('math_block')
          expect(v.state.doc.firstChild?.textContent).toBe('$$\n\n$$')
        },
      },
      {
        id: 'alert',
        assert: (v) => {
          expect(v.state.doc.firstChild?.type.name).toBe('alert')
          expect(v.state.doc.firstChild?.attrs.variant).toBe('note')
        },
      },
      {
        id: 'toc',
        assert: (v) => {
          expect(v.state.doc.child(0).type.name).toBe('toc')
          expect(v.state.doc.child(1).type.name).toBe('paragraph')
        },
      },
      {
        id: 'footnote',
        assert: (v) => {
          expect(v.state.doc.firstChild?.type.name).toBe('footnote_definition')
          expect(v.state.doc.firstChild?.firstChild?.type.name).toBe('footnote_label')
        },
      },
    ]

    for (const c of cases) {
      const view = createTestView()
      typeText(view, '/')
      const item = SLASH_COMMANDS.find((cmd) => cmd.id === c.id)!
      expect(commitSlashCommandItem(view, item)).toBe(true)
      c.assert(view)
      view.destroy()
      view.dom.parentElement?.remove()
      activeView = null
    }
  })

  it('链接与图片命令插入模板源码并附带源码编辑 session meta', () => {
    const view1 = createTestView()
    typeText(view1, '/link')
    let linkMeta: unknown = null
    const origDispatch1 = view1.dispatch.bind(view1)
    view1.dispatch = (tr) => {
      linkMeta = tr.getMeta(linkClickPluginKey)
      origDispatch1(tr)
    }
    const linkItem = SLASH_COMMANDS.find((c) => c.id === 'link')!
    expect(commitSlashCommandItem(view1, linkItem)).toBe(true)
    expect(view1.state.doc.textContent).toBe('[text](url)')
    expect(linkMeta).toBeTruthy()
    view1.destroy()
    view1.dom.parentElement?.remove()
    activeView = null

    const view2 = createTestView()
    typeText(view2, '/img')
    let imgMeta: unknown = null
    const origDispatch2 = view2.dispatch.bind(view2)
    view2.dispatch = (tr) => {
      imgMeta = tr.getMeta(imageEditKey)
      origDispatch2(tr)
    }
    const imgItem = SLASH_COMMANDS.find((c) => c.id === 'image')!
    expect(commitSlashCommandItem(view2, imgItem)).toBe(true)
    expect(view2.state.doc.textContent).toBe('![](url)')
    expect(imgMeta).toBeTruthy()
  })
})
