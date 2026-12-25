import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { createPinia, setActivePinia } from 'pinia'

import { EditorState } from 'prosemirror-state'

import { EditorView } from 'prosemirror-view'

import { schema } from '../editor/schema'

import { fromMarkdown } from '../editor/markdownIO'

import { codeHighlightPlugin, setCodeBlockLanguage } from '../nodes/CodeHighlightWidget'

import { getHighlighter, __resetHighlighterForTest } from '@/lib/codeHighlight/codeBlockLangs'

import { foldDecoration, foldKey } from '../nodes/FoldDecoration'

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
//  Helper 函数测试
// ============================================================

describe('codeHighlight helpers', () => {
  it('setCodeBlockLanguage 在非 code_block 节点上返回 false', () => {
    const view = makeView('hello world')
    // paragraph 节点的 pos
    let paraPos = -1
    view.state.doc.descendants((n, p) => {
      if (n.type.name === 'paragraph' && paraPos === -1) {
        paraPos = p
        return false
      }
      return true
    })
    expect(paraPos).toBeGreaterThanOrEqual(0)
    const ok = setCodeBlockLanguage(view.state, paraPos, 'python')
    expect(ok).toBe(false)
    view.destroy()
  })

  it('code_block 折叠:click fold btn → dispatch setMeta(foldKey) → pre 挂 velo-folded', async () => {
    // code_block 折叠由 CodeHighlightWidget 的 header chevron 触发,
    // dispatch setMeta(foldKey, { toggle: contentStart }) → FoldDecoration apply
    // → buildDecorations 给 pre 挂 Decoration.node({ class: 'velo-folded' })。
    // 需要同时挂 codeHighlightPlugin + foldDecoration 才能测完整链路。
    const container = document.createElement('div')
    document.body.appendChild(container)
    const state = EditorState.create({
      schema,
      doc: fromMarkdown('```js\nconst x = 1\nconst y = 2\n```', schema),
      plugins: [codeHighlightPlugin, foldDecoration],
    })
    const view = new EditorView(container, { state })
    await flushHighlighter()
    // 初始:pre 没有 velo-folded class
    const pre = view.dom.querySelector('pre')
    expect(pre).not.toBeNull()
    expect(pre!.classList.contains('velo-folded')).toBe(false)
    // 初始:header data-fold-state = expanded
    const header = view.dom.querySelector('.velo-code-header-widget') as HTMLElement | null
    expect(header?.getAttribute('data-fold-state')).toBe('expanded')
    // click fold btn
    const foldBtn = view.dom.querySelector('.velo-code-fold-btn') as HTMLElement | null
    expect(foldBtn).not.toBeNull()
    foldBtn!.click()
    // 折叠后:pre 挂 velo-folded class
    const preAfter = view.dom.querySelector('pre')
    expect(preAfter?.classList.contains('velo-folded')).toBe(true)
    // header data-fold-state = collapsed(widget key 不含折叠状态 → fold toggle
    // 复用旧 header DOM,click handler 手翻 data-fold-state 驱动 CSS 过渡)
    const headerAfter = view.dom.querySelector('.velo-code-header-widget') as HTMLElement | null
    expect(headerAfter?.getAttribute('data-fold-state')).toBe('collapsed')
    // 再次 click → 展开
    const foldBtnAfter = view.dom.querySelector('.velo-code-fold-btn') as HTMLElement | null
    foldBtnAfter!.click()
    const preFinal = view.dom.querySelector('pre')
    expect(preFinal?.classList.contains('velo-folded')).toBe(false)
    view.destroy()
  })

  it('code_block 折叠摘要展示首行非空代码 + 语言与行数,点击折叠卡片任意位置即可展开', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const state = EditorState.create({
      schema,
      doc: fromMarkdown('```ts\n\n  const answer = 42\n  console.log(answer)\n```', schema),
      plugins: [codeHighlightPlugin, foldDecoration],
    })
    const view = new EditorView(container, { state })
    await flushHighlighter()

    const foldBtn = view.dom.querySelector('.velo-code-fold-btn') as HTMLElement
    foldBtn.click()

    const header = view.dom.querySelector('.velo-code-header-widget') as HTMLElement
    const preview = header.querySelector('.velo-code-fold-preview') as HTMLElement
    const info = header.querySelector('.velo-code-fold-info') as HTMLElement
    expect(view.dom.querySelector('pre')?.classList.contains('velo-folded')).toBe(true)
    expect(preview.textContent).toBe('const answer = 42')
    expect(preview.querySelectorAll('span[style*="--shiki-light:"]').length).toBeGreaterThan(0)
    expect(info.textContent).toMatch(/^ts · 3/)

    // 点击预览文字(卡片任意区域)→ 展开
    preview.click()
    expect(view.dom.querySelector('pre')?.classList.contains('velo-folded')).toBe(false)
    expect(header.getAttribute('data-fold-state')).toBe('expanded')

    // 再次折叠后点击末尾 meta 区域 → 同样可展开
    foldBtn.click()
    expect(view.dom.querySelector('pre')?.classList.contains('velo-folded')).toBe(true)
    info.click()
    expect(view.dom.querySelector('pre')?.classList.contains('velo-folded')).toBe(false)
    view.destroy()
  })

  it('空 code_block 折叠:click fold btn → pre 挂 velo-folded(不因 content.size===0 跳过)', async () => {
    // 回归:空 code_block 仍可折叠。CodeHighlightWidget 的 header(含 chevron)
    // 对所有 code_block 都渲染,若 FoldDecoration.addCodeBlockDecos 因
    // content.size===0 跳过 velo-folded → chevron 转了但 pre 不隐 → 折叠失效。
    const container = document.createElement('div')
    document.body.appendChild(container)
    const state = EditorState.create({
      schema,
      doc: fromMarkdown('```js\n```', schema),
      plugins: [codeHighlightPlugin, foldDecoration],
    })
    const view = new EditorView(container, { state })
    await flushHighlighter()
    // 确认是空 code_block
    const pos = findCodeBlockPos(view)
    expect(pos).toBeGreaterThanOrEqual(0)
    expect(view.state.doc.nodeAt(pos)?.content.size).toBe(0)
    // 初始:pre 无 velo-folded,header expanded
    const pre = view.dom.querySelector('pre')
    expect(pre).not.toBeNull()
    expect(pre!.classList.contains('velo-folded')).toBe(false)
    expect(
      (view.dom.querySelector('.velo-code-header-widget') as HTMLElement | null)
        ?.getAttribute('data-fold-state'),
    ).toBe('expanded')
    // click fold btn → pre 挂 velo-folded
    const foldBtn = view.dom.querySelector('.velo-code-fold-btn') as HTMLElement | null
    expect(foldBtn).not.toBeNull()
    foldBtn!.click()
    const preAfter = view.dom.querySelector('pre')
    expect(preAfter?.classList.contains('velo-folded')).toBe(true)
    expect(
      (view.dom.querySelector('.velo-code-header-widget') as HTMLElement | null)
        ?.getAttribute('data-fold-state'),
    ).toBe('collapsed')
    // 再次 click → 展开
    const foldBtnAfter = view.dom.querySelector('.velo-code-fold-btn') as HTMLElement | null
    foldBtnAfter!.click()
    const preFinal = view.dom.querySelector('pre')
    expect(preFinal?.classList.contains('velo-folded')).toBe(false)
    view.destroy()
  })

  it('heading 折叠含 code_block → header widget 跟着隐(不孤悬 fold 区段外)', async () => {
    // 回归:heading 折叠时,pre 被 velo-folded 隐,但 header widget 是
    // pre 的 side:-1 sibling(不在 pre 内部,velo-folded 影响不到),不跳过
    // 会孤悬在 fold 区段外 → "heading 折叠没收起代码块"。修法:祖先折叠
    // (isCodeBlockAncestorFolded(pos))时跳过整个 header(连同 token
    // inline decoration),展开帧 isCodeBlockAncestorFolded 翻 false → header 重建。
    // 自身折叠不跳过 —— header 是自身折叠的摘要,必须保留
    // (由上一条测例锁死)。
    const container = document.createElement('div')
    document.body.appendChild(container)
    const state = EditorState.create({
      schema,
      doc: fromMarkdown('# title\n\n```js\nconst x = 1\n```\n', schema),
      plugins: [codeHighlightPlugin, foldDecoration],
    })
    const view = new EditorView(container, { state })
    await flushHighlighter()
    // 初始:header 存在
    expect(view.dom.querySelector('.velo-code-header-widget')).not.toBeNull()
    // 找 heading contentStart
    let hStart = -1
    view.state.doc.descendants((n, p) => {
      if (hStart < 0 && n.type.name === 'heading') { hStart = p + 1; return false }
      return true
    })
    expect(hStart).toBeGreaterThanOrEqual(0)
    // 折叠 heading → header 跟着隐
    view.dispatch(view.state.tr.setMeta(foldKey, { toggle: hStart }))
    expect(view.dom.querySelector('.velo-code-header-widget')).toBeNull()
    // pre 仍被 velo-folded 隐(顺便锁死既有行为)
    expect(view.dom.querySelector('pre')?.classList.contains('velo-folded')).toBe(true)
    // 展开 heading → header 回归
    view.dispatch(view.state.tr.setMeta(foldKey, { toggle: hStart }))
    expect(view.dom.querySelector('.velo-code-header-widget')).not.toBeNull()
    view.destroy()
  })

  it('code_block 自身折叠后 heading 折叠 → header 也跟着隐(不孤悬)', async () => {
    // 回归:code_block 先自身折叠(header 作为摘要保留),再折叠 heading。
    // 旧逻辑 `!isFolded && isCodeBlockFolded(pos)` 在 isFolded=true 时短路,
    // header 不跳过 → 孤悬在 heading 折叠区段外。修法:改用
    // isCodeBlockAncestorFolded(pos)(只含祖先折叠,不含自身折叠),
    // 祖先折叠时无论自身是否折叠都跳过 header。
    const container = document.createElement('div')
    document.body.appendChild(container)
    const state = EditorState.create({
      schema,
      doc: fromMarkdown('# title\n\n```js\nconst x = 1\n```\n', schema),
      plugins: [codeHighlightPlugin, foldDecoration],
    })
    const view = new EditorView(container, { state })
    await flushHighlighter()

    // 找 heading contentStart
    const findHeadingCs = () => {
      let cs = -1
      view.state.doc.descendants((n, p) => {
        if (cs < 0 && n.type.name === 'heading') { cs = p + 1; return false }
        return true
      })
      return cs
    }

    // 1) 自身折叠 code_block → header 保留(collapsed 摘要)
    // 用 click fold btn 触发(click handler 手翻 data-fold-state;dispatch
    // 不经过 handler,widget key 不含 fold state → DOM 复用 → attribute 不变)
    const foldBtn = view.dom.querySelector('.velo-code-fold-btn') as HTMLElement | null
    expect(foldBtn).not.toBeNull()
    foldBtn!.click()
    const header = view.dom.querySelector('.velo-code-header-widget') as HTMLElement | null
    expect(header).not.toBeNull()
    expect(header!.getAttribute('data-fold-state')).toBe('collapsed')
    expect(view.dom.querySelector('pre')?.classList.contains('velo-folded')).toBe(true)

    // 2) 折叠 heading → header 跟着隐(不孤悬)
    const hCs = findHeadingCs()
    view.dispatch(view.state.tr.setMeta(foldKey, { toggle: hCs }))
    expect(view.dom.querySelector('.velo-code-header-widget')).toBeNull()

    // 3) 展开 heading → header 回归(仍是 collapsed 摘要)
    // header 在 heading 折叠时被 skip,展开时重建 → factory 重跑 →
    // isFolded 从当前 collapsedSet 读 → code_block 仍自身折叠 → collapsed
    view.dispatch(view.state.tr.setMeta(foldKey, { toggle: hCs }))
    const headerAfter = view.dom.querySelector('.velo-code-header-widget') as HTMLElement | null
    expect(headerAfter).not.toBeNull()
    expect(headerAfter!.getAttribute('data-fold-state')).toBe('collapsed')

    view.destroy()
  })
})
