import { describe, expect, it, beforeAll } from 'vitest'

import { EditorState, TextSelection } from 'prosemirror-state'

import { EditorView } from 'prosemirror-view'

import { schema } from '../editor/schema'

import { linkClickPlugin } from '../plugins/linkClick'

import { syntaxAutoFormatPlugin } from '../plugins/syntaxAutoFormat'

import { taskListPlugin } from '../nodes/TaskListNodeView'

import { registerBlockSyntax, registerInlineSyntax, _resetSyntaxRegistry } from '../editor/syntaxRegistry'

import { headingSyntax } from '../syntax/block/heading'

import { codeBlockSyntax } from '../syntax/block/codeBlock'

import { blockquoteSyntax } from '../syntax/block/blockquote'

import { bulletListSyntax } from '../syntax/block/bulletList'

import { orderedListSyntax } from '../syntax/block/orderedList'

import { hrSyntax } from '../syntax/block/hr'

import { frontmatterSyntax } from '../syntax/block/frontmatter'

import { alertSyntax } from '../syntax/block/alert'

import { footnoteRefSyntax } from '../syntax/inline/footnoteRef'

import { linkSyntax } from '../syntax/inline/link'

import { emphasisUnderscoreSyntax } from '../syntax/inline/emphasis'

import { emphasisStarSyntax } from '../syntax/inline/emphasisStar'

import { strongSyntax } from '../syntax/inline/strong'

import { strikeSyntax } from '../syntax/inline/strike'

import { highlightSyntax } from '../syntax/inline/highlight'

import { underlineSyntax } from '../syntax/inline/underline'

import { inlineCodeSyntax } from '../syntax/inline/code'

import { inlineMathSyntax } from '../syntax/inline/inlineMath'

import { subSyntax } from '../syntax/inline/sub'

import { supSyntax } from '../syntax/inline/sup'

import { htmlTagSyntax } from '../syntax/inline/htmlTag'

beforeAll(() => {
  _resetSyntaxRegistry()
  registerBlockSyntax(headingSyntax)
  registerBlockSyntax(codeBlockSyntax)
  registerBlockSyntax(blockquoteSyntax)
  registerBlockSyntax(bulletListSyntax)
  registerBlockSyntax(orderedListSyntax)
  // frontmatter 必须在 hr 之前:两者 pattern 重叠(---),frontmatter 仅在文档首段
  // 触发,hr 在任意位置触发;注册顺序决定优先级(与 syntax/index.ts 对齐)。
  registerBlockSyntax(frontmatterSyntax)
  registerBlockSyntax(hrSyntax)
  registerBlockSyntax(alertSyntax)
  registerInlineSyntax(linkSyntax)
  registerInlineSyntax(footnoteRefSyntax)
  registerInlineSyntax(inlineMathSyntax)
  // 与 syntax/index.ts 注册顺序对齐:emphasisStar → strong → sub → strike →
  // emphasisUnderscore → highlight → underline → sup
  registerInlineSyntax(emphasisStarSyntax)
  registerInlineSyntax(strongSyntax)
  registerInlineSyntax(subSyntax)
  registerInlineSyntax(strikeSyntax)
  registerInlineSyntax(emphasisUnderscoreSyntax)
  registerInlineSyntax(highlightSyntax)
  registerInlineSyntax(underlineSyntax)
  registerInlineSyntax(supSyntax)
  registerInlineSyntax(inlineCodeSyntax)
  registerInlineSyntax(htmlTagSyntax)
})

function mountView(blocks: ReturnType<typeof schema.node>[] = [schema.node('paragraph')]): {
  view: EditorView
  cleanup: () => void
} {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const doc = schema.node('doc', null, blocks)
  const state = EditorState.create({
    schema,
    doc,
    selection: TextSelection.atEnd(doc),
    plugins: [linkClickPlugin, syntaxAutoFormatPlugin, taskListPlugin],
  })
  const view = new EditorView(host, { state })
  return { view, cleanup: () => { view.destroy(); host.remove() } }
}

// 在 pos 位置插入文本(模拟用户键入)。先把 selection 置到 pos,再 insertText
// —— 这样 ProseMirror / 后续 appendTransaction 修改 doc 时,selection 由
// tr.mapping 自动平移,不需要测试自己算最终位置(算了也不准:框架会在
// 同一笔 appendTransaction 内吃掉前缀,doc 长度比 pos+text.length 短)。
function typeAt(view: EditorView, pos: number, text: string) {
  const tr1 = view.state.tr.setSelection(
    TextSelection.create(view.state.doc, pos),
  )
  view.dispatch(tr1)
  view.dispatch(view.state.tr.insertText(text))
}

describe('syntaxAutoFormat: inline syntaxes', () => {
  it('"[^xxx]" 紧贴光标(顺序输入)→ 转 footnote_reference', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('See ')]),
    ])
    typeAt(view, 5, '[^a]')
    const para = view.state.doc.firstChild!
    let foundRef = false
    para.forEach((child) => {
      if (child.type.name === 'footnote_reference' && child.textContent === 'a') foundRef = true
    })
    expect(foundRef).toBe(true)
    cleanup()
  })

  it('反向输入 "[^xxx]"(先 ] 后 [^xxx)→ 仍能触发(框架的关键改进)', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('See ')]),
    ])
    // 先输 "]" 在末尾
    typeAt(view, 5, ']')
    expect(view.state.doc.textContent).toBe('See ]')
    // 再在 "]" 之前补 "[^a"(原 InputRule 在这里完全不会触发,因末尾不是 ])
    typeAt(view, 5, '[^a')
    // 现在框架应该把 "[^a]" 整体识别并转换
    const para = view.state.doc.firstChild!
    let foundRef = false
    para.forEach((child) => {
      if (child.type.name === 'footnote_reference' && child.textContent === 'a') foundRef = true
    })
    expect(foundRef).toBe(true)
    cleanup()
  })

  it('粘贴含 [text](url) → 自动加 link mark', () => {
    const { view, cleanup } = mountView()
    view.dispatch(view.state.tr.insertText('[Velo](https://github.com/velo)', 1))
    const para = view.state.doc.firstChild!
    const link = Array.from({ length: para.childCount }, (_, i) => para.child(i))
      .find(c => c.text === 'Velo')
    expect(link?.marks.find(m => m.type.name === 'link')?.attrs.href).toBe('https://github.com/velo')
    cleanup()
  })

  it('已有 footnote_reference 的段落里再输入 [^c] → 位置不偏(回归 textBetween 位置错位)', () => {
    // footnote_reference 是 content:'text*' 的非 atom 节点,textBetween 会递进
    // 取 text content('xy',2 字符),但节点占 nodeSize=4(open+content+close)。
    // blockText 字符数 < doc 位置数,match.index 映射回 doc 偏前 2 → 删错位置。
    const fnRef = schema.nodes.footnote_reference.create(null, schema.text('xy'))
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [
        schema.text('ab'),
        fnRef,
        schema.text(' '),
      ]),
    ])
    // 光标放到空格后(pos = 1 + 2 + 4 + 1 = 8),输入 [^c]
    typeAt(view, 8, '[^c]')
    const para = view.state.doc.firstChild!
    // 期望:ab + footnote_reference('xy') + ' ' + footnote_reference('c')
    const children = Array.from({ length: para.childCount }, (_, i) => para.child(i))
    const refs = children.filter(c => c.type.name === 'footnote_reference')
    expect(refs.length).toBe(2)
    expect(refs[0].textContent).toBe('xy')
    expect(refs[1].textContent).toBe('c')
    // 'ab' 和 ' ' 不能被删
    expect(para.textContent).toBe('abxy c')
    cleanup()
  })

  it('"$x$" 段中键入 → 转 math_inline', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('See ')]),
    ])
    typeAt(view, 5, '$E=mc^2$')
    const para = view.state.doc.firstChild!
    let foundMath = false
    para.forEach((child) => {
      if (child.type.name === 'math_inline' && child.textContent === '$E=mc^2$') foundMath = true
    })
    expect(foundMath).toBe(true)
    cleanup()
  })

  it('"$x$" 键入完成后光标停在节点内末尾(不立即隐藏 $x$)', () => {
    // 用户主诉:打完最后一个 $ 立即变 Katex 形态隐藏了 $x$,希望光标还停在
    // 末尾 $ 之后,同时显示 $x$ + 渲染层;继续输入别的字符(光标移出)才隐藏。
    // 这里只断言 selection 位置(inlineMath.ts 改动核心);data-mode 的 edit 态
    // 保持由 isCursorInNode 保证(光标在节点内 → edit),mathInlineDualMode.test.ts
    // 已覆盖。
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('See ')]),
    ])
    typeAt(view, 5, '$x$')

    // 找到 math_inline 节点位置
    let nodePos = -1
    view.state.doc.descendants((node, pos) => {
      if (node.type.name === 'math_inline') { nodePos = pos; return false }
      return true
    })
    expect(nodePos).toBeGreaterThanOrEqual(0)

    // content = `$x$`(3 字符),nodeSize = 5;节点内末尾(close tag 之前)= nodePos + 4
    // 光标在此位置 → isCursorInNode true → edit 态保持
    expect(view.state.selection.head).toBe(nodePos + 4)

    cleanup()
  })

  it('"$$x$$" 段中键入 → 转 math_inline,前后不留多余 $', () => {
    // 用户主诉:输入 $$x$$ 移开光标后,看到「$ 跟 katex 渲染的 x」——
    // 根因:旧正则 /\$([^$\n]+)\$/g 在 $$x$$ 上只匹配中间 3 字符 $x$,
    // 首尾两个 $ 留在段落里成普通文本 → 视觉上 "$ + math + $"。
    // 新正则 /(\$\$?)([^$\n]+)\1/g 用反向引用配对首尾 $ 数量,完整吞下 $$x$$。
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('See ')]),
    ])
    typeAt(view, 5, '$$x$$')

    const para = view.state.doc.firstChild!
    let mathText: string | null = null
    let mathCount = 0
    para.forEach((child) => {
      if (child.type.name === 'math_inline') {
        mathCount++
        mathText = child.textContent
      }
    })
    // 唯一 1 个 math 节点,content 含完整 $$x$$
    expect(mathCount).toBe(1)
    expect(mathText).toBe('$$x$$')

    // 段落中除 math 节点外不应残留任何 $ 字符(text 含 math content)
    // 实际就是 math 节点本身,外层 text "See " 不应被切碎
    const allText = para.textContent
    expect(allText).toBe('See $$x$$')
    cleanup()
  })

  it('"$$x$$" 逐字符键入(模拟真实输入)→ 不在 $$x$ 中间态误匹配', () => {
    // 用户主诉:逐字符输入 $$x$$ 时,打完 $$x$ 的瞬间 regex 从 index 1 匹配 $x$,
    // 把 $x$ 转成 math_inline 留下前导 $ → 用户看到 "$ + katex",序列化后变 \$$x$。
    // 修复:正则加 (?<!\$) 负向后行断言,$$x$ 中间态不匹配,等输完 $$x$$ 才完整转换。
    // typeAt 一次性插入掩盖了此问题,这里逐字符 dispatch 验证。
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('See ')]),
    ])
    // 逐字符输入 $ $ x $ $
    for (const ch of ['$', '$', 'x', '$', '$']) {
      const pos = view.state.selection.head
      view.dispatch(view.state.tr.insertText(ch, pos))
    }

    const para = view.state.doc.firstChild!
    let mathText: string | null = null
    let mathCount = 0
    para.forEach((child) => {
      if (child.type.name === 'math_inline') {
        mathCount++
        mathText = child.textContent
      }
    })
    expect(mathCount).toBe(1)
    expect(mathText).toBe('$$x$$')
    expect(para.textContent).toBe('See $$x$$')
    cleanup()
  })

  it('"_italic_" 段中键入 → 加 emphasis mark', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('See ')]),
    ])
    typeAt(view, 5, '_italic_')
    const para = view.state.doc.firstChild!
    const italic = Array.from({ length: para.childCount }, (_, i) => para.child(i))
      .find(c => c.text === 'italic')
    expect(italic?.marks.find(m => m.type.name === 'emphasis')).toBeDefined()
    cleanup()
  })

  it('"~~strike~~" 段中键入 → 加 strike mark', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('See ')]),
    ])
    typeAt(view, 5, '~~bad~~')
    const para = view.state.doc.firstChild!
    const struck = Array.from({ length: para.childCount }, (_, i) => para.child(i))
      .find(c => c.text === 'bad')
    expect(struck?.marks.find(m => m.type.name === 'strike_through')).toBeDefined()
    cleanup()
  })

  it('"<u>u</u>" 段中键入 → 加 underline mark', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('See ')]),
    ])
    typeAt(view, 5, '<u>u</u>')
    const para = view.state.doc.firstChild!
    const underlined = Array.from({ length: para.childCount }, (_, i) => para.child(i))
      .find(c => c.text === 'u')
    expect(underlined?.marks.find(m => m.type.name === 'underline')).toBeDefined()
    cleanup()
  })

  it('"`code`" 段中键入 → 加 code mark(行内代码实时转换)', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('See ')]),
    ])
    typeAt(view, 5, '`fn`')
    const para = view.state.doc.firstChild!
    const code = Array.from({ length: para.childCount }, (_, i) => para.child(i))
      .find(c => c.text === 'fn')
    expect(code?.marks.find(m => m.type.name === 'code')).toBeDefined()
    // 回写 round-trip:`fn` 仍可序列化为 `fn`
    expect(para.textContent).toBe('See fn')
    cleanup()
  })

  it('"``code``" 双 backtick 段中键入 → 加 code mark(backref 对称)', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('See ')]),
    ])
    typeAt(view, 5, '``fn``')
    const para = view.state.doc.firstChild!
    const code = Array.from({ length: para.childCount }, (_, i) => para.child(i))
      .find(c => c.text === 'fn')
    expect(code?.marks.find(m => m.type.name === 'code')).toBeDefined()
    cleanup()
  })

  it('code_block 内键入 `fn` 不转行内 code(黑名单容器)', () => {
    const { view, cleanup } = mountView([
      schema.node('code_block', null, [schema.text('see ')]),
    ])
    typeAt(view, 1 + 'see '.length, '`fn`')
    // 仍是 code_block,内部为字面量 `fn`(无 code mark)
    const block = view.state.doc.firstChild!
    expect(block.type.name).toBe('code_block')
    expect(block.textContent).toBe('see `fn`')
    cleanup()
  })

  it('"<kbd>Mod</kbd>" 段中键入 → 转 html_inline', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('Press ')]),
    ])
    typeAt(view, 7, '<kbd>Mod</kbd>')
    const para = view.state.doc.firstChild!
    let found = false
    para.forEach((child) => {
      if (child.type.name === 'html_inline' && child.attrs.value === '<kbd>Mod</kbd>') found = true
    })
    expect(found).toBe(true)
    cleanup()
  })

  it('"<br/>" 自闭合标签 → 转 html_inline', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('Line 1')]),
    ])
    typeAt(view, 7, '<br/>')
    const para = view.state.doc.firstChild!
    let found = false
    para.forEach((child) => {
      if (child.type.name === 'html_inline' && child.attrs.value === '<br/>') found = true
    })
    expect(found).toBe(true)
    cleanup()
  })

  it('"<kbd class="key">Mod</kbd>" 带属性 → 转 html_inline', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('Press ')]),
    ])
    typeAt(view, 7, '<kbd class="key">Mod</kbd>')
    const para = view.state.doc.firstChild!
    let found = false
    para.forEach((child) => {
      if (child.type.name === 'html_inline' && child.attrs.value === '<kbd class="key">Mod</kbd>') found = true
    })
    expect(found).toBe(true)
    cleanup()
  })

  it('开/闭标签名不一致("<div>a</span>")→ 不触发', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, []),
    ])
    typeAt(view, 1, '<div>a</span>')
    const para = view.state.doc.firstChild!
    // 应该仍是 text,不是 html_inline
    let hasHtmlInline = false
    para.forEach((child) => {
      if (child.type.name === 'html_inline') hasHtmlInline = true
    })
    expect(hasHtmlInline).toBe(false)
    cleanup()
  })

  // ------------------------------------------------------------------
  //  word 字符紧邻 inline 标记的语法(highlight / strike / sub)
  //  旧版 lookbehind 含 \w 导致 `a==bc==` / `a~~b~~` / `H~2~O` 无法识别,
  //  已移除 \w,与 remark 解析端(remarkHighlight / remark-gfm / remarkSupSub)对齐。
  // ------------------------------------------------------------------

  it('"a==bc==" 段中键入(word 字符紧邻 ==)→ 加 highlight mark', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('x ')]),
    ])
    typeAt(view, 3, 'a==bc==')
    const para = view.state.doc.firstChild!
    const hl = Array.from({ length: para.childCount }, (_, i) => para.child(i))
      .find(c => c.text === 'bc')
    expect(hl?.marks.find(m => m.type.name === 'highlight')).toBeDefined()
    cleanup()
  })

  it('heading 中 "a==bc==" → highlight 仍命中(标题内 inline 语法)', () => {
    // 先建 heading 节点,模拟 `# ` 已触发后的状态
    const { view, cleanup } = mountView([
      schema.node('heading', { level: 1 }, [schema.text('a')]),
    ])
    // 在 heading 内容后逐字符输入 ==bc==
    typeAt(view, 2, '==bc==')
    const heading = view.state.doc.firstChild!
    expect(heading.type.name).toBe('heading')
    const hl = Array.from({ length: heading.childCount }, (_, i) => heading.child(i))
      .find(c => c.text === 'bc')
    expect(hl?.marks.find(m => m.type.name === 'highlight')).toBeDefined()
    cleanup()
  })

  it('黏贴 "# a==bc==" → heading + highlight 都命中(block 命中后 inline 不跳过)', () => {
    const { view, cleanup } = mountView()
    // 一次性插入整段 —— block(heading) 和 inline(highlight) 必须在同一笔处理
    typeAt(view, 1, '# a==bc==')
    const heading = view.state.doc.firstChild!
    expect(heading.type.name).toBe('heading')
    expect(heading.attrs.level).toBe(1)
    const hl = Array.from({ length: heading.childCount }, (_, i) => heading.child(i))
      .find(c => c.text === 'bc')
    expect(hl?.marks.find(m => m.type.name === 'highlight')).toBeDefined()
    cleanup()
  })

  it('"a~~bc~~" 段中键入(word 字符紧邻 ~~)→ 加 strike mark', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('x ')]),
    ])
    typeAt(view, 3, 'a~~bc~~')
    const para = view.state.doc.firstChild!
    const struck = Array.from({ length: para.childCount }, (_, i) => para.child(i))
      .find(c => c.text === 'bc')
    expect(struck?.marks.find(m => m.type.name === 'strike_through')).toBeDefined()
    cleanup()
  })

  it('"H~2~O" 段中键入(word 字符紧邻 ~)→ 加 subscript mark(化学式)', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('x ')]),
    ])
    typeAt(view, 3, 'H~2~O')
    const para = view.state.doc.firstChild!
    const sub = Array.from({ length: para.childCount }, (_, i) => para.child(i))
      .find(c => c.text === '2')
    expect(sub?.marks.find(m => m.type.name === 'subscript')).toBeDefined()
    cleanup()
  })
})

// =====================================================================
//  v0.4.4 — strong / emphasisStar / strike 互锁矩阵
// =====================================================================

describe('syntaxAutoFormat: v0.4.4 强-弱 mark 互锁', () => {
  // 查 strong mark 的辅助函数
  function findMark(para: any, markName: string, text: string): { text: string, mark: any } | null {
    let found: { text: string, mark: any } | null = null
    para.forEach((child: any) => {
      if (found) return
      const m = child.marks.find((mk: any) => mk.type.name === markName)
      if (m && child.text === text) found = { text: child.text, mark: m }
    })
    return found
  }

  it('"**bold**" 段中键入 → 加 strong mark', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('See ')]),
    ])
    typeAt(view, 5, '**bold**')
    const para = view.state.doc.firstChild!
    const r = findMark(para, 'strong', 'bold')
    expect(r).not.toBeNull()
    expect(r!.mark.attrs.marker).toBe('*')
    cleanup()
  })

  it('"__bold__" 段中键入 → 加 strong mark(marker=`_`)', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('See ')]),
    ])
    typeAt(view, 5, '__bold__')
    const para = view.state.doc.firstChild!
    const r = findMark(para, 'strong', 'bold')
    expect(r).not.toBeNull()
    expect(r!.mark.attrs.marker).toBe('_')
    cleanup()
  })

  it('"*italic*" 段中键入 → 加 emphasis mark(marker=`*`)', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('See ')]),
    ])
    typeAt(view, 5, '*italic*')
    const para = view.state.doc.firstChild!
    const r = findMark(para, 'emphasis', 'italic')
    expect(r).not.toBeNull()
    expect(r!.mark.attrs.marker).toBe('*')
    cleanup()
  })

  it('"**33**" → strong(emphasisStar 不抢,** 前缀被 `(?<!\\*)` 拒)', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('See ')]),
    ])
    typeAt(view, 5, '**33**')
    const para = view.state.doc.firstChild!
    const r = findMark(para, 'strong', '33')
    expect(r).not.toBeNull()
    // 不应该残留裸 `*`
    const paraText = view.state.doc.textBetween(0, view.state.doc.content.size, ' ', ' ')
    expect(paraText).not.toMatch(/\*/)
    cleanup()
  })

  it('"**bold** and *italic*" → 两种 mark 各自正确转', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('See ')]),
    ])
    typeAt(view, 5, '**bold** and *italic*')
    const para = view.state.doc.firstChild!
    expect(findMark(para, 'strong', 'bold')).not.toBeNull()
    expect(findMark(para, 'emphasis', 'italic')).not.toBeNull()
    cleanup()
  })

  it('"*not*italic*" → 只 `*italic*` 命中(首 `*not*` 因尾后是 word 字符被拒)', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('See ')]),
    ])
    typeAt(view, 5, '*not*italic*')
    const para = view.state.doc.firstChild!
    expect(findMark(para, 'emphasis', 'italic')).not.toBeNull()
    // "not" 不应有 emphasis mark
    const notSpan = Array.from({ length: para.childCount }, (_, i) => para.child(i))
      .find((c: any) => c.text === 'not')
    expect(notSpan?.marks.some((m: any) => m.type.name === 'emphasis') ?? false).toBe(false)
    cleanup()
  })

  it('"** not bold **"(内含前后空格)→ 不转(开头 `**` 后是空格被 `(?\\s)` 拒)', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('See ')]),
    ])
    typeAt(view, 5, '** not bold **')
    const para = view.state.doc.firstChild!
    expect(findMark(para, 'strong', 'not bold')).toBeNull()
    cleanup()
  })

  it('"a**b**c" → strong 仍命中(无 word 边界限制,跨段也行)', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('See ')]),
    ])
    typeAt(view, 5, 'a**b**c')
    const para = view.state.doc.firstChild!
    expect(findMark(para, 'strong', 'b')).not.toBeNull()
    cleanup()
  })

  it('"**33** ~~sfd~~" 混合段 → strong + strike 各自命中(用户报的 `~~sfd~~` bug 验证)', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('See ')]),
    ])
    typeAt(view, 5, '**33** ~~sfd~~')
    const para = view.state.doc.firstChild!
    expect(findMark(para, 'strong', '33')).not.toBeNull()
    expect(findMark(para, 'strike_through', 'sfd')).not.toBeNull()
    cleanup()
  })
})
