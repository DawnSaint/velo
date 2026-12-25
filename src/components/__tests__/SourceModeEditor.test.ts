// SourceModeEditor 的代码块主题切换回归测试(CM6 迁移版)。
//
// 关注点不变:**代码块主题切换必须驱动 CM6 用新主题色重渲 shiki decoration,
// 中间不出现"全黑"一闪**。旧版(pre+textarea backdrop)的修复链路是本地镜像
// ref + ensureTheme 串行 + computed 重渲;CM6 版机制等价,dispatch target 从
// Vue ref 改 CM6 state effect(setShikiTheme):
//   - SourceModeEditor watch(editorStore.codeXxxTheme) → ensureTheme(light)
//     → ensureTheme(dark) 串行 → resolve 后 dispatch setShikiTheme effect
//     → shikiCmPlugin 的 ViewPlugin.update 拿到新主题名 rebuild decorations。
//   - build 只读 StateField 主题名镜像,**不**直接读 editorStore —— store
//     mutate 不触发 rebuild,只有 effect dispatch 后(= ensureTheme 已完成 =
//     shiki 已拿到真 hex)才 rebuild,不会出现中间全黑帧。
//
// 本测试用简化的 "fake shiki" 模拟生产(沿用旧版 mock 范式):
//   - getTokensSync(hl, code, lang, light, dark):light/dark 主题**未在 hl 登记**
//     → token color 'not-loaded'(对应生产的全黑);已登记 → 'loaded-{theme}'。
//   - ensureTheme(theme):手动可控 resolve;resolve 时把 theme id 写进 hl
//     的 loadedThemes,模拟"装上主题 hex 后下次 codeToTokens 出真色"。
//
// 断言对象从旧版 backdrop `<pre>` innerHTML 改为 CM6 渲染出的 token span
// inline style(含 `--shiki-light:..`)。核心断言(对应修复链路):
//   1) 初始挂载:默认主题已 loaded → decoration 用 loaded hex
//   2) 切主题但 ensureTheme 未 resolve → decoration **不变**,仍是旧色
//      'loaded-one-light'(对应修复前是 'not-loaded' = 全黑)
//   3) ensureTheme resolve 后 → decoration 切到 'loaded-{newTheme}'
//   4) ensureTheme 串行 await:light resolve 后才进 dark
//   5) 重复切换都正确

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { Text } from '@codemirror/state'
import { useEditorStore } from '@/stores/editor'

// ============================================================
//  Mock @/components/ProseMirrorEditor/nodes/CodeBlockLangs
// ============================================================

const pendingEnsure: Array<{ themeId: string, resolve: () => void }> = []

/** 记录每次 tokenize 的输入串,供输入延迟回归断言(输入路径不跑 shiki / 视口化)。 */
const tokenizeCalls: string[] = []
/** 记录每次 getTokensSync 收到的 grammarContextCode。 */
const tokenizeContexts: Array<string | undefined> = []

/** 假 hl:loadedThemes 记录 ensureTheme resolve 进来的主题 id 集合。 */
const fakeHl = {
  loadedThemes: new Set<string>(),
  loadedLanguages: new Set<string>(['markdown']),
  themeFg: new Map<string, string>(),
  getTheme(name: string) {
    const fg = this.themeFg.get(name)
    return fg ? { fg } : undefined
  },
}

/** 可选的每行 fontStyle 覆盖(供 fontStyle 映射测试用)。 */
let fakeTokenFontStyle = 0

/** mock shiki 的 tokenize 输出。theme 未登记 → '#not-loaded';已登记 → '#loaded-{theme}'。
 *  offset 按行累加(对齐真实 shiki 的全局偏移语义),避免多行 decoration 全落在同一点。 */
function fakeTokenize(code: string, lightTheme: string, _darkTheme: string) {
  tokenizeCalls.push(code)
  const lightLoaded = fakeHl.loadedThemes.has(lightTheme)
  let offset = 0
  const lines = code.split('\n').map((line) => {
    const token = [{
      content: line,
      offset,
      variants: {
        light: {
          color: lightLoaded ? `#loaded-${lightTheme}` : '#not-loaded-light',
          ...(fakeTokenFontStyle ? { fontStyle: fakeTokenFontStyle } : {}),
        },
        dark: {
          color: '#not-loaded-dark-stub',
          ...(fakeTokenFontStyle ? { fontStyle: fakeTokenFontStyle } : {}),
        },
      },
    }]
    offset += line.length + 1
    return token
  })
  return { tokens: lines }
}

vi.mock('@/lib/codeHighlight/codeBlockLangs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/codeHighlight/codeBlockLangs')>()
  return {
    ...actual,
    getHighlighterSync: () => fakeHl,
    getTokensSync: (
      _hl: unknown,
      code: string,
      lang: string,
      lightTheme: string,
      darkTheme: string,
      grammarContextCode?: string,
    ) => {
      // 尊重 loadedLanguages:lang 未装 → 返回 null(模拟生产 lang-miss 路径,
      // 对应 BASELINE_LANGS 不含 markdown 时源码模式首帧空 decoration)
      if (!fakeHl.loadedLanguages.has(lang.toLowerCase())) return null
      tokenizeContexts.push(grammarContextCode)
      return fakeTokenize(code, lightTheme, darkTheme)
    },
    // 手动可控的 ensureTheme:resolve 时把 theme id 写进 fakeHl.loadedThemes,
    // 模拟"hl 装上主题 hex 后下次 codeToTokens 出真色"。resolve 由测试代码控制。
    ensureTheme: (themeId: string) => new Promise<void>((resolve) => {
      pendingEnsure.push({
        themeId,
        resolve: () => {
          fakeHl.loadedThemes.add(themeId)
          resolve()
        },
      })
    }),
    // resolve 时把 markdown 装进 loadedLanguages,模拟生产 loadLanguage 完成。
    // 必须 await 让出微任务 —— 生产 loadLanguage 是真异步 I/O;若 add 同步执行,
    // "onMounted 未 await 就 dispatch"的 bug 会被掩盖(void 调用同步加好 grammar)。
    ensureMarkdownGrammar: async () => {
      await Promise.resolve()
      fakeHl.loadedLanguages.add('markdown')
    },
    // 测试无关的导出,挂上占位避免 TS / 调用方报错
    setDecorationRebuildCallback: () => {},
    ensureLanguage: async () => {},
  }
})

// ============================================================
//  受测组件 = SourceModeEditor (CM6 版)
// ============================================================

import SourceModeEditor from '../SourceModeEditor.vue'
import { buildShikiDecorationsForRange } from '@/components/editor/shikiCmPlugin'
import { getMarkdownFoldMap, foldRangeEffect, unfoldRangeEffect, getFoldedRangeAtLine } from '@/components/editor/cmMarkdownFold'
import { toggleInlineWrap, insertMarkdownLink, continueMarkdownList } from '@/components/editor/cmMarkdownCommands'

// ============================================================
//  工具
// ============================================================

/** 取 CM6 渲染出的 token span inline style 文本(整个 host innerHTML)。
 *  shikiCmPlugin 把每个 token 包成 `<span style="--shiki-light:..;--shiki-dark:..">`,
 *  断言在 host innerHTML 里查子串即可(等价于旧版查 backdrop pre innerHTML)。 */
function cmHtml(wrapper: VueWrapper): string {
  return wrapper.find('.velo-cm-host').html()
}

/** 跑完多轮 microtask + 一轮 macrotask,让 Vue reactivity / CM6 update / await 链落地。 */
async function flushAll(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await nextTick()
    await Promise.resolve()
  }
  await new Promise<void>((r) => setTimeout(r, 0))
  await nextTick()
}

/** 解析 pendingEnsure 队列:每轮先 resolve 当前所有 pending,然后让 watcher await
 *  链跑一段(可能推进到下一个 ensureTheme),再 resolve 新一轮。重复到 pendingEnsure
 *  连续空 2 轮。 */
async function resolveAllPending(): Promise<void> {
  let stableRounds = 0
  while (stableRounds < 2) {
    while (pendingEnsure.length) {
      const next = pendingEnsure.shift()!
      next.resolve()
    }
    await flushAll()
    if (pendingEnsure.length === 0) stableRounds++
    else stableRounds = 0
  }
  await flushAll()
}

describe('SourceModeEditor 代码块主题切换 (CM6)', () => {
  let wrapper: VueWrapper | null = null

  beforeEach(() => {
    setActivePinia(createPinia())
    pendingEnsure.length = 0
    tokenizeCalls.length = 0
    tokenizeContexts.length = 0
    fakeHl.loadedThemes.clear()
    // 默认主题('one-light' / 'one-dark-pro')在 production 是 bootstrap 期
    // App.vue codeBlockReady 已 ensure 过。测试里也预装,模拟"初始挂载时主题已可用"。
    fakeHl.loadedThemes.add('one-light')
    fakeHl.loadedThemes.add('one-dark-pro')
    // markdown grammar 默认预装(模拟第二次进源码模式 / 已加载缓存场景);
    // "首次未预装"回归测试自己 delete
    fakeHl.loadedLanguages = new Set(['markdown'])
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
    pendingEnsure.length = 0
    tokenizeCalls.length = 0
    tokenizeContexts.length = 0
    fakeHl.loadedThemes.clear()
    fakeHl.loadedLanguages.clear()
    fakeHl.themeFg.clear()
    fakeTokenFontStyle = 0
  })

  it('初始挂载:默认主题已 loaded,CM6 decoration 用 loaded hex 渲染', async () => {
    wrapper = mount(SourceModeEditor, {
      props: { modelValue: '# hello' },
    })
    await flushAll()

    const html = cmHtml(wrapper)
    expect(html).toContain('#loaded-one-light')
    expect(html).not.toContain('#not-loaded-light')
  })

  it('切主题:ensureTheme 未 resolve 时 decoration 不重渲(不出现全黑一闪)', async () => {
    wrapper = mount(SourceModeEditor, {
      props: { modelValue: '# hello' },
    })
    await flushAll()

    expect(cmHtml(wrapper)).toContain('#loaded-one-light')

    const store = useEditorStore()
    store.codeLightTheme = 'dracula'
    await flushAll()

    // 'dracula' 进了 pendingEnsure,但 hl.loadedThemes 还没加它
    expect(pendingEnsure.map((p) => p.themeId)).toContain('dracula')
    expect(fakeHl.loadedThemes.has('dracula')).toBe(false)

    // **关键断言**:ensureTheme 未 resolve → setShikiTheme effect 未 dispatch →
    // ViewPlugin 不 rebuild → decoration 仍是旧色 'one-light'。修复前这里会
    // 出现 '#not-loaded' (= 生产的全黑 fallback) 一闪;修复后由于 effect 还没
    // dispatch,decoration 静默保持旧色直到 ensureTheme resolve 后才切新色。
    const htmlDuringAwait = cmHtml(wrapper)
    expect(htmlDuringAwait).toContain('#loaded-one-light')
    expect(htmlDuringAwait).not.toContain('#loaded-dracula')
    expect(htmlDuringAwait).not.toContain('#not-loaded-light')

    // resolve 后:hl 装上 dracula,effect dispatch,ViewPlugin rebuild,
    // decoration 切到新色
    await resolveAllPending()
    expect(fakeHl.loadedThemes.has('dracula')).toBe(true)
    const htmlAfter = cmHtml(wrapper)
    expect(htmlAfter).toContain('#loaded-dracula')
    expect(htmlAfter).not.toContain('#loaded-one-light')
  })

  it('同时切 light + dark:ensureTheme 串行 await(light 先,light resolve 后才进 dark)', async () => {
    wrapper = mount(SourceModeEditor, {
      props: { modelValue: '# hello' },
    })
    await flushAll()

    const store = useEditorStore()
    store.codeLightTheme = 'dracula'
    store.codeDarkTheme = 'solarized-dark'
    await flushAll()

    // 第一轮:只 light 进了 pending(watcher 是 await 串行,second ensureTheme
    // 必须等 first resolve 才调起)
    expect(pendingEnsure.map((p) => p.themeId)).toEqual(['dracula'])

    // resolve light → 第二个 ensureTheme(dark)才进 pending,但 effect 还没
    // dispatch(两个 ensureTheme 都 resolve 后才 dispatch),decoration 不变
    const first = pendingEnsure.shift()!
    first.resolve()
    await flushAll()

    expect(pendingEnsure.map((p) => p.themeId)).toEqual(['solarized-dark'])
    expect(cmHtml(wrapper)).toContain('#loaded-one-light')

    // resolve dark → 两个都 resolve → effect dispatch → ViewPlugin rebuild
    const second = pendingEnsure.shift()!
    second.resolve()
    await flushAll()

    const html = cmHtml(wrapper)
    expect(html).toContain('#loaded-dracula')
    expect(html).not.toContain('#loaded-one-light')
  })

  it('markdown grammar 首次未预装:ensureMarkdownGrammar resolve 后 dispatch rebuild 出 token', async () => {
    // 模拟生产第一次进源码模式:BASELINE_LANGS 不含 markdown,grammar 未装
    fakeHl.loadedLanguages.delete('markdown')
    wrapper = mount(SourceModeEditor, {
      props: { modelValue: '# hello' },
    })
    await flushAll()

    // onMounted:首帧 build 时 grammar 没装 → 空 decoration;await ensureMarkdownGrammar
    // (grammar 装上) → dispatch setShikiTheme effect → ViewPlugin rebuild → 出 token。
    // 修复前一直空,要等用户敲首字符(docChanged)才染色。
    const html = cmHtml(wrapper)
    expect(html).toContain('#loaded-one-light')
    expect(html).not.toContain('#not-loaded-light')
  })

  it('emits initial cursor position after mount', async () => {
    wrapper = mount(SourceModeEditor, {
      props: { modelValue: 'one\ntwo' },
    })
    await flushAll()

    expect(wrapper.emitted('cursor-position-change')?.[0]).toEqual([{ line: 1, column: 1 }])
  })

  it('emits cursor position when the CodeMirror selection changes', async () => {
    wrapper = mount(SourceModeEditor, {
      props: { modelValue: 'one\ntwo' },
    })
    await flushAll()

    const view = (wrapper.vm as unknown as { view: import('@codemirror/view').EditorView }).view
    view.dispatch({ selection: { anchor: 6 } })
    await flushAll()

    expect(wrapper.emitted('cursor-position-change')?.at(-1)).toEqual([{ line: 2, column: 3 }])
  })

  // ---- 输入延迟回归 ----
  // 旧实现每次 docChanged 都全文 tokenize + 同步 emit content,单次按键 26–697ms。
  // 新实现:输入同步路径只平移 decoration + 排 timer,content 回写 150ms debounce。

  it('回写 debounce:连续输入只在停顿 150ms 后 emit 一次,内容为最新 doc', async () => {
    vi.useFakeTimers()
    try {
      wrapper = mount(SourceModeEditor, { props: { modelValue: 'one\ntwo' } })
      await nextTick()
      await Promise.resolve()
      const view = (wrapper.vm as unknown as { view: import('@codemirror/view').EditorView }).view
      view.dispatch({ changes: { from: 0, insert: 'A' } })
      view.dispatch({ changes: { from: 0, insert: 'B' } })

      expect(wrapper.emitted('update:modelValue')).toBeUndefined()
      vi.advanceTimersByTime(149)
      expect(wrapper.emitted('update:modelValue')).toBeUndefined()
      vi.advanceTimersByTime(1)

      const emitted = wrapper.emitted('update:modelValue')
      expect(emitted).toHaveLength(1)
      expect(emitted?.[0]).toEqual(['BAone\ntwo'])
    }
    finally { vi.useRealTimers() }
  })

  it('输入同步路径不跑 shiki:docChanged 只平移装饰,停顿后才 tokenize', async () => {
    vi.useFakeTimers()
    try {
      wrapper = mount(SourceModeEditor, { props: { modelValue: '# hello' } })
      // 等 onMounted 的 ensureMarkdownGrammar + setShikiTheme 首帧 build 落地
      for (let i = 0; i < 5; i++) {
        await nextTick()
        await Promise.resolve()
      }
      const before = tokenizeCalls.length
      const view = (wrapper.vm as unknown as { view: import('@codemirror/view').EditorView }).view

      view.dispatch({ changes: { from: 0, insert: 'X' } })
      expect(tokenizeCalls.length).toBe(before)

      vi.advanceTimersByTime(140)
      expect(tokenizeCalls.length).toBe(before + 1)
    }
    finally { vi.useRealTimers() }
  })

  it('卸载前 flush 最后一次编辑,不丢 debounce 里的尾字', async () => {
    vi.useFakeTimers()
    try {
      const onUpdate = vi.fn()
      wrapper = mount(SourceModeEditor, {
        props: { modelValue: 'abc' },
        attrs: { 'onUpdate:modelValue': onUpdate },
      })
      await nextTick()
      const view = (wrapper.vm as unknown as { view: import('@codemirror/view').EditorView }).view
      view.dispatch({ changes: { from: 0, insert: 'Z' } })
      expect(onUpdate).not.toHaveBeenCalled()

      wrapper.unmount()
      expect(onUpdate).toHaveBeenCalledWith('Zabc')
      wrapper = null
    }
    finally { vi.useRealTimers() }
  })

  it('视口高亮只 tokenize 可见范围 + buffer,不吞全文档', () => {
    tokenizeCalls.length = 0
    const lines = Array.from({ length: 4000 }, (_, i) => `line ${i} some **bold** text`)
    const doc = Text.of(lines)
    const fullLength = lines.join('\n').length
    const mid = doc.line(2000)

    buildShikiDecorationsForRange(
      doc,
      { lightTheme: 'one-light', darkTheme: 'one-dark-pro' },
      { from: mid.from, to: mid.to },
    )

    expect(tokenizeCalls).toHaveLength(1)
    expect(tokenizeCalls[0].length).toBeLessThan(fullLength / 20)
  })

  it('Markdown 结构装饰:frontmatter / 围栏代码块 / 标题 / 行内代码正确着色且不互相误判', () => {
    const md = [
      '---',
      'title: Demo',
      '---',
      '# Real Heading',
      'Use `#` and ``a ` b`` and \\`not code\\`',
      '```markdown',
      '# Heading Inside Fence',
      '```',
    ].join('\n')
    const doc = Text.of(md.split('\n'))
    const decos = buildShikiDecorationsForRange(
      doc,
      { lightTheme: '', darkTheme: '' },
      { from: 0, to: doc.length },
    )

    const items: Array<{ from: number, to: number, cls: string }> = []
    const iter = decos.iter()
    while (iter.value) {
      items.push({
        from: iter.from,
        to: iter.to,
        cls: (iter.value.spec.class as string) ?? '',
      })
      iter.next()
    }

    // Frontmatter 第 1-3 行
    expect(items.find(i => i.from === doc.line(1).from && i.cls.includes('velo-cm-fm-line'))?.cls)
      .toContain('velo-cm-block-start')
    expect(items.find(i => i.from === doc.line(2).from && i.cls.includes('velo-cm-fm-line'))?.cls)
      .toBe('velo-cm-fm-line')
    expect(items.find(i => i.from === doc.line(3).from && i.cls.includes('velo-cm-fm-line'))?.cls)
      .toContain('velo-cm-block-end')

    // 真标题有 heading-line,围栏内的 # 只有 code-line 没有 heading-line
    expect(items.some(i => i.from === doc.line(4).from && i.cls === 'velo-cm-heading-line')).toBe(true)
    expect(items.some(i => i.from === doc.line(7).from && i.cls.includes('velo-cm-heading-line'))).toBe(false)
    expect(items.some(i => i.from === doc.line(6).from && i.cls.includes('velo-cm-code-line') && i.cls.includes('velo-cm-block-start'))).toBe(true)
    expect(items.some(i => i.from === doc.line(8).from && i.cls.includes('velo-cm-code-line') && i.cls.includes('velo-cm-block-end'))).toBe(true)

    // 行内代码:匹配 `#` 与 ``a ` b``,跳过转义的 \`not code\`
    const inlineMarks = items
      .filter(i => i.cls === 'velo-cm-inline-code')
      .map(i => doc.sliceString(i.from, i.to))
    expect(inlineMarks).toEqual(['`#`', '``a ` b``'])
  })

  it('fontStyle 映射为样式 class,且等于主题默认 fg 的正文 token 不覆盖局部色', () => {
    fakeHl.themeFg.set('one-light', '#loaded-one-light')
    fakeTokenFontStyle = 1 | 2 // Italic + Bold

    const doc = Text.of(['plain paragraph'])
    const decos = buildShikiDecorationsForRange(
      doc,
      { lightTheme: 'one-light', darkTheme: 'one-dark-pro' },
      { from: 0, to: doc.length },
    )

    const iter = decos.iter()
    expect(iter.value).not.toBeNull()
    const cls = (iter.value!.spec.class as string) ?? ''
    const style = (iter.value!.spec.attributes as Record<string, string> | undefined)?.style ?? ''
    expect(cls).toContain('velo-cm-bold')
    expect(cls).toContain('velo-cm-italic')
    // light 色命中主题默认 fg 被跳过(回落编辑器正文色),dark 色保留
    expect(style).not.toContain('--shiki-light')
    expect(style).toContain('--shiki-dark:#not-loaded-dark-stub')
  })

  it('grammarContext 回归:视口落在已闭合代码块之后传空上下文,落在未闭合代码块内才传开启围栏', () => {
    const lines = [
      '```js',
      'const a = 1',
      '```',
      ...Array.from({ length: 60 }, (_, i) => `paragraph ${i}`),
      '```python',
      ...Array.from({ length: 60 }, (_, i) => `x = ${i}`),
      '```',
    ]
    const doc = Text.of(lines)

    // 视口落在已闭合 js 代码块 50 行之后(buffer=40 后 startLine 仍在关闭 ``` 之后)
    tokenizeContexts.length = 0
    const afterClosed = doc.line(55)
    buildShikiDecorationsForRange(
      doc,
      { lightTheme: 'one-light', darkTheme: 'one-dark-pro' },
      { from: afterClosed.from, to: afterClosed.to },
    )
    expect(tokenizeContexts[0]).toBe('')

    // 视口落在未闭合 python 代码块深处(buffer=40 后 startLine 仍在 ```python 内部)
    tokenizeContexts.length = 0
    const insideOpen = doc.line(115)
    buildShikiDecorationsForRange(
      doc,
      { lightTheme: 'one-light', darkTheme: 'one-dark-pro' },
      { from: insideOpen.from, to: insideOpen.to },
    )
    expect(tokenizeContexts[0]?.startsWith('```python\n')).toBe(true)
  })

  it('非空选区给 .cm-editor 挂 .velo-cm-selecting(隐藏当前行底色),折叠回光标时移除', async () => {
    wrapper = mount(SourceModeEditor, { props: { modelValue: 'line1\nline2\nline3' } })
    await flushAll()
    const view = (wrapper.vm as unknown as { view: import('@codemirror/view').EditorView }).view
    const editorEl = wrapper.find('.cm-editor')

    expect(editorEl.classes()).not.toContain('velo-cm-selecting')
    view.dispatch({ selection: { anchor: 0, head: 10 } })
    await flushAll()
    expect(editorEl.classes()).toContain('velo-cm-selecting')

    view.dispatch({ selection: { anchor: 3 } })
    await flushAll()
    expect(editorEl.classes()).not.toContain('velo-cm-selecting')
  })

  it('Markdown 折叠范围:frontmatter / 围栏代码块 / 标题章节(跳过围栏内 # 并裁剪尾部空行)', async () => {
    const md = [
      '---',
      'title: Demo',
      '---',
      '# Section 1',
      'intro',
      '```md',
      '# Fake Heading In Fence',
      '```',
      '',
      '# Section 2',
      'body 2',
    ].join('\n')
    const doc = Text.of(md.split('\n'))
    const map = getMarkdownFoldMap(doc)

    // Frontmatter: 第 1 行 → 第 3 行 (2 行)
    expect(map.get(doc.line(1).from)).toEqual({
      from: doc.line(1).to,
      to: doc.line(3).to,
      lineCount: 2,
    })
    // Section 1: 第 4 行 → 第 8 行(裁剪第 9 行空行,跳过围栏内第 7 行 #)
    expect(map.get(doc.line(4).from)).toEqual({
      from: doc.line(4).to,
      to: doc.line(8).to,
      lineCount: 4,
    })
    // 围栏代码块:第 6 行 → 第 8 行 (2 行)
    expect(map.get(doc.line(6).from)).toEqual({
      from: doc.line(6).to,
      to: doc.line(8).to,
      lineCount: 2,
    })
    // 围栏内的假标题不可折叠
    expect(map.has(doc.line(7).from)).toBe(false)

    // 挂载验证 foldRangeEffect / unfoldRangeEffect 切换
    wrapper = mount(SourceModeEditor, { props: { modelValue: md } })
    await flushAll()
    const view = (wrapper.vm as unknown as { view: import('@codemirror/view').EditorView }).view
    const sec1 = map.get(doc.line(4).from)!
    view.dispatch({ effects: foldRangeEffect.of(sec1) })
    expect(getFoldedRangeAtLine(view, doc.line(4).to)).toEqual({ from: sec1.from, to: sec1.to })
    view.dispatch({ effects: unfoldRangeEffect.of({ from: sec1.from, to: sec1.to }) })
    expect(getFoldedRangeAtLine(view, doc.line(4).to)).toBeNull()
  })

  it('格式化快捷键:Mod-b / Mod-i 包裹与智能解包,Mod-k 插入链接,列表回车续接与退出', async () => {
    wrapper = mount(SourceModeEditor, { props: { modelValue: 'hello world' } })
    await flushAll()
    const view = (wrapper.vm as unknown as { view: import('@codemirror/view').EditorView }).view

    // 选中 hello → 加粗 → 再斜体(成 ***hello***) → 解斜体(回 **hello**) → 解粗体(回 hello)
    view.dispatch({ selection: { anchor: 0, head: 5 } })
    toggleInlineWrap(view, '**')
    expect(view.state.doc.toString()).toBe('**hello** world')
    toggleInlineWrap(view, '*')
    expect(view.state.doc.toString()).toBe('***hello*** world')
    toggleInlineWrap(view, '*')
    expect(view.state.doc.toString()).toBe('**hello** world')
    toggleInlineWrap(view, '**')
    expect(view.state.doc.toString()).toBe('hello world')

    // Mod-k: 选文本 → [text](), 选 URL → [](url)
    view.dispatch({ selection: { anchor: 0, head: 5 } })
    insertMarkdownLink(view)
    expect(view.state.doc.toString()).toBe('[hello]() world')

    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'https://example.com' }, selection: { anchor: 0, head: 19 } })
    insertMarkdownLink(view)
    expect(view.state.doc.toString()).toBe('[](https://example.com)')
    expect(view.state.selection.main.head).toBe(1)

    // 列表回车:有序列表自增 + 任务列表重置 [ ] + 空项退出 + 代码块内不续接
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: '1. first' }, selection: { anchor: 8 } })
    expect(continueMarkdownList(view)).toBe(true)
    expect(view.state.doc.toString()).toBe('1. first\n2. ')
    // 空项再按回车 → 清除前缀退出列表
    expect(continueMarkdownList(view)).toBe(true)
    expect(view.state.doc.toString()).toBe('1. first\n')

    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: '- [x] done' }, selection: { anchor: 10 } })
    expect(continueMarkdownList(view)).toBe(true)
    expect(view.state.doc.toString()).toBe('- [x] done\n- [ ] ')

    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: '```md\n- item' }, selection: { anchor: 12 } })
    expect(continueMarkdownList(view)).toBe(false)
  })

  it('脚注定义行喂给 shiki 前等长屏蔽冒号(防被 TextMate 误判成引用链接 URL),代码块内不误改', () => {
    const md = [
      '[^reuse]: 同一个脚注被多次引用，编号保持不变。',
      '```md',
      '[^code]: keep-colon',
      '```',
    ].join('\n')
    const doc = Text.of(md.split('\n'))
    tokenizeCalls.length = 0

    buildShikiDecorationsForRange(
      doc,
      { lightTheme: 'one-light', darkTheme: 'one-dark-pro' },
      { from: 0, to: doc.length },
    )

    expect(tokenizeCalls).toHaveLength(1)
    expect(tokenizeCalls[0].length).toBe(md.length)
    expect(tokenizeCalls[0].split('\n')[0]).toBe('[^reuse]  同一个脚注被多次引用，编号保持不变。')
    expect(tokenizeCalls[0].split('\n')[2]).toBe('[^code]: keep-colon')
  })
})
