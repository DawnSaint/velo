import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { createPinia, setActivePinia } from 'pinia'

import { EditorState } from 'prosemirror-state'

import { EditorView } from 'prosemirror-view'

import { history, redo, undo } from 'prosemirror-history'

import { schema } from '../editor/schema'

import { fromMarkdown } from '../editor/markdownIO'

import { codeHighlightPlugin, codeHighlightKey } from '../nodes/CodeHighlightWidget'

import { BUNDLED_THEMES, CODE_THEME_PAIRS, DEFAULT_DARK_THEME, DEFAULT_LIGHT_THEME, NO_THEME, findCodeThemePair, getHighlighter, getTokensSync, __resetHighlighterForTest } from '@/lib/codeHighlight/codeBlockLangs'

// ★ stub pele:本测只关心 code header 联动 editNodeSet,不需要真渲染 SVG。
// vi.mock 工厂提供 render / PeleError 最小形状(对齐 MermaidDecoration.getPele
// 的用法),把渲染产物固定为空 SVG,零真实计算。
vi.mock('pele', () => {
  class PeleError extends Error {
    code = 'syntax'
  }
  return {
    PeleError,
    render: () => ({ svg: '<svg class="pele"></svg>' }),
  }
})

// ============================================================
//  工具:起一个最小可工作的 EditorView,只挂 codeHighlightPlugin
// ============================================================

function makeView(initialMd: string): EditorView {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const state = EditorState.create({
    schema,
    doc: fromMarkdown(initialMd, schema),
    plugins: [codeHighlightPlugin],
  })
  const view = new EditorView(container, { state })
  return view
}

async function flushHighlighter(): Promise<void> {
  // 等 shiki 异步 ready
  await getHighlighter()
  // 再等一个微任务让 view.dispatch(setMeta) 走完
  await new Promise((r) => setTimeout(r, 0))
  await new Promise((r) => setTimeout(r, 0))
}

function findCodeBlockPos(view: EditorView): number {
  let pos = -1
  view.state.doc.descendants((node, p) => {
    if (node.type.name === 'code_block' && pos === -1) {
      pos = p
      return false
    }
    return true
  })
  return pos
}

// ============================================================
//  Setup
// ============================================================

beforeAll(async () => {
  // 触发 shiki 加载(模块顶层 import 已经触发,但我们 await 让 ready)
  await getHighlighter()
})

beforeEach(() => {
  document.documentElement.classList.remove('dark')
  // CodeHighlightWidget 的 view factory(IIFE 内 useEditorStore() 读主题)需
  // 要 active Pinia,否则 getActivePinia 抛错 → IIFE 的 .catch 吞掉 → shiki
  // 永远不 ready → token span 为 0。每个 case 独立起一个 pinia 防止状态串。
  setActivePinia(createPinia())
})

afterEach(() => {
  // 清理所有 view
  document.querySelectorAll('.ProseMirror').forEach((el) => {
    const parent = el.parentElement
    if (parent) parent.remove()
  })
  __resetHighlighterForTest()
})

// ============================================================
//  粘贴 / 剪切代码块后 undo —— 不得留下"孤儿" header
//
//  PM 的 WidgetType.map 用 mapResult(pos, side < 0 ? -1 : 1):header widget
//  锚在 code_block **起始边界**(side:-1),整块被删除时落在删除区间左边界、
//  deleted=false → 被原样保留;而 inline decoration 因范围塌陷、node
//  decoration 因节点边界失效都会被 map 自动丢弃,最后只剩一个下面没有
//  <pre> 的空标题栏。增量更新只对 dirty range 内"仍存在"的块重建装饰,
//  块被整块删掉时 affected 为空 → 孤儿 header 永久留在 DOM。
//  注意:锚在**末尾边界**的 widget(mermaid SVG,side:-2)不受影响 —— 右边界
//  assoc -1 命中 DEL_SIDE,PM 自动丢弃。
// ============================================================

describe('粘贴/剪切代码块后 undo:不留孤儿 code header', () => {
  function makeUndoView(md: string): EditorView {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const state = EditorState.create({
      schema,
      doc: fromMarkdown(md, schema),
      plugins: [history(), codeHighlightPlugin],
    })
    return new EditorView(container, { state })
  }

  const headerCount = (view: EditorView) =>
    view.dom.querySelectorAll('.velo-code-header-widget').length

  function sqlBlock() {
    return schema.nodes.code_block.create(
      { language: 'sql' },
      schema.text('SELECT * FROM users;'),
    )
  }

  it('粘贴插入 code_block → Ctrl+Z → header 随块一起消失,redo 可恢复', () => {
    const view = makeUndoView('前面一段文字\n')
    expect(headerCount(view)).toBe(0)

    view.dispatch(view.state.tr.insert(view.state.doc.content.size, sqlBlock()))
    expect(headerCount(view)).toBe(1)

    undo(view.state, tr => view.dispatch(tr))
    expect(view.state.doc.textContent).not.toContain('SELECT')
    expect(headerCount(view)).toBe(0)

    // 清理不能破坏历史重放:redo 后 header 必须回来
    redo(view.state, tr => view.dispatch(tr))
    expect(view.state.doc.textContent).toContain('SELECT')
    expect(headerCount(view)).toBe(1)
    view.destroy()
  })

  it('整段替换式粘贴 → Ctrl+Z → header 消失', () => {
    const view = makeUndoView('')
    view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, sqlBlock()))
    expect(headerCount(view)).toBe(1)

    undo(view.state, tr => view.dispatch(tr))
    expect(headerCount(view)).toBe(0)
    view.destroy()
  })

  it('已有代码块时撤回新粘贴的块:旧 header 保留、不重复、不误删', () => {
    const view = makeUndoView('```js\nconst a = 1\n```\n')
    expect(headerCount(view)).toBe(1)

    view.dispatch(view.state.tr.insert(view.state.doc.content.size, sqlBlock()))
    expect(headerCount(view)).toBe(2)

    undo(view.state, tr => view.dispatch(tr))
    expect(view.state.doc.textContent).not.toContain('SELECT')
    expect(headerCount(view)).toBe(1)
    view.destroy()
  })

  it('直接删掉整块(cut / 删块)同样不留 header', () => {
    const view = makeUndoView('```js\nconst a = 1\n```\n')
    expect(headerCount(view)).toBe(1)
    const node = view.state.doc.firstChild!
    view.dispatch(view.state.tr.replaceWith(0, node.nodeSize, schema.nodes.paragraph.create()))
    expect(headerCount(view)).toBe(0)
    view.destroy()
  })
})

describe('增量 decoSet 下切换语言(AttrStep)与语言输入框二次交互', () => {
  afterEach(() => {
    document.querySelectorAll('.velo-lang-dropdown').forEach(el => el.remove())
  })

  it('decoSet 已落盘后通过输入框 ArrowDown + Enter 切换语言,header 立即更新且可再次切换与关闭下拉', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const state = EditorState.create({
      schema,
      doc: fromMarkdown('上方段落\n\n```python\ndocker run\n```', schema),
      plugins: [history(), codeHighlightPlugin],
    })
    const view = new EditorView(container, { state })
    await flushHighlighter()

    // 触发一次普通编辑让 decoSet 落盘(进入增量更新路径),同时平移 code_block 坐标
    view.dispatch(view.state.tr.insertText('前缀', 1))
    expect(codeHighlightKey.getState(view.state)?.decoSet).not.toBeNull()

    const input1 = view.dom.querySelector('.velo-code-lang-input') as HTMLInputElement
    expect(input1).not.toBeNull()
    expect(input1.value).toBe('python')

    // 聚焦 → 输入 she → ArrowDown 选中 shell → Enter 提交
    input1.focus()
    input1.value = 'she'
    input1.dispatchEvent(new Event('input', { bubbles: true }))
    input1.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    input1.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))

    const pos = findCodeBlockPos(view)
    expect(view.state.doc.nodeAt(pos)?.attrs.language).toBe('shell')
    // header widget 必须已重建,输入框显示 shell 而非停留在 she
    const input2 = view.dom.querySelector('.velo-code-lang-input') as HTMLInputElement
    expect(input2.value).toBe('shell')
    expect(document.querySelector('.velo-lang-dropdown')).toBeNull()

    // 再次点击/聚焦语言输入框:下拉出现,点击候选项有效
    input2.focus()
    const dropdown = document.querySelector('.velo-lang-dropdown')
    expect(dropdown).not.toBeNull()
    input2.value = 'rust'
    input2.dispatchEvent(new Event('input', { bubbles: true }))
    const rustItem = document.querySelector('.velo-lang-dropdown-item') as HTMLElement | null
    expect(rustItem).not.toBeNull()
    rustItem!.click()
    expect(view.state.doc.nodeAt(pos)?.attrs.language).toBe('rust')
    expect((view.dom.querySelector('.velo-code-lang-input') as HTMLInputElement).value).toBe('rust')
    expect(document.querySelector('.velo-lang-dropdown')).toBeNull()

    // Ctrl+Z 撤回(AttrStep invert)→ header 也同步回退为 shell
    undo(view.state, tr => view.dispatch(tr))
    expect(view.state.doc.nodeAt(pos)?.attrs.language).toBe('shell')
    expect((view.dom.querySelector('.velo-code-lang-input') as HTMLInputElement).value).toBe('shell')

    view.destroy()
  })

  it('输入框提交与当前相同语言(DOM 复用)后恢复显示值,再次聚焦点击候选项与 blur 仍正常', async () => {
    vi.useFakeTimers()
    try {
      const view = makeView('```shell\necho hi\n```')
      const input = view.dom.querySelector('.velo-code-lang-input') as HTMLInputElement
      expect(input.value).toBe('shell')

      // 修改为 she 后 ArrowDown + Enter 选中相同语言 shell
      input.focus()
      input.value = 'she'
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))

      // 即使 widget DOM 复用,input 显示值也必须恢复为 shell,下拉已关闭
      expect(input.value).toBe('shell')
      expect(document.querySelector('.velo-lang-dropdown')).toBeNull()

      // 再次聚焦打开下拉,然后 blur → 下拉必须关闭(不被旧 committed flag 拦住)
      input.focus()
      expect(document.querySelector('.velo-lang-dropdown')).not.toBeNull()
      input.blur()
      vi.advanceTimersByTime(200)
      expect(document.querySelector('.velo-lang-dropdown')).toBeNull()

      view.destroy()
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('CODE_THEME_PAIRS 均为合法明暗配对且 findCodeThemePair 准确匹配', () => {
    const byId = new Map(BUNDLED_THEMES.map(t => [t.id, t]))
    for (const pair of CODE_THEME_PAIRS) {
      expect(byId.get(pair.light)?.type).toBe('light')
      expect(byId.get(pair.dark)?.type).toBe('dark')
      expect(findCodeThemePair(pair.light, pair.dark)?.id).toBe(pair.id)
    }
    expect(findCodeThemePair('one-light', 'dracula')).toBeUndefined()
  })

  it('单侧「无主题」仅关闭对应侧高亮,不连坐另一侧', async () => {
    const hl = await getHighlighter(['javascript'], DEFAULT_LIGHT_THEME, DEFAULT_DARK_THEME)

    // 两侧均为空 → 返回 null
    expect(getTokensSync(hl, 'const x = 1', 'javascript', NO_THEME, NO_THEME)).toBeNull()

    // 仅浅色为空 → 深色变体仍有颜色,浅色变体为 undefined
    const darkOnly = getTokensSync(hl, 'const x = 1', 'javascript', NO_THEME, DEFAULT_DARK_THEME)
    expect(darkOnly).not.toBeNull()
    const darkTokens = darkOnly!.tokens.flat()
    expect(darkTokens.some(t => Boolean(t.variants?.dark?.color))).toBe(true)
    expect(darkTokens.every(t => t.variants?.light === undefined)).toBe(true)

    // 仅深色为空 → 浅色变体仍有颜色,深色变体为 undefined
    const lightOnly = getTokensSync(hl, 'const x = 1', 'javascript', DEFAULT_LIGHT_THEME, NO_THEME)
    expect(lightOnly).not.toBeNull()
    const lightTokens = lightOnly!.tokens.flat()
    expect(lightTokens.some(t => Boolean(t.variants?.light?.color))).toBe(true)
    expect(lightTokens.every(t => t.variants?.dark === undefined)).toBe(true)
  })
})
