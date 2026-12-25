import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createPinia, setActivePinia } from 'pinia'

import { EditorState, TextSelection } from 'prosemirror-state'

import { EditorView } from 'prosemirror-view'

import { schema } from '../editor/schema'

import { fromMarkdown } from '../editor/markdownIO'

import { foldDecoration, foldKey, foldDeleteCommand, foldEnterCommand } from '../nodes/FoldDecoration'

// ============================================================
//  Helpers
// ============================================================

function makeView(initialMd: string, plugins: any[] = [foldDecoration]): EditorView {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const state = EditorState.create({
    schema,
    doc: fromMarkdown(initialMd, schema),
    plugins,
  })
  return new EditorView(container, { state })
}

/** 查 doc 里第一个 textContent 包含 needle 的 heading,返回
 *  { node, pos, contentStart }。contentStart 是 heading 的 content 起点
 *  (open token 之后),也是 fold store / setMeta 用的统一折叠点坐标。 */
function findHeadingByText(view: EditorView, needle: string): { node: any, pos: number, contentStart: number } | null {
  let out: { node: any, pos: number, contentStart: number } | null = null
  view.state.doc.descendants((node, p) => {
    if (!out && node.type.name === 'heading' && node.textContent.includes(needle)) {
      out = { node, pos: p, contentStart: p + 1 }
      return false
    }
    return true
  })
  return out
}

/** 查 doc 里第一个 list_item(其首段文本包含 needle)。 */
function findListItemByText(view: EditorView, needle: string): { node: any, pos: number, contentStart: number } | null {
  let out: { node: any, pos: number, contentStart: number } | null = null
  view.state.doc.descendants((node, p) => {
    if (
      !out
      && node.type.name === 'list_item'
      && node.firstChild?.textContent?.includes(needle)
    ) {
      out = { node, pos: p, contentStart: p + 1 }
      return false
    }
    return true
  })
  return out
}

/** 查 doc 里第一个 fold_placeholder 节点(真实 inline atom 节点,非 widget)。 */
function findFoldPlaceholder(view: EditorView): { node: any, pos: number } | null {
  let out: { node: any, pos: number } | null = null
  view.state.doc.descendants((node, p) => {
    if (!out && node.type.name === 'fold_placeholder') {
      out = { node, pos: p }
      return false
    }
    return true
  })
  return out
}

beforeEach(() => {
  setActivePinia(createPinia())
})

afterEach(() => {
  document.querySelectorAll('.ProseMirror').forEach((el) => {
    el.parentElement?.remove()
  })
})

// ============================================================
//  placeholder 交互(v0.7.2)—— 真实 fold_placeholder 节点
//
//  占位符 `...` 是真实 inline atom 节点(非 Decoration.widget):
//   - 光标可自然停在两侧(不再受 widget side 限制)
//   - 可被 TextSelection 覆盖划选(原生选区能覆盖)
//   - 点击 → handleClickOn 展开(选区为空时)
//   - 划选覆盖 → Decoration.node 挂 is-selected 高亮
//   - Backspace/Delete → foldDeleteCommand(排在 keymap 链首)扩展删除
// ============================================================

describe('placeholder 交互 (v0.7.2)', () => {
  it('折叠后 fold_placeholder 节点出现在 heading 末尾', () => {
    const md = ['# A', '', 'p1', '', 'p2'].join('\n')
    const view = makeView(md)
    const h = findHeadingByText(view, 'A')!
    view.dispatch(view.state.tr.setMeta(foldKey, { toggle: h.contentStart }))

    const ph = findFoldPlaceholder(view)
    expect(ph).not.toBeNull()
    // fold_placeholder 在 heading 内部
    const $pos = view.state.doc.resolve(ph!.pos)
    expect($pos.parent.type.name).toBe('heading')
    view.destroy()
  })

  it('展开后 fold_placeholder 节点消失', () => {
    const md = ['# A', '', 'p1'].join('\n')
    const view = makeView(md)
    const h = findHeadingByText(view, 'A')!
    view.dispatch(view.state.tr.setMeta(foldKey, { toggle: h.contentStart }))
    expect(findFoldPlaceholder(view)).not.toBeNull()

    view.dispatch(view.state.tr.setMeta(foldKey, { toggle: h.contentStart }))
    expect(findFoldPlaceholder(view)).toBeNull()
    view.destroy()
  })

  it('点击 heading 占位符(选区为空)→ 展开折叠', () => {
    const md = ['# A', '', 'p1', '', 'p2'].join('\n')
    const view = makeView(md)
    const h = findHeadingByText(view, 'A')!
    view.dispatch(view.state.tr.setMeta(foldKey, { toggle: h.contentStart }))
    expect(foldKey.getState(view.state)!.collapsedSet.size).toBe(1)

    // 确保选区为空(纯点击场景)
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, 1)))

    // 模拟 handleClickOn(真实节点由 PM handleClickOn prop 处理)
    const ph = findFoldPlaceholder(view)!
    view.someProp('handleClickOn', (handler) => {
      if (handler) return handler(view, ph.pos, ph.node, ph.pos, {} as MouseEvent, true)
      return false
    })

    // 点击 = 展开
    expect(foldKey.getState(view.state)!.collapsedSet.size).toBe(0)
    expect(findFoldPlaceholder(view)).toBeNull()
    view.destroy()
  })

  it('DOM mousedown→mouseup 点击 `...` 右半侧(posAtCoords 吸附到 ph.pos+1)同样展开', () => {
    const md = ['# 许愿', '', 'p1', '', 'p2'].join('\n')
    const view = makeView(md)
    const h = findHeadingByText(view, '许愿')!
    view.dispatch(view.state.tr.setMeta(foldKey, { toggle: h.contentStart }))
    expect(foldKey.getState(view.state)!.collapsedSet.size).toBe(1)

    const ph = findFoldPlaceholder(view)!
    const phDom = view.dom.querySelector('.velo-fold-placeholder') as HTMLElement
    expect(phDom).not.toBeNull()

    // 模拟浏览器点击 `...` 右半侧:posAtCoords 将光标吸附到 ph.pos + 1,inside 仍为 ph.pos
    view.posAtCoords = () => ({ pos: ph.pos + 1, inside: ph.pos, affinity: 0 })
    view.focus()
    phDom.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }))
    phDom.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 0 }))

    expect(foldKey.getState(view.state)!.collapsedSet.size).toBe(0)
    expect(findFoldPlaceholder(view)).toBeNull()
    view.destroy()
  })

  it('DOM mousedown→mouseup 点击 `...` 后方空白(inside=heading)不展开且光标落到末尾', () => {
    const md = ['# 许愿', '', 'p1', '', 'p2'].join('\n')
    const view = makeView(md)
    const h = findHeadingByText(view, '许愿')!
    view.dispatch(view.state.tr.setMeta(foldKey, { toggle: h.contentStart }))
    const ph = findFoldPlaceholder(view)!
    const headingDom = view.dom.querySelector('h1') as HTMLElement

    // 点击 `...` 之后空白:pos 为 ph.pos + 1,inside 为 heading 起点而非 fold_placeholder
    view.posAtCoords = () => ({ pos: ph.pos + 1, inside: h.pos, affinity: 0 })
    view.focus()
    headingDom.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }))
    headingDom.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 0 }))

    expect(foldKey.getState(view.state)!.collapsedSet.size).toBe(1)
    expect(view.state.selection.from).toBe(ph.pos + 1)
    expect(view.state.selection.empty).toBe(true)
    view.destroy()
  })

  it('点击 `...` 展开后 toggle 按钮的 data-fold-state 复原为 expanded', () => {
    const md = ['# A', '', 'p1', '', 'p2'].join('\n')
    const view = makeView(md)
    const h = findHeadingByText(view, 'A')!
    view.dispatch(view.state.tr.setMeta(foldKey, { toggle: h.contentStart }))

    // 折叠态:toggle 按钮是 collapsed
    const toggleCollapsed = view.dom.querySelector('.velo-fold-toggle') as HTMLElement
    expect(toggleCollapsed.getAttribute('data-fold-state')).toBe('collapsed')

    // 确保选区为空(纯点击场景)
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, 1)))

    // 模拟 handleClickOn 点击 `...` 展开
    const ph = findFoldPlaceholder(view)!
    view.someProp('handleClickOn', (handler) => {
      if (handler) return handler(view, ph.pos, ph.node, ph.pos, {} as MouseEvent, true)
      return false
    })

    // 展开后:toggle 按钮应复原为 expanded(syncToggleState 在 view.update 中同步)
    const toggleExpanded = view.dom.querySelector('.velo-fold-toggle') as HTMLElement
    expect(toggleExpanded.getAttribute('data-fold-state')).toBe('expanded')
    view.destroy()
  })

  it('拖选后有选区时点击 `...` → 不展开(避免误触发)', () => {
    const md = ['# A', '', 'p1', '', 'p2'].join('\n')
    const view = makeView(md)
    const h = findHeadingByText(view, 'A')!
    view.dispatch(view.state.tr.setMeta(foldKey, { toggle: h.contentStart }))

    // 模拟拖选后状态:非空选区
    view.dispatch(view.state.tr.setSelection(
      TextSelection.create(view.state.doc, 1, 2),
    ))

    const ph = findFoldPlaceholder(view)!
    view.someProp('handleClickOn', (handler) => {
      if (handler) return handler(view, ph.pos, ph.node, ph.pos, {} as MouseEvent, true)
      return false
    })

    // 有选区 → 不展开
    expect(foldKey.getState(view.state)!.collapsedSet.size).toBe(1)
    view.destroy()
  })

  it('划选 head 文字到 `...` → is-selected 高亮;移开 → 取消', () => {
    const md = ['# A', '', 'p1'].join('\n')
    const view = makeView(md)
    const h = findHeadingByText(view, 'A')!
    view.dispatch(view.state.tr.setMeta(foldKey, { toggle: h.contentStart }))

    const ph = findFoldPlaceholder(view)!
    // 划选 [head 文本起点, fold_placeholder 末尾]
    view.dispatch(view.state.tr.setSelection(
      TextSelection.create(view.state.doc, h.pos + 1, ph.pos + 1),
    ))

    // is-selected 高亮(Decoration.node 给 fold_placeholder DOM 挂 class)
    const phDom = view.dom.querySelector('.velo-fold-placeholder') as HTMLElement
    expect(phDom?.classList.contains('is-selected')).toBe(true)

    // 移开选区(空选区)→ 取消高亮
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, 1)))
    const phDom2 = view.dom.querySelector('.velo-fold-placeholder') as HTMLElement
    expect(phDom2?.classList.contains('is-selected')).toBe(false)
    view.destroy()
  })

  it('划选 head 到 `...` → Backspace → head+折叠内容一起删 + 折叠点清除(不串到 # B)', () => {
    const md = ['# A', '', 'p1', '', 'p2', '', '# B', '', 'p3'].join('\n')
    const view = makeView(md)
    const h = findHeadingByText(view, 'A')!
    view.dispatch(view.state.tr.setMeta(foldKey, { toggle: h.contentStart }))

    // 划选 head 文字到 `...`:选区覆盖 fold_placeholder 节点
    const ph = findFoldPlaceholder(view)!
    view.dispatch(view.state.tr.setSelection(
      TextSelection.create(view.state.doc, h.pos + 1, ph.pos + 1),
    ))

    // Backspace → foldDeleteCommand 扩展删除到 range[1]
    foldDeleteCommand(view.state, view.dispatch.bind(view))

    // 折叠点已清除 —— 关键:不串到 # B
    expect(foldKey.getState(view.state)!.collapsedSet.size).toBe(0)
    expect(view.state.doc.textContent).not.toContain('A')
    expect(view.state.doc.textContent).not.toContain('p1')
    expect(view.state.doc.textContent).not.toContain('p2')
    expect(view.state.doc.textContent).toContain('B')
    expect(view.state.doc.textContent).toContain('p3')
    // 无残留折叠
    expect(view.dom.querySelectorAll('.velo-folded').length).toBe(0)
    view.destroy()
  })

  it('list_item:划选首段到 `...` → Delete → 子项连同删除 + 折叠点清除', () => {
    const md = ['- top', '  - nested1', '  - nested2'].join('\n')
    const view = makeView(md)
    const li = findListItemByText(view, 'top')!
    view.dispatch(view.state.tr.setMeta(foldKey, { toggle: li.contentStart }))

    const ph = findFoldPlaceholder(view)!
    expect(ph).not.toBeNull()

    // 划选 [首段文本起点, fold_placeholder 末尾]
    view.dispatch(view.state.tr.setSelection(
      TextSelection.create(view.state.doc, li.contentStart + 1, ph.pos + 1),
    ))

    // Delete → foldDeleteCommand 扩展删除到 listItemEnd
    foldDeleteCommand(view.state, view.dispatch.bind(view))

    // 折叠点清除
    expect(foldKey.getState(view.state)!.collapsedSet.size).toBe(0)
    expect(view.state.doc.textContent).not.toContain('top')
    expect(view.state.doc.textContent).not.toContain('nested1')
    expect(view.state.doc.textContent).not.toContain('nested2')
    view.destroy()
  })

  it('选区不覆盖 fold_placeholder → foldDeleteCommand 不触发(返回 false)', () => {
    const md = ['# Hello', '', 'p1', '', 'p2'].join('\n')
    const view = makeView(md)
    const h = findHeadingByText(view, 'Hello')!
    view.dispatch(view.state.tr.setMeta(foldKey, { toggle: h.contentStart }))
    expect(foldKey.getState(view.state)!.collapsedSet.size).toBe(1)

    const ph = findFoldPlaceholder(view)!
    // 划选 heading 内部一段(不覆盖 fold_placeholder)
    view.dispatch(view.state.tr.setSelection(
      TextSelection.create(view.state.doc, 2, ph.pos),
    ))
    const phDom = view.dom.querySelector('.velo-fold-placeholder') as HTMLElement
    expect(phDom?.classList.contains('is-selected')).toBe(false)

    // foldDeleteCommand 不触发
    expect(foldDeleteCommand(view.state, view.dispatch.bind(view))).toBe(false)
    // 折叠态不变
    expect(foldKey.getState(view.state)!.collapsedSet.size).toBe(1)
    view.destroy()
  })

  it('仅选中 `...`(不覆盖 header)→ Backspace → 只删折叠内容, header 保留', () => {
    const md = ['# A', '', 'p1', '', 'p2', '', '# B', '', 'p3'].join('\n')
    const view = makeView(md)
    const h = findHeadingByText(view, 'A')!
    view.dispatch(view.state.tr.setMeta(foldKey, { toggle: h.contentStart }))

    const ph = findFoldPlaceholder(view)!
    // 仅划选 fold_placeholder 节点本身(不覆盖 header 文本)
    view.dispatch(view.state.tr.setSelection(
      TextSelection.create(view.state.doc, ph.pos, ph.pos + 1),
    ))

    const result = foldDeleteCommand(view.state, view.dispatch.bind(view))
    expect(result).toBe(true)

    // header A 保留,折叠内容 p1/p2 被删,`# B` / p3 不受影响
    expect(view.state.doc.textContent).toContain('A')
    expect(view.state.doc.textContent).not.toContain('p1')
    expect(view.state.doc.textContent).not.toContain('p2')
    expect(view.state.doc.textContent).toContain('B')
    expect(view.state.doc.textContent).toContain('p3')
    // 折叠点清除 + 无残留折叠 / 占位符
    expect(foldKey.getState(view.state)!.collapsedSet.size).toBe(0)
    expect(view.dom.querySelectorAll('.velo-folded').length).toBe(0)
    expect(findFoldPlaceholder(view)).toBeNull()
    view.destroy()
  })

  it('list_item:仅选中 `...` → Delete → 只删子项, 首段保留', () => {
    const md = ['- top', '  - nested1', '  - nested2'].join('\n')
    const view = makeView(md)
    const li = findListItemByText(view, 'top')!
    view.dispatch(view.state.tr.setMeta(foldKey, { toggle: li.contentStart }))

    const ph = findFoldPlaceholder(view)!
    // 仅划选 fold_placeholder 节点本身
    view.dispatch(view.state.tr.setSelection(
      TextSelection.create(view.state.doc, ph.pos, ph.pos + 1),
    ))

    const result = foldDeleteCommand(view.state, view.dispatch.bind(view))
    expect(result).toBe(true)

    // 首段 top 保留,嵌套子项被删
    expect(view.state.doc.textContent).toContain('top')
    expect(view.state.doc.textContent).not.toContain('nested1')
    expect(view.state.doc.textContent).not.toContain('nested2')
    expect(foldKey.getState(view.state)!.collapsedSet.size).toBe(0)
    view.destroy()
  })
})

describe('fold toggle 可见性', () => {
  it('末尾 heading(下方无内容)不显示 fold toggle', () => {
    const view = makeView('# Only')
    expect(view.dom.querySelectorAll('.velo-fold-toggle').length).toBe(0)
    view.destroy()
  })

  it('heading 直接紧跟同级标题不显示 fold toggle', () => {
    const view = makeView(['# A', '# B'].join('\n'))
    expect(view.dom.querySelectorAll('.velo-fold-toggle').length).toBe(0)
    view.destroy()
  })

  it('heading 直接紧跟更高级标题(h2 后 h1)不显示 fold toggle', () => {
    const view = makeView(['## A', '# B'].join('\n'))
    expect(view.dom.querySelectorAll('.velo-fold-toggle').length).toBe(0)
    view.destroy()
  })

  it('heading 有后续内容(展开态)显示 fold toggle', () => {
    const view = makeView(['# A', '', 'p1'].join('\n'))
    expect(view.dom.querySelectorAll('.velo-fold-toggle').length).toBe(1)
    view.destroy()
  })

  it('heading 有后续内容(折叠态)也显示 fold toggle', () => {
    const view = makeView(['# A', '', 'p1'].join('\n'))
    const h = findHeadingByText(view, 'A')!
    view.dispatch(view.state.tr.setMeta(foldKey, { toggle: h.contentStart }))
    expect(view.dom.querySelectorAll('.velo-fold-toggle').length).toBe(1)
    view.destroy()
  })

  it('删掉 `...` 后原 header 不再显示 fold toggle(回归:删除不残留按钮)', () => {
    const md = ['# A', '', 'p1', '', 'p2', '', '# B', '', 'p3'].join('\n')
    const view = makeView(md)
    const hA = findHeadingByText(view, 'A')!
    view.dispatch(view.state.tr.setMeta(foldKey, { toggle: hA.contentStart }))
    // 折叠前 A 有 toggle
    expect(view.dom.querySelector(`.velo-fold-toggle[data-fold-cs="${hA.contentStart}"]`)).not.toBeNull()

    const ph = findFoldPlaceholder(view)!
    // 仅划选 `...` 节点
    view.dispatch(view.state.tr.setSelection(
      TextSelection.create(view.state.doc, ph.pos, ph.pos + 1),
    ))
    foldDeleteCommand(view.state, view.dispatch.bind(view))

    // 删除折叠内容后 A 下方无内容 → A 的 toggle 消失
    expect(view.dom.querySelector(`.velo-fold-toggle[data-fold-cs="${hA.contentStart}"]`)).toBeNull()
    // B 仍有内容(p3)→ B 的 toggle 仍在
    const hB = findHeadingByText(view, 'B')!
    expect(view.dom.querySelector(`.velo-fold-toggle[data-fold-cs="${hB.contentStart}"]`)).not.toBeNull()
    view.destroy()
  })
})

// ============================================================
//  auto-expand on type-after-placeholder (v0.7.3)
//
//  光标正紧贴折叠态 `...` 之后输入字符 / Enter → 展开折叠,并把光标 / 新内容
//  重定向到折叠区段末尾(语义:在 `...` 后输入 = 在折叠内容末尾追加)。
//  仅当 选区为空 + 前一节点是折叠态 fold_placeholder 时命中;否则不拦截。
// ============================================================

describe('auto-expand on type-after-placeholder (v0.7.3)', () => {
  it('heading:光标在 `...` 后输入字符 → 展开 + 字符追加到折叠内容末尾', () => {
    const md = ['# A', '', 'p1', '', 'p2'].join('\n')
    const view = makeView(md)
    const h = findHeadingByText(view, 'A')!
    view.dispatch(view.state.tr.setMeta(foldKey, { toggle: h.contentStart }))

    const ph = findFoldPlaceholder(view)!
    // 光标移到 `...` 之后(紧贴)
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, ph.pos + 1)))

    const handled = view.someProp('handleTextInput', (handler) => {
      if (handler) return handler(view, ph.pos + 1, ph.pos + 1, 'xyz', () => view.state.tr)
      return false
    })
    expect(handled).toBe(true)

    // 折叠展开:placeholder 消失、collapsedSet 清空
    expect(findFoldPlaceholder(view)).toBeNull()
    expect(foldKey.getState(view.state)!.collapsedSet.size).toBe(0)
    // `xyz` 追加到折叠内容末尾(p2 之后),而非顶到 header 之后
    expect(view.state.doc.textContent).toContain('p2xyz')
    expect(view.state.doc.textContent.endsWith('xyz')).toBe(true)
    expect(view.state.selection.empty).toBe(true)
    // Bug 1 回归:展开后在 `...` 后输入,光标必须落到折叠内容末尾(p2 内),
    // 不能停在 `...` 原位置(标题之后)。insertText 仅在"插入点==当前选区"时
    // 才移动选区,这里当前选区在 placeholder,handleTextInput 必须显式
    // setSelection 到插入点之后,否则光标卡在标题后。
    const $cur = view.state.doc.resolve(view.state.selection.from)
    expect($cur.parent.type.name).toBe('paragraph')
    expect(view.state.doc.textContent.indexOf('xyz')).toBeGreaterThan(view.state.doc.textContent.indexOf('p2'))
    view.destroy()
  })

  it('heading:光标在 `...` 后按 Enter → 展开 + 在折叠内容末尾后插入空行(return true)', () => {
    const md = ['# A', '', 'p1', '', 'p2'].join('\n')
    const view = makeView(md)
    const h = findHeadingByText(view, 'A')!
    view.dispatch(view.state.tr.setMeta(foldKey, { toggle: h.contentStart }))

    const ph = findFoldPlaceholder(view)!
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, ph.pos + 1)))

    const handled = foldEnterCommand(view.state, (tr) => view.dispatch(tr))
    expect(handled).toBe(true)

    expect(findFoldPlaceholder(view)).toBeNull()
    expect(foldKey.getState(view.state)!.collapsedSet.size).toBe(0)
    // 光标落在折叠内容末尾后的新空段落内
    const $cur = view.state.doc.resolve(view.state.selection.from)
    expect($cur.parent.type.name).toBe('paragraph')
    expect($cur.parent.textContent).toBe('')
    expect(view.state.selection.empty).toBe(true)
    view.destroy()
  })

  it('list_item:光标在 `...` 后输入字符 → 展开 + 字符追加到折叠内容末尾', () => {
    const md = ['- top', '  - nested1', '  - nested2'].join('\n')
    const view = makeView(md)
    const li = findListItemByText(view, 'top')!
    view.dispatch(view.state.tr.setMeta(foldKey, { toggle: li.contentStart }))

    const ph = findFoldPlaceholder(view)!
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, ph.pos + 1)))

    const handled = view.someProp('handleTextInput', (handler) => {
      if (handler) return handler(view, ph.pos + 1, ph.pos + 1, 'tail', () => view.state.tr)
      return false
    })
    expect(handled).toBe(true)

    expect(findFoldPlaceholder(view)).toBeNull()
    expect(foldKey.getState(view.state)!.collapsedSet.size).toBe(0)
    // `tail` 追加到最后一个嵌套子项(nested2)末尾
    expect(view.state.doc.textContent).toContain('nested2tail')
    view.destroy()
  })

  it('折叠态但光标不在 `...` 后 → 不拦截(handleTextInput 返回 false)', () => {
    const md = ['# A', '', 'p1', '', 'p2'].join('\n')
    const view = makeView(md)
    const h = findHeadingByText(view, 'A')!
    view.dispatch(view.state.tr.setMeta(foldKey, { toggle: h.contentStart }))
    // 光标放在 heading 文本起点(pos 1),不在 placeholder 后
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)))

    const handled = view.someProp('handleTextInput', (handler) => {
      if (handler) return handler(view, 1, 1, 'x', () => view.state.tr)
      return false
    })
    expect(handled).toBeFalsy()
    // 折叠态保持不变(未被误展开 / 误删)
    expect(foldKey.getState(view.state)!.collapsedSet.size).toBe(1)
    view.destroy()
  })

  it('未折叠(无 placeholder)时正常输入不受影响(handleTextInput 返回 false)', () => {
    const md = ['# A', '', 'p1'].join('\n')
    const view = makeView(md)
    // 不折叠 → 无 placeholder,heading 末尾没有可拦截的节点
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)))
    const handled = view.someProp('handleTextInput', (handler) => {
      if (handler) return handler(view, 1, 1, 'x', () => view.state.tr)
      return false
    })
    expect(handled).toBeFalsy()
    view.destroy()
  })
})
