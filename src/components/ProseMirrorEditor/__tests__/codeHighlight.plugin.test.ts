import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { createPinia, setActivePinia } from 'pinia'

import { EditorState, TextSelection } from 'prosemirror-state'

import { EditorView } from 'prosemirror-view'

import { schema } from '../editor/schema'

import { fromMarkdown } from '../editor/markdownIO'

import { codeHighlightPlugin, setCodeBlockLanguage, codeHighlightKey } from '../nodes/CodeHighlightWidget'

import { getHighlighter, ensureLanguage, __resetHighlighterForTest } from '@/lib/codeHighlight/codeBlockLangs'

import { codeWrapPlugin } from '../nodes/CodeWrapPlugin'

import { codeLineNumberPlugin } from '../nodes/CodeLineNumberWidget'

import { mermaidDecoration, mermaidDecoKey } from '../nodes/MermaidDecoration'

import { frontmatterNodeViewPlugin } from '../nodes/FrontmatterNodeView'

import { viewportPlugin, viewportKey } from '../nodes/viewportPlugin'

import { CANONICAL_PLUGIN_ORDER } from '../plugins/order'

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

// 双插件 view:按 CANONICAL_PLUGIN_ORDER 挂 mermaidDecoration → codeHighlight,
// 方能驱动 mermaid 的展开/收起态(editNodeSet)来验证 code header 联动。
function makeViewWithMermaid(initialMd: string): EditorView {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const state = EditorState.create({
    schema,
    doc: fromMarkdown(initialMd, schema),
    plugins: [viewportPlugin, mermaidDecoration, codeHighlightPlugin],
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

function findFrontmatterPos(view: EditorView): number {
  let pos = -1
  view.state.doc.descendants((node, p) => {
    if (node.type.name === 'frontmatter' && pos === -1) {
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
//  测例
// ============================================================

describe('codeHighlightPlugin', () => {
  it('2. language=javascript → inline decoration 写 shiki 局部 CSS 变量', async () => {
    const view = makeView('```javascript\nconst x = 1\n```')
    await flushHighlighter()
    // 找 pre > code 内的 inline span,有 style 包含 --shiki 局部 CSS 变量。
    //
    // 真实 inline 格式:`--shiki-light:#xxx;--shiki-dark:#yyy`(只有变量定义,
    // 没有 `color:` 前缀)。`color: var(--shiki-light)` 这条规则由 SCSS 那边
    // 对 `pre span` 写,不在 inline style 里 —— 走 defaultColor: false 模式
    // 让 inline style 只写变量、颜色走 CSS cascade,切 <html class="dark">
    // 翻面时不会跟 inline `color:` 打架(见 docs/architecture/editor.md 的 shiki dual-theme 说明)。
    const styledSpans = view.dom.querySelectorAll('pre code span[style*="--shiki"]')
    expect(styledSpans.length).toBeGreaterThan(0)
    // 至少一个 span 的 style 同时定义了 light / dark 两个变体
    const hasDualThemes = Array.from(styledSpans).some((s) => {
      const st = s.getAttribute('style') || ''
      return st.includes('--shiki-light:') && st.includes('--shiki-dark:')
    })
    expect(hasDualThemes).toBe(true)
    view.destroy()
  })

  it('3. language 空 → 没有 inline decoration,只有工具条', async () => {
    const view = makeView('```\nplain text\n```')
    await flushHighlighter()
    const wrap = view.dom.querySelector('.velo-code-header-widget')
    expect(wrap).not.toBeNull()
    const styledSpans = view.dom.querySelectorAll('pre code span[style*="--shiki"]')
    expect(styledSpans.length).toBe(0)
    // 语言输入框值为空(plain text)
    const langInput = view.dom.querySelector('.velo-code-lang-input') as HTMLInputElement | null
    expect(langInput?.value).toBe('')
    view.destroy()
  })

  it('4. language 未注册 → 工具条出现,无 inline decoration', async () => {
    const view = makeView('```xyz-not-registered\nfoo\n```')
    await flushHighlighter()
    const wrap = view.dom.querySelector('.velo-code-header-widget')
    expect(wrap).not.toBeNull()
    const styledSpans = view.dom.querySelectorAll('pre code span[style*="--shiki"]')
    expect(styledSpans.length).toBe(0)
    // 语言输入框值 = 原 lang 字符串
    const langInput = view.dom.querySelector('.velo-code-lang-input') as HTMLInputElement | null
    expect(langInput?.value).toBe('xyz-not-registered')
    view.destroy()
  })

  it('5. setCodeBlockLanguage → doc attr 变 + inline decoration 跟着变', async () => {
    const view = makeView('```js\nconst x = 1\n```')
    await flushHighlighter()
    const pos = findCodeBlockPos(view)
    expect(pos).toBeGreaterThanOrEqual(0)
    setCodeBlockLanguage(view.state, pos, 'python', (tr) => view.dispatch(tr))
    // doc 立即反映 attr
    expect(view.state.doc.nodeAt(pos)?.attrs.language).toBe('python')
    // 强制 redraw + 重新拿 highlighter 测试 getTokensSync 路径:
    // 直接构造一个 plugin state mutation 触发 rebuild
    const hl = await getHighlighter()
    view.dispatch(view.state.tr.setMeta(codeHighlightKey, { highlighter: hl }))
    // js / python 都会产生 shiki token span:验证 widget key 没换但 token
    // decoration 确实存在(说明 setLanguage 之后 decoration 重建链路正常)
    const styledSpans = view.dom.querySelectorAll('pre code span[style*="--shiki"]')
    expect(styledSpans.length).toBeGreaterThan(0)
    view.destroy()
  })

  it('6. docChanged(在 code_block 内打字)→ token 重算(不崩)', async () => {
    const view = makeView('```js\nconst x = 1\n```')
    await flushHighlighter()
    const pos = findCodeBlockPos(view)
    const blockEnd = pos + view.state.doc.nodeAt(pos)!.nodeSize - 1
    // 在 block 末尾之前插入一个字符,触发 docChanged
    view.dispatch(view.state.tr.insertText('\n', blockEnd - 1))
    // 不应抛错,工具条 widget 还在
    const wrap = view.dom.querySelector('.velo-code-header-widget')
    expect(wrap).not.toBeNull()
    view.destroy()
  })

  it('7. 主题切换不引起 shiki 重渲(token span DOM 不变)', async () => {
    const view = makeView('```javascript\nconst x = 1\n```')
    await flushHighlighter()
    const before = Array.from(view.dom.querySelectorAll('pre code span[style*="--shiki"]'))
      .map((s) => s.getAttribute('style'))
    expect(before.length).toBeGreaterThan(0)
    // 切 dark
    document.documentElement.classList.add('dark')
    // 触发一次重 dispatch(让 view 更新);实际测试:ProseMirror 不订阅
    // theme 变化,需要外部刺激。最简方式:dispatch 一个空 tr。
    view.dispatch(view.state.tr)
    const after = Array.from(view.dom.querySelectorAll('pre code span[style*="--shiki"]'))
      .map((s) => s.getAttribute('style'))
    // 颜色 style 引用 var(--shiki-xxx),DOM 上的 style 字符串没变
    expect(after).toEqual(before)
    view.destroy()
  })

  it('10. mermaid 展开态与折叠态共用 .mermaid-node 悬浮胶囊,不额外生成 code header', async () => {
    const md = '```mermaid\ngraph TD\n  A --> B\n```'
    const view = makeViewWithMermaid(md)
    await flushHighlighter()
    const pos = findCodeBlockPos(view)
    expect(pos).toBeGreaterThanOrEqual(0)

    // 1. 收起态(默认,显示 SVG,源码隐藏)→ 无 code header,仅 mermaid 胶囊
    expect(view.dom.querySelectorAll('.velo-code-header-widget').length).toBe(0)
    expect(view.dom.querySelectorAll('.mermaid-node > .mermaid-toolbar').length).toBe(1)

    // 2. 展开:dispatch setMeta toggleEditAt → 仍共用同一枚 mermaid 胶囊,不重复生成 code header
    const absolutePos = pos + 1
    view.dispatch(view.state.tr.setMeta(mermaidDecoKey, { toggleEditAt: absolutePos }))
    expect(view.dom.querySelectorAll('.velo-code-header-widget').length).toBe(0)
    expect(view.dom.querySelectorAll('.mermaid-node > .mermaid-toolbar').length).toBe(1)
    expect(view.dom.querySelector('.mermaid-btn-toggle')?.classList.contains('is-active')).toBe(true)

    // 3. 收起:再次 toggle → 仍无 code header,胶囊回到非激活态
    view.dispatch(view.state.tr.setMeta(mermaidDecoKey, { toggleEditAt: absolutePos }))
    expect(view.dom.querySelectorAll('.velo-code-header-widget').length).toBe(0)
    expect(view.dom.querySelector('.mermaid-btn-toggle')?.classList.contains('is-active')).toBe(false)

    view.destroy()
  })

  it('10a. 展开 mermaid 源码后滚动(viewportKey)或任意编辑(docChanged),mermaid 胶囊与高亮保持正常', async () => {
    expect(CANONICAL_PLUGIN_ORDER.indexOf('mermaidDecoration')).toBeLessThan(
      CANONICAL_PLUGIN_ORDER.indexOf('codeHighlight'),
    )
    expect(CANONICAL_PLUGIN_ORDER.indexOf('mermaidDecoration')).toBeLessThan(
      CANONICAL_PLUGIN_ORDER.indexOf('codeLineNumber'),
    )

    const md = '上方段落\n\n```mermaid\ngraph TD\n  A --> B\n```\n\n下方段落'
    const view = makeViewWithMermaid(md)
    await flushHighlighter()

    const pos = findCodeBlockPos(view)
    expect(pos).toBeGreaterThanOrEqual(0)
    const absolutePos = pos + 1

    // 1. 展开 mermaid 源码 → 无额外 code header,仅共用 mermaid 胶囊
    view.dispatch(view.state.tr.setMeta(mermaidDecoKey, { toggleEditAt: absolutePos }))
    expect(view.dom.querySelectorAll('.velo-code-header-widget').length).toBe(0)
    expect(view.dom.querySelectorAll('.mermaid-node > .mermaid-toolbar').length).toBe(1)

    // 2. 模拟滚动(dispatch viewportKey meta)→ 胶囊与源码均保持
    view.dispatch(view.state.tr.setMeta(viewportKey, { from: 0, to: view.state.doc.content.size }))
    expect(view.dom.querySelectorAll('.mermaid-node > .mermaid-toolbar').length).toBe(1)

    // 3. 在 mermaid 外部编辑(上方段落插字,会平移 mermaid 坐标)→ 胶囊保持
    view.dispatch(view.state.tr.insertText('新增前缀', 1))
    expect(view.dom.querySelectorAll('.mermaid-node > .mermaid-toolbar').length).toBe(1)

    // 4. 在 mermaid 源码内部编辑 → 胶囊与 token 高亮保持
    const shiftedPos = findCodeBlockPos(view)
    view.dispatch(view.state.tr.insertText('\n  B --> C', shiftedPos + 1))
    expect(view.dom.querySelectorAll('.velo-code-header-widget').length).toBe(0)
    expect(view.dom.querySelectorAll('.mermaid-node > .mermaid-toolbar').length).toBe(1)
    expect(view.dom.querySelectorAll('pre code span[style*="--shiki"]').length).toBeGreaterThan(0)

    view.destroy()
  })

  it('10b. mermaid 走自写 tokenizer(旁路 shiki),颜色从当前代码块主题动态提取 hex', async () => {
    // v0.4.7+:诊断发现 shiki mermaid grammar 是"摆设"(codeToTokens 全输出
    // defaultText 默认色,无 scope),改走自写轻量 tokenizer 完全旁路 shiki
    // codeToTokens。颜色不从 shiki mermaid grammar 来,而是从当前代码块主题
    // (light/dark theme)的 settings 按 scope 提取代表性 hex,写进 inline
    // `--shiki-light:${hex};--shiki-dark:${hex}` 局部 CSS 变量 —— 跟 shiki
    // token **完全同形**,SCSS `color: var(--shiki-light)` 接管选色。
    // 这样代码块主题切换(App.vue watch → rebuild)和 dark/light 切换(纯 CSS)
    // 两条路径都自动生效。
    const md = '```mermaid\ngraph TD\n  A --> B\n```'
    const view = makeView(md)
    await flushHighlighter()
    // mermaid token span:style 含 --shiki-light / --shiki-dark(跟普通 code_block 同形)
    const styledSpans = view.dom.querySelectorAll('pre code span[style*="--shiki"]')
    expect(styledSpans.length).toBeGreaterThan(0)
    // 至少一个 span 同时定义 light / dark(双主题)
    const hasDualThemes = Array.from(styledSpans).some((s) => {
      const st = s.getAttribute('style') || ''
      return st.includes('--shiki-light:') && st.includes('--shiki-dark:')
    })
    expect(hasDualThemes).toBe(true)
    // mermaid 颜色来自主题 hex(不是固定的 #383A42 默认色 —— 那是 shiki mermaid
    // grammar "摆设"的输出,旁路后不应再出现整块默认色)。验证至少有一个 span
    // 的 --shiki-light 不是 default fg #383A42(graph 关键字应为强调色)。
    const hasNonDefault = Array.from(styledSpans).some((s) => {
      const st = s.getAttribute('style') || ''
      return !st.includes('--shiki-light:#383A42')
    })
    expect(hasNonDefault).toBe(true)
    view.destroy()
  })

  it('11. 悬浮胶囊结构:左侧 gutter fold + 折叠摘要 + 右上胶囊(lang / copy / ⋯ 菜单)', async () => {
    const view = makeView('```js\nx\n```')
    await flushHighlighter()
    const header = view.dom.querySelector('.velo-code-header-widget') as HTMLElement | null
    const foldBtn = view.dom.querySelector('.velo-code-fold-btn') as HTMLElement | null
    const capsule = view.dom.querySelector('.velo-code-capsule') as HTMLElement | null
    const langInputWrap = view.dom.querySelector('.velo-code-lang-input-wrap') as HTMLElement | null
    const copyBtn = view.dom.querySelector('[data-testid="code-copy-btn"]') as HTMLElement | null
    const moreBtn = view.dom.querySelector('[data-testid="code-more-btn"]') as HTMLElement | null
    expect(header).not.toBeNull()
    expect(foldBtn).not.toBeNull()
    expect(capsule).not.toBeNull()
    expect(langInputWrap).not.toBeNull()
    expect(copyBtn).not.toBeNull()
    expect(moreBtn).not.toBeNull()
    // header 直接子节点:fold + fold-summary + capsule
    expect(header!.children.length).toBe(3)
    expect(header!.querySelector('.velo-code-fold-preview')?.textContent).toBe('x')
    expect(header!.querySelector('.velo-code-fold-info')?.textContent).toContain('js · ')
    // 按钮有 type='button'(防止 ProseMirror 把它当 form submit 截走)
    expect((foldBtn as HTMLButtonElement).type).toBe('button')
    expect((copyBtn as HTMLButtonElement).type).toBe('button')
    expect((moreBtn as HTMLButtonElement).type).toBe('button')
    // 换行与行号收纳在 ⋯ 菜单内,未展开前不常驻在胶囊中
    expect(view.dom.querySelector('.velo-code-wrap-btn')).toBeNull()
    expect(view.dom.querySelector('.velo-code-line-btn')).toBeNull()
    // lang input wrap 内含 icon span + sizer + input
    const langInput = langInputWrap!.querySelector('.velo-code-lang-input') as HTMLInputElement | null
    expect(langInput).not.toBeNull()
    expect(langInput!.value).toBe('js')
    // data-fold-state 默认 expanded
    expect(header!.getAttribute('data-fold-state')).toBe('expanded')
    view.destroy()
  })

  it('11b. ⋯ 更多菜单:点击展开/切换自动换行与行号,Escape/外部点击关闭', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const state = EditorState.create({
      schema,
      doc: fromMarkdown('```js\nconst a = 1\nconst b = 2\n```', schema),
      plugins: [codeHighlightPlugin, codeWrapPlugin, codeLineNumberPlugin],
    })
    const view = new EditorView(container, { state })
    await flushHighlighter()

    const getHeader = () => view.dom.querySelector('.velo-code-header-widget') as HTMLElement
    const getMoreBtn = () => view.dom.querySelector('[data-testid="code-more-btn"]') as HTMLButtonElement

    // 打开 ⋯ 菜单
    getMoreBtn().click()
    const menu1 = document.querySelector('.velo-code-more-menu') as HTMLElement | null
    expect(menu1).not.toBeNull()
    expect(getHeader().getAttribute('data-menu-open')).toBe('true')
    const wrapItem = menu1!.querySelector('[data-testid="code-wrap-btn"]') as HTMLButtonElement
    const lineItem = menu1!.querySelector('[data-testid="code-line-btn"]') as HTMLButtonElement
    expect(wrapItem.getAttribute('aria-checked')).toBe('true')
    expect(lineItem.getAttribute('aria-checked')).toBe('false')

    // 点击「显示行号」→ 菜单关闭,行号开启
    lineItem.click()
    expect(document.querySelector('.velo-code-more-menu')).toBeNull()
    expect(view.dom.querySelectorAll('.velo-code-lineno').length).toBe(2)

    // 再次打开菜单 → 行号已勾选,点击关闭自动换行
    getMoreBtn().click()
    const menu2 = document.querySelector('.velo-code-more-menu') as HTMLElement
    expect(menu2.querySelector('[data-testid="code-line-btn"]')?.getAttribute('aria-checked')).toBe('true')
    ;(menu2.querySelector('[data-testid="code-wrap-btn"]') as HTMLButtonElement).click()
    expect(document.querySelector('.velo-code-more-menu')).toBeNull()
    expect(view.dom.querySelector('pre')?.getAttribute('data-velo-wrap')).toBeNull()
    expect(getMoreBtn().getAttribute('data-has-custom-view')).toBeNull()

    // 再次打开 → Escape 关闭
    getMoreBtn().click()
    expect(document.querySelector('.velo-code-more-menu')).not.toBeNull()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(document.querySelector('.velo-code-more-menu')).toBeNull()
    expect(getHeader().getAttribute('data-menu-open')).toBeNull()

    view.destroy()
  })

  it('11c. 光标进出代码块动态切换 pre.velo-code-active', async () => {
    const view = makeView('上方段落\n\n```js\nconst x = 1\n```\n\n下方段落')
    await flushHighlighter()

    const pre = () => view.dom.querySelector('pre') as HTMLElement
    // 初始光标在上方段落 → 无 velo-code-active
    expect(pre().classList.contains('velo-code-active')).toBe(false)

    // 光标落入代码块内部 → 挂上 velo-code-active
    const codePos = findCodeBlockPos(view)
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, codePos + 1)))
    expect(pre().classList.contains('velo-code-active')).toBe(true)

    // 光标移回上方段落 → 移除 velo-code-active
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)))
    expect(pre().classList.contains('velo-code-active')).toBe(false)

    view.destroy()
  })

  it('12. 切 lang → 输入框值跟着更新(修 widget key bug)', async () => {
    // v0.4.3 fast-follow:widget key 必须含 lang,否则 ProseMirror 复用旧
    // DOM 输入框值不更新。验证切 lang 后 input value = 新 lang。
    const view = makeView('```python\nx = 1\n```')
    await flushHighlighter()
    let input = view.dom.querySelector('.velo-code-lang-input') as HTMLInputElement | null
    expect(input?.value).toBe('python')
    const pos = findCodeBlockPos(view)
    setCodeBlockLanguage(view.state, pos, 'rust', (tr) => view.dispatch(tr))
    input = view.dom.querySelector('.velo-code-lang-input') as HTMLInputElement | null
    expect(input?.value).toBe('rust')
    view.destroy()
  })

  // fast-follow:预扫 + 懒加载 lang。启动期 createHighlighter 只装
  // doc 用到的 lang,其余在用户首次遇到时 ensureLanguage 异步追加。
  it('13. pre-scan 门控:getHighlighter 显式 langs 只装传入的 grammar', async () => {
    // 显式只装 javascript(python 不在初始 langs 列表)
    const hl = await getHighlighter(['javascript'])
    // shiki 装 javascript 时会顺带 register 同 grammar 的 alias('js'/'cjs'/'mjs'),
    // getLoadedLanguages 返回带 alias 的完整集,但**不会**扩展到未传入的 lang
    // (如 python)。这是 pre-scan 门控的核心:只装 doc 用到的,其余靠 lazy。
    expect(hl.getLoadedLanguages()).toContain('javascript')
    expect(hl.getLoadedLanguages()).not.toContain('python')
  })

  it('14. runtime 懒加载:ensureLanguage 装新 lang 后 token 出现', async () => {
    const hl = await getHighlighter(['javascript'])
    expect(hl.getLoadedLanguages()).toContain('javascript')
    expect(hl.getLoadedLanguages()).not.toContain('python')

    const view = makeView('```python\nx = 1\n```')
    await flushHighlighter()
    // 显式 await ensureLanguage(plugin 的 fire-and-forget 已触发过,
    // 二次 await 是幂等 noop,只确保当前 microtask resolve)
    await ensureLanguage('python')
    expect(hl.getLoadedLanguages()).toContain('python')
    // plugin view factory 已注册 rebuild callback,ensureLanguage resolve
    // 后会自动 dispatch setMeta → 但 rAF 节流到下一帧。setTimeout 兜底等
    // 帧让 rebuild 走完。
    await new Promise(r => setTimeout(r, 50))
    const styledSpans = view.dom.querySelectorAll('pre code span[style*="--shiki"]')
    expect(styledSpans.length).toBeGreaterThan(0)
    view.destroy()
  })

  it('15. 未注册 lang → bundledLanguages gate 拦住,不触发 loadLanguage', async () => {
    const hl = await getHighlighter(['javascript'])
    const loadSpy = vi.spyOn(hl, 'loadLanguage')

    // bundleLanguages gate 在 getTokensSync 里 — 未注册 lang 直接 return
    // null,连 ensureLanguage 都不会调,避免无效 load 触发 ShikiError warn。
    const view = makeView('```xyz-not-registered\nfoo\n```')
    await flushHighlighter()

    expect(hl.getLoadedLanguages()).not.toContain('xyz-not-registered')
    expect(loadSpy).not.toHaveBeenCalled()
    const styledSpans = view.dom.querySelectorAll('pre code span[style*="--shiki"]')
    expect(styledSpans.length).toBe(0)
    loadSpy.mockRestore()
    view.destroy()
  })

  it('16. extractLangsFromDoc 走 mdast 正确扫出 fenced code lang', async () => {
    // 直接调 markdownIO 的 helper,跟 App.vue 走同一路径
    const { extractLangsFromDoc } = await import('../editor/markdownIO')
    const md = [
      '# title',
      '',
      '```javascript',
      'const a = 1',
      '```',
      '',
      '```python',
      'x = 1',
      '```',
      '',
      '```JAVASCRIPT',  // 大小写重复,小写化后去重
      'const b = 2',
      '```',
      '',
      '```',
      'plain',
      '```',  // 无 lang,不计入
    ].join('\n')
    const langs = extractLangsFromDoc(md)
    expect(new Set(langs)).toEqual(new Set(['javascript', 'python']))
  })

  it('17. react 别名映射到 jsx:extractLangsFromDoc 扫出 jsx,代码块出 shiki token', async () => {
    // react 不是 shiki 合法语言 id(shiki 只有 jsx/tsx),resolveShikiLang
    // 映射 react→jsx。验证:预扫扫出 'jsx' 而非 'react';react 代码块能出
    // shiki token span(不再因非法 id 走 fallback 无高亮)。
    const { extractLangsFromDoc } = await import('../editor/markdownIO')
    const { resolveShikiLang } = await import('@/lib/codeHighlight/codeBlockLangs')

    // resolveShikiLang 直接验证
    expect(resolveShikiLang('react')).toBe('jsx')
    expect(resolveShikiLang('React')).toBe('jsx')
    expect(resolveShikiLang('jsx')).toBe('jsx') // 幂等

    // extractLangsFromDoc 走同一映射
    const md = [
      '```react',
      'const App = () => <div>hello</div>',
      '```',
    ].join('\n')
    const langs = extractLangsFromDoc(md)
    expect(langs).toContain('jsx')
    expect(langs).not.toContain('react')

    // react 代码块出 shiki token(不再走 fallback)
    const view = makeView('```react\nconst App = () => <div>hi</div>\n```')
    await flushHighlighter()
    const styledSpans = view.dom.querySelectorAll('pre code span[style*="--shiki"]')
    expect(styledSpans.length).toBeGreaterThan(0)
    view.destroy()
  })

  // Front Matter YAML 语法高亮(#frontmatter-enhance):frontmatter 节点始终走
  // yaml grammar,复用 dual-theme --shiki-light/dark inline decoration。
  it('18. frontmatter 节点走 yaml 高亮:复用 dual-theme inline decoration', async () => {
    const md = '---\ntitle: Hello\ndate: 2026-07-10\ntags:\n  - markdown\n  - velo\n---\n\n# Heading'
    // 同时装 frontmatterNodeView,让 frontmatter 渲染为 <pre><code>(跟生产一致);
    // 纯 schema toDOM 是裸 div,没有 pre/code 容器。contentDOM 仍由 PM 接管,
    // codeHighlightPlugin 的 inline decoration 照常在 contentDOM 内插 span。
    const container = document.createElement('div')
    document.body.appendChild(container)
    const state = EditorState.create({
      schema,
      doc: fromMarkdown(md, schema),
      plugins: [codeHighlightPlugin, frontmatterNodeViewPlugin],
    })
    const view = new EditorView(container, { state })
    await flushHighlighter()
    const fmPos = findFrontmatterPos(view)
    expect(fmPos).toBeGreaterThanOrEqual(0)
    // frontmatter <pre> 内存在 shiki token span,同时定义 light / dark 变体
    // (装饰落在 .velo-editor 内,SCSS `.velo-editor pre span` 自动覆盖)。
    const fmPre = view.dom.querySelector('.velo-frontmatter pre') as HTMLElement | null
    expect(fmPre).not.toBeNull()
    const styledSpans = fmPre!.querySelectorAll('code span[style*="--shiki"]')
    expect(styledSpans.length).toBeGreaterThan(0)
    const hasDualThemes = Array.from(styledSpans).some((s) => {
      const st = s.getAttribute('style') || ''
      return st.includes('--shiki-light:') && st.includes('--shiki-dark:')
    })
    expect(hasDualThemes).toBe(true)
    view.destroy()
  })

  it('18b. extractLangsFromDoc:frontmatter 文档预装 yaml grammar(免闪烁)', async () => {
    const { extractLangsFromDoc } = await import('../editor/markdownIO')
    const md = [
      '---',
      'title: Hello',
      '---',
      '',
      '```javascript',
      'const a = 1',
      '```',
    ].join('\n')
    const langs = extractLangsFromDoc(md)
    // frontmatter 贡献 'yaml',fenced code 贡献 'javascript'
    expect(langs).toContain('yaml')
    expect(langs).toContain('javascript')
  })

  // extractLangsFromDoc 也应把 toml frontmatter 的 grammar 种进 seed 列表,
  // 避免首屏 toml 代码块闪烁。
  it('18c. extractLangsFromDoc:toml frontmatter 文档预装 toml grammar(免闪烁)', async () => {
    const { extractLangsFromDoc } = await import('../editor/markdownIO')
    const md = [
      '+++',
      'title = "Hello"',
      '+++',
    ].join('\n')
    const langs = extractLangsFromDoc(md)
    expect(langs).toContain('toml')
  })

  // toml frontmatter 应走 toml grammar 高亮(与 yaml 对称),复用 dual-theme 机制。
  it('18d. toml frontmatter 节点走 toml 高亮:复用 dual-theme inline decoration', async () => {
    const md = '+++\ntitle = "Hello"\ndate = 2026-07-10\n+++\n\n# Heading'
    const container = document.createElement('div')
    document.body.appendChild(container)
    const state = EditorState.create({
      schema,
      doc: fromMarkdown(md, schema),
      plugins: [codeHighlightPlugin, frontmatterNodeViewPlugin],
    })
    const view = new EditorView(container, { state })
    await flushHighlighter()
    // frontmatter 节点带 lang=toml 属性。
    let fmAttrs: Record<string, unknown> | null = null
    view.state.doc.descendants((node, pos) => {
      if (node.type.name === 'frontmatter') { fmAttrs = { ...node.attrs, pos }; return false }
      return true
    })
    expect(fmAttrs).not.toBeNull()
    expect(fmAttrs!.lang).toBe('toml')
    // toml <pre> 内存在 shiki token span,同时定义 light / dark 变体。
    const fmPre = view.dom.querySelector('.velo-frontmatter pre') as HTMLElement | null
    expect(fmPre).not.toBeNull()
    const styledSpans = fmPre!.querySelectorAll('code span[style*="--shiki"]')
    expect(styledSpans.length).toBeGreaterThan(0)
    const hasDualThemes = Array.from(styledSpans).some((s) => {
      const st = s.getAttribute('style') || ''
      return st.includes('--shiki-light:') && st.includes('--shiki-dark:')
    })
    expect(hasDualThemes).toBe(true)
    view.destroy()
  })
})
