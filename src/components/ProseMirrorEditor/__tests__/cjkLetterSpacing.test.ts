// CJK 字间距装饰 plugin 测试(始终开启)
//
// 测例覆盖:
// 1. 纯 CJK 段落 → 有 .cjk-spacing span
// 2. CJK + Latin 混排 → 只 CJK 字符段被包裹,Latin 不受影响
// 3. CJK 标点分段 → CJK 标点也算 CJK 字符(全角标点在 \uFF00-\uFFEF 范围)
// 4. 多段落 → 每段独立扫描
// 5. 代码块内 CJK → 不添加装饰(code_block 子树跳过)
// 6. 增量更新:在 CJK 段中间插入字符 → 装饰正确更新
// 7. 增量更新:删除 CJK 段部分字符 → 装饰正确更新

import { afterEach, describe, expect, it } from 'vitest'
import { EditorState, TextSelection } from 'prosemirror-state'
import type { Plugin } from 'prosemirror-state'
import { EditorView } from 'prosemirror-view'
import { schema } from '../editor/schema'
import { fromMarkdown } from '../editor/markdownIO'
import { cjkLetterSpacingPlugin } from '../plugins/cjkLetterSpacing'
import { markSourceEditPlugin } from '../plugins/markSourceEdit'
import { linkClickPlugin } from '../plugins/linkClick'

// ============================================================
//  工具
// ============================================================

function makeView(initialMd: string, extraPlugins: Plugin[] = []): EditorView {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const state = EditorState.create({
    schema,
    doc: fromMarkdown(initialMd, schema),
    plugins: [...extraPlugins, cjkLetterSpacingPlugin],
  })
  return new EditorView(container, { state })
}

function cjkSpans(view: EditorView): HTMLElement[] {
  return Array.from(view.dom.querySelectorAll('.cjk-spacing'))
}

// ============================================================
//  Setup
// ============================================================

afterEach(() => {
  document.querySelectorAll('.ProseMirror').forEach((el) => {
    const parent = el.parentElement
    if (parent) parent.remove()
  })
})

// ============================================================
//  测例
// ============================================================

describe('cjkLetterSpacingPlugin', () => {
  it('1. 纯 CJK 段落 → 有 .cjk-spacing span', () => {
    const view = makeView('这是一段中文')
    const spans = cjkSpans(view)
    expect(spans.length).toBeGreaterThan(0)
    // 整个 CJK 文本应被一个连续 span 包裹
    expect(spans[0]!.textContent).toBe('这是一段中文')
    view.destroy()
  })

  it('2. CJK + Latin 混排 → 只 CJK 字符段被包裹', () => {
    const view = makeView('这是 English 中文 mixed')
    const spans = cjkSpans(view)
    expect(spans.length).toBe(2) // 「这是」和「中文」各一个 span
    expect(spans[0]!.textContent).toBe('这是')
    expect(spans[1]!.textContent).toBe('中文')
    view.destroy()
  })

  it('3. CJK 标点分段 → 全角标点也在 CJK 范围内,连续 CJK 标点+汉字一个 span', () => {
    const view = makeView('你好，世界。')
    const spans = cjkSpans(view)
    // 全角逗号 \uFF0C 和句号 \u3002 都在 CJK 范围内 → 整段一个 span
    expect(spans.length).toBe(1)
    expect(spans[0]!.textContent).toBe('你好，世界。')
    view.destroy()
  })

  it('4. 多段落 → 每段独立扫描', () => {
    const md = '第一段中文\n\n第二段中文'
    const view = makeView(md)
    const spans = cjkSpans(view)
    expect(spans.length).toBe(2)
    expect(spans[0]!.textContent).toBe('第一段中文')
    expect(spans[1]!.textContent).toBe('第二段中文')
    view.destroy()
  })

  it('5. 代码块内 CJK → 不添加装饰', () => {
    const md = '```js\n// 中文注释\nconst x = 1\n```'
    const view = makeView(md)
    const spans = cjkSpans(view)
    expect(spans.length).toBe(0)
    view.destroy()
  })

  it('6. 增量更新:在 CJK 段中间插入字符 → 装饰正确更新', () => {
    const view = makeView('你好')
    expect(cjkSpans(view)[0]!.textContent).toBe('你好')

    // 在「你」和「好」之间插入「们」
    // <p> 的内容起始 pos = 1，pos 2 = 「你」之后
    const paraStart = 1
    view.dispatch(view.state.tr.insertText('们', paraStart + 1)) // 插入到「你」之后

    const spans = cjkSpans(view)
    expect(spans.length).toBe(1)
    expect(spans[0]!.textContent).toBe('你们好')
    view.destroy()
  })

  it('7. 增量更新:删除 CJK 段部分字符 → 装饰正确更新', () => {
    const view = makeView('你好世界')
    expect(cjkSpans(view)[0]!.textContent).toBe('你好世界')

    // 删除「好世」:pos 1 = 「你」之前,pos 2 = 「好」之前,pos 4 = 「界」之前
    // tr.delete(2, 4) 删除位置 2~4 之间的字符 = 「好世」
    const paraStart = 1
    view.dispatch(view.state.tr.delete(paraStart + 1, paraStart + 3))

    const spans = cjkSpans(view)
    expect(spans.length).toBe(1)
    expect(spans[0]!.textContent).toBe('你界')
    view.destroy()
  })

  it('8. 行内代码内 CJK（折叠态）→ 不添加 .cjk-spacing 装饰', () => {
    const view = makeView('或 `__粗体__`。')
    const spans = cjkSpans(view).map(el => el.textContent)
    expect(spans).toEqual(['或', '。'])
    expect(view.dom.querySelectorAll('code .cjk-spacing')).toHaveLength(0)
    view.destroy()
  })

  it('9. 行内代码展开态（markSourceEdit）→ .velo-md-code 不被 .cjk-spacing 拆成三段', () => {
    const view = makeView('或 `__粗体__`。', [markSourceEditPlugin])
    // 光标落入行内代码 `__粗体__` 内部，触发 markSourceEdit 展开
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 5)))
    expect(view.state.doc.textContent).toBe('或 `__粗体__`。')

    const codeSpans = Array.from(view.dom.querySelectorAll('.velo-md-code'))
    expect(codeSpans).toHaveLength(1)
    expect(codeSpans[0]!.textContent).toBe('__粗体__')
    expect(codeSpans[0]!.classList.contains('cjk-spacing')).toBe(false)

    // 外部正文 CJK 仍保留字间距
    expect(cjkSpans(view).map(el => el.textContent)).toEqual(['或', '。'])
    view.destroy()
  })

  it('10. 嵌套粗体与行内代码展开态 → 仅行内代码区跳过 .cjk-spacing，外层中文保留', () => {
    const view = makeView('**中文 `__粗体__` 中文**', [markSourceEditPlugin])
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 3)))

    const codeSpans = Array.from(view.dom.querySelectorAll('.velo-md-code'))
    expect(codeSpans).toHaveLength(1)
    expect(codeSpans[0]!.textContent).toBe('__粗体__')
    expect(cjkSpans(view).map(el => el.textContent)).toEqual(['中文', '中文'])
    view.destroy()
  })

  it('11. 链接内含行内代码展开态（linkClick）→ .velo-md-code 保持单段胶囊', () => {
    const view = makeView('前 [`__粗体__`](./a.md) 后', [linkClickPlugin])
    const anchor = view.dom.querySelector('a')!
    anchor.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))

    const codeSpans = Array.from(view.dom.querySelectorAll('.velo-md-code'))
    expect(codeSpans).toHaveLength(1)
    expect(codeSpans[0]!.textContent).toBe('__粗体__')
    expect(cjkSpans(view).map(el => el.textContent)).toEqual(['前', '后'])
    view.destroy()
  })

  it('12. 边界删除（删首字）与切换 code mark → 增量更新正确', () => {
    const view = makeView('你好')
    // 删除首字「你」(pos 1..2)
    view.dispatch(view.state.tr.delete(1, 2))
    expect(cjkSpans(view).map(el => el.textContent)).toEqual(['好'])

    // 添加 code mark → 移除 .cjk-spacing；移除 code mark → 恢复 .cjk-spacing
    const codeMark = schema.marks.code.create()
    view.dispatch(view.state.tr.addMark(1, 2, codeMark))
    expect(cjkSpans(view)).toHaveLength(0)

    view.dispatch(view.state.tr.removeMark(1, 2, schema.marks.code))
    expect(cjkSpans(view).map(el => el.textContent)).toEqual(['好'])
    view.destroy()
  })
})
