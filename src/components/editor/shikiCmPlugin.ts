// 源代码模式 shiki 高亮 —— CodeMirror 6 ViewPlugin。
//
// 与 WYSIWYG 的 CodeHighlightWidget.ts 对仗:那边把 shiki token 转成
// ProseMirror Decoration.inline,这边转成 CM6 Decoration.mark。两边共用
// 同一套 shiki 集成(`CodeBlockLangs.ts` 的 getHighlighterSync /
// getTokensSync / ensureTheme / ensureMarkdownGrammar),token hex 都写成
// 局部 CSS 变量 `--shiki-light` / `--shiki-dark`,SCSS 那边
// `color: var(--shiki-light)` 选色 —— dark/light 切换纯 CSS cascade 零重渲。
//
// **token.offset 即 code 片段内偏移**:shiki 的 ThemedToken.offset 是相对输入
// 字符串开头的全局偏移(`\n` 算 1 位),绝对 doc pos = slice.from + offset。
// `grammarContextCode` 只参与 grammar 推断,不改变输出行数与 offset 语义,
// 因此视口切片仍能直接换算绝对位置。
//
// **输入路径不跑 shiki**(per-keystroke 关键路径):旧实现每次 docChanged 都
// 对整篇文档跑一次 TextMate grammar + 从零重建 DecorationSet,实测 5KB 26ms /
// 100KB 101ms / 1MB 697ms,远超一帧预算。现在 docChanged 只做
// `decorations.map(u.changes)` 平移,真正的 tokenize 延迟到停止输入后
// (REBUILD_DELAY_MS)或滚动停下后(VIEWPORT_DELAY_MS),且只 tokenize
// visibleRanges 对应行 + 上下 buffer。
//
// **主题镜像 + ensureTheme 串行 + 不全黑**:主题切换 watch → ensureTheme 串行
// → resolve 后 dispatch setShikiTheme effect → ViewPlugin.update 同步 rebuild。
// build 只读 StateField 里的主题名镜像,不直接读 editorStore —— store mutate
// 不会触发 rebuild,只有 effect dispatch 后(= ensureTheme 已完成 = shiki 已
// 拿到真 hex)才 rebuild,不会出现中间全黑帧。

import { EditorView, Decoration, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import { StateEffect, StateField, type Extension, type Range, type Text } from '@codemirror/state'
import type { Highlighter } from 'shiki'
import { measureSync } from '@/utils/perf'
import {
  getHighlighterSync,
  getTokensSync,
} from '@/lib/codeHighlight/codeBlockLangs'

// Shiki / vscode-textmate FontStyle 位掩码常量
const FONT_STYLE_ITALIC = 1
const FONT_STYLE_BOLD = 2
const FONT_STYLE_UNDERLINE = 4
const FONT_STYLE_STRIKETHROUGH = 8

// ============================================================
//  主题名镜像 —— StateField 持当前 [light, dark] 主题名
// ============================================================

export interface ShikiThemeState {
  lightTheme: string
  darkTheme: string
}

/** 主题切换 effect:dispatch 后 ViewPlugin.update 读到新主题名再 rebuild。
 *  必须在 ensureTheme resolve 后才 dispatch,否则 shiki 拿未注册主题 →
 *  token color undefined → 全黑(见文件头注释)。 */
export const setShikiTheme = StateEffect.define<ShikiThemeState>()

/** 触发一次视口重建。effect-only transaction(docChanged=false),不进 undo、
 *  不触发 content 回写 —— 只让 CM6 重新读一次 decorations。 */
const rebuildShiki = StateEffect.define<null>()

/** 持当前主题名镜像的 StateField 工厂。初值由 SourceModeEditor 注入
 *  (初值取自 store,等价于 App.vue codeBlockReady 已 ensure 过的 bootstrap
 *  主题)。返回的 field 实例同时喂给 createShikiHighlighter(闭包读取)与
 *  EditorState extensions —— 必须是同一个实例。 */
function shikiThemeField(initial: ShikiThemeState): StateField<ShikiThemeState> {
  return StateField.define<ShikiThemeState>({
    create: () => initial,
    update(value, tr) {
      for (const e of tr.effects) {
        if (e.is(setShikiTheme)) return e.value
      }
      return value
    },
  })
}

// ============================================================
//  视口切片
// ============================================================

/** 停止输入后重建高亮的延迟;滚动用更短的一档。 */
const REBUILD_DELAY_MS = 140
const VIEWPORT_DELAY_MS = 90
/** 视口上下各多高亮多少行 —— 滚动时不必每帧重建。 */
const BUFFER_LINES = 40
/** 单次 tokenize 输入上限,防极端 visibleRanges / 超长行把输入线程拖死。 */
const MAX_CODE_CHARS = 64_000
/** grammar 上下文回溯上限。 */
const CONTEXT_MAX_CHARS = 16_000

interface ViewSlice {
  /** 实际 tokenize 的 doc 区间起点(绝对 pos)。 */
  from: number
  /** 实际 tokenize 的 doc 区间终点(绝对 pos)。 */
  to: number
  startLine: number
  endLine: number
}

/**
 * 仅当视口起点真正落在未闭合的围栏代码块(或 frontmatter)内部时,
 * 才向 shiki 传「起始行 → 视口起点」作为 grammarContextCode。
 *
 * 不能简单向前找最近一条 ``` 行:若那条 ``` 是上一个代码块的闭合行,
 * 单独截给 shiki 会被当成"新代码块开启",导致整片后续正文全变灰。
 */
function buildGrammarContext(doc: Text, contextStartLine: number, codeFrom: number): string {
  if (contextStartLine <= 0) return ''
  const openLine = doc.line(contextStartLine)
  if (openLine.from >= codeFrom) return ''
  if (codeFrom - openLine.from <= CONTEXT_MAX_CHARS) {
    return doc.sliceString(openLine.from, codeFrom)
  }
  const tailFrom = doc.lineAt(codeFrom - CONTEXT_MAX_CHARS).from
  return `${openLine.text}\n${doc.sliceString(Math.max(openLine.to + 1, tailFrom), codeFrom)}`
}

/** 当前可见范围。jsdom / 无布局时 visibleRanges 为空,退化成整篇
 *  (再受 MAX_CODE_CHARS 限制),保证测试与冷启动仍有高亮。 */
function visibleRange(view: EditorView): { from: number, to: number } {
  const doc = view.state.doc
  const ranges = view.visibleRanges
  let from = doc.length
  let to = 0
  for (const r of ranges) {
    from = Math.min(from, r.from)
    to = Math.max(to, r.to)
  }
  if (!ranges.length || to <= from) return { from: 0, to: doc.length }
  return { from, to }
}

/** 可见范围 → 整行对齐 + 上下 buffer + 长度上限。 */
function expandSlice(doc: Text, range: { from: number, to: number }): ViewSlice {
  const firstLine = doc.lineAt(Math.max(0, Math.min(range.from, doc.length))).number
  const lastLine = doc.lineAt(Math.max(0, Math.min(range.to, doc.length))).number
  const startLine = Math.max(1, firstLine - BUFFER_LINES)
  const endLine = Math.min(doc.lines, lastLine + BUFFER_LINES)
  const codeFrom = doc.line(startLine).from
  const codeTo = Math.min(doc.line(endLine).to, codeFrom + MAX_CODE_CHARS)
  return {
    from: codeFrom,
    to: codeTo,
    startLine,
    endLine: doc.lineAt(codeTo).number,
  }
}

/** 读取已加载主题的默认前景色(小写 hex),用于识别"无语义作用域的普通正文 token"。
 *  部分 shiki 浅色主题的 fg 偏灰淡(针对自带底色与短代码调校),在纯白画布上排大段中文
 *  发灰;命中主题默认 fg 时跳过写局部 --shiki-*,让正文回落到编辑器扎实的前景色。 */
function getThemeFg(hl: Highlighter, themeName: string): string | null {
  if (!themeName || typeof hl.getTheme !== 'function') return null
  try {
    const fg = hl.getTheme(themeName)?.fg
    return typeof fg === 'string' ? fg.toLowerCase() : null
  }
  catch {
    return null
  }
}

/** 把 shiki token 的 fontStyle 位掩码转成 CSS class 列表。 */
function fontStyleClasses(style: number | undefined): string[] {
  if (!style || style <= 0) return []
  const classes: string[] = []
  if (style & FONT_STYLE_BOLD) classes.push('velo-cm-bold')
  if (style & FONT_STYLE_ITALIC) classes.push('velo-cm-italic')
  if (style & FONT_STYLE_UNDERLINE) classes.push('velo-cm-underline')
  if (style & FONT_STYLE_STRIKETHROUGH) classes.push('velo-cm-strike')
  return classes
}

const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/
const ATX_HEADING_RE = /^ {0,3}#{1,6}(?:\s|$)/
const FOOTNOTE_DEF_RE = /^( {0,3}\[\^[^\]\s]+\]):/

/** 检测文档头部 YAML(`---`) / TOML(`+++`) frontmatter 的闭合行号;无则返回 0。 */
function findFrontmatterEndLine(doc: Text): number {
  if (doc.lines < 2) return 0
  const first = doc.line(1).text.trimEnd()
  if (first !== '---' && first !== '+++') return 0
  const limit = Math.min(doc.lines, 200)
  for (let n = 2; n <= limit; n++) {
    const t = doc.line(n).text.trimEnd()
    if (t === first || (first === '---' && t === '...')) return n
  }
  return 0
}

/** 扫描单行普通 Markdown 中的行内代码(支持多反引号 `` `code` `` / `` ``a ` b`` ``)。 */
function collectInlineCodeDecos(lineText: string, lineFrom: number, decos: Range<Decoration>[]): void {
  const len = lineText.length
  let i = 0
  while (i < len) {
    if (lineText.charCodeAt(i) !== 96 /* ` */) {
      i++
      continue
    }
    // 偶数个反斜杠才算未转义
    let bs = 0
    for (let k = i - 1; k >= 0 && lineText.charCodeAt(k) === 92 /* \ */; k--) bs++
    if (bs % 2 === 1) {
      i++
      continue
    }
    const openStart = i
    while (i < len && lineText.charCodeAt(i) === 96) i++
    const tickCount = i - openStart

    // 寻找同行中长度严格相等的闭合反引号序列
    let j = i
    let closeEnd = -1
    while (j < len) {
      if (lineText.charCodeAt(j) !== 96) {
        j++
        continue
      }
      const runStart = j
      while (j < len && lineText.charCodeAt(j) === 96) j++
      if (j - runStart === tickCount) {
        closeEnd = j
        break
      }
    }
    if (closeEnd > openStart) {
      decos.push(
        Decoration.mark({ class: 'velo-cm-inline-code' }).range(lineFrom + openStart, lineFrom + closeEnd),
      )
      i = closeEnd
    }
  }
}

interface StructureScanResult {
  contextStartLine: number
  /** 切片内脚注定义行 `[^id]:` 的冒号绝对 pos(仅普通 Markdown 行,排除代码块/frontmatter)。 */
  footnoteColonPos: number[]
}

/**
 * 扫描可见切片的 Markdown 结构装饰(与 shiki 主题解耦,无主题时也生效):
 * - Frontmatter(--- / +++)与围栏代码块(``` / ~~~):行级淡底色 + 首尾圆角
 * - ATX 标题(# .. ######):保底加粗(防止极简 shiki 主题不设 bold)
 * - 行内代码(`...`):胶囊浅底
 */
function collectStructureDecos(
  doc: Text,
  startLine: number,
  endLine: number,
  decos: Range<Decoration>[],
): StructureScanResult {
  const fmEnd = findFrontmatterEndLine(doc)
  let fenceChar = ''
  let fenceLen = 0
  let fenceStartLine = 0
  let contextStartLine = 0
  const footnoteColonPos: number[] = []

  for (let n = 1; n <= endLine; n++) {
    if (n === startLine) {
      if (fmEnd > 0 && startLine > 1 && startLine <= fmEnd) {
        contextStartLine = 1
      }
      else if (fenceChar && fenceStartLine > 0 && fenceStartLine < startLine) {
        contextStartLine = fenceStartLine
      }
    }
    const line = doc.line(n)
    const text = line.text

    if (fmEnd > 0 && n <= fmEnd) {
      if (n >= startLine) {
        let cls = 'velo-cm-fm-line'
        if (n === 1) cls += ' velo-cm-block-start'
        if (n === fmEnd) cls += ' velo-cm-block-end'
        decos.push(Decoration.line({ class: cls }).range(line.from))
      }
      continue
    }

    if (!fenceChar) {
      const m = FENCE_OPEN_RE.exec(text)
      if (m) {
        const marker = m[1]
        const info = m[2]
        // CommonMark: 反引号围栏的 info string 不能包含反引号
        if (marker[0] !== '`' || !info.includes('`')) {
          fenceChar = marker[0]
          fenceLen = marker.length
          fenceStartLine = n
          if (n >= startLine) {
            decos.push(Decoration.line({ class: 'velo-cm-code-line velo-cm-block-start' }).range(line.from))
          }
          continue
        }
      }
      if (n >= startLine) {
        if (ATX_HEADING_RE.test(text)) {
          decos.push(Decoration.line({ class: 'velo-cm-heading-line' }).range(line.from))
        }
        else {
          const fnMatch = FOOTNOTE_DEF_RE.exec(text)
          if (fnMatch) footnoteColonPos.push(line.from + fnMatch[1].length)
        }
        if (text.includes('`')) {
          collectInlineCodeDecos(text, line.from, decos)
        }
      }
    }
    else {
      const trimmed = text.trimEnd()
      const m = FENCE_OPEN_RE.exec(trimmed)
      const isClose = Boolean(
        m && m[1][0] === fenceChar && m[1].length >= fenceLen && m[2].trim() === '',
      )
      if (n >= startLine) {
        let cls = 'velo-cm-code-line'
        if (n === fenceStartLine) cls += ' velo-cm-block-start'
        if (isClose) cls += ' velo-cm-block-end'
        decos.push(Decoration.line({ class: cls }).range(line.from))
      }
      if (isClose) {
        fenceChar = ''
        fenceLen = 0
        fenceStartLine = 0
      }
    }
  }
  return { contextStartLine, footnoteColonPos }
}

/**
 * TextMate 的 markdown grammar 没有 GFM 脚注定义规则,会把「冒号后不含空格的 `[^id]: 正文`」
 * 误判成引用链接定义 `[id]: url` 并把整句中文标红加下划线。喂给 shiki 前等长把该处 `:`
 * 置为空格(零偏移漂移),让所有脚注定义行统一按普通正文 + 行内 Markdown 分词。
 */
function maskFootnoteDefColons(code: string, sliceFrom: number, colonPositions: number[]): string {
  if (colonPositions.length === 0) return code
  const chars = code.split('')
  for (const pos of colonPositions) {
    const idx = pos - sliceFrom
    if (idx >= 0 && idx < chars.length) chars[idx] = ' '
  }
  return chars.join('')
}

/**
 * 构建指定范围内的 shiki + Markdown 结构 decoration。抽成「只依赖 Text」的纯函数,
 * bench 不需要挂载 EditorView 就能量化生产路径。
 */
export function buildShikiDecorationsForRange(
  doc: Text,
  themeState: ShikiThemeState,
  range: { from: number, to: number },
): DecorationSet {
  const slice = expandSlice(doc, range)
  const decos: Range<Decoration>[] = []

  // Markdown 结构装饰(代码块/Frontmatter 底色、标题加粗、行内代码胶囊)独立于 shiki 主题,
  // 同时精确得出视口起点是否处于未闭合围栏/frontmatter 内
  const { contextStartLine, footnoteColonPos } = collectStructureDecos(
    doc, slice.startLine, slice.endLine, decos,
  )

  const hl = getHighlighterSync()
  // 「无主题」哨兵:light 与 dark 均为空时跳过 shiki 着色(仅保留结构装饰)
  if (hl && (themeState.lightTheme || themeState.darkTheme)) {
    const code = maskFootnoteDefColons(
      doc.sliceString(slice.from, slice.to),
      slice.from,
      footnoteColonPos,
    )
    const context = buildGrammarContext(doc, contextStartLine, slice.from)
    const result = getTokensSync(
      hl, code, 'markdown', themeState.lightTheme, themeState.darkTheme, context,
    )
    if (result && result.tokens.length > 0) {
      const lightFg = getThemeFg(hl, themeState.lightTheme)
      const darkFg = getThemeFg(hl, themeState.darkTheme)

      for (const line of result.tokens) {
        for (const token of line) {
          const from = slice.from + token.offset
          const to = from + token.content.length
          if (from >= to || to > slice.to) continue
          const rawLight = token.variants?.light?.color
          const rawDark = token.variants?.dark?.color
          // 普通正文(等于主题默认 fg)不覆写局部色变量,回落到编辑器扎实正文色
          const light = rawLight && rawLight.toLowerCase() !== lightFg ? rawLight : undefined
          const dark = rawDark && rawDark.toLowerCase() !== darkFg ? rawDark : undefined
          const fs = token.variants?.light?.fontStyle || token.variants?.dark?.fontStyle
          const classes = fontStyleClasses(fs)
          if (!light && !dark && classes.length === 0) continue

          const spec: { class?: string, attributes?: Record<string, string> } = {}
          if (classes.length > 0) spec.class = classes.join(' ')
          if (light || dark) {
            const parts: string[] = []
            if (light) parts.push(`--shiki-light:${light}`)
            if (dark) parts.push(`--shiki-dark:${dark}`)
            spec.attributes = { style: parts.join(';') }
          }
          decos.push(Decoration.mark(spec).range(from, to))
        }
      }
    }
  }
  return decos.length > 0 ? Decoration.set(decos, true) : Decoration.none
}

/** ViewPlugin 入口:按 view.visibleRanges 构建。`rangeOverride` 供测试 / bench
 *  指定视口,绕开 jsdom 无布局时 visibleRanges 为空的退化路径。 */
function buildShikiDecorations(
  view: EditorView,
  themeState: ShikiThemeState,
  rangeOverride?: { from: number, to: number },
): DecorationSet {
  return buildShikiDecorationsForRange(
    view.state.doc, themeState, rangeOverride ?? visibleRange(view),
  )
}

// ============================================================
//  ViewPlugin —— 输入只 map,重建走延迟 effect
// ============================================================

/**
 * 创建 shiki 高亮 ViewPlugin extension。
 *
 * @param themeField  shikiThemeField() 创建的 StateField 实例,ViewPlugin
 *                    通过 view.state.field(themeField) 读当前主题名镜像。
 *                    必须与注入 EditorState 的是同一个实例。
 */
function createShikiHighlighter(
  themeField: StateField<ShikiThemeState>,
): Extension {
  return ViewPlugin.fromClass(class {
    decorations: DecorationSet
    private view: EditorView
    private timer: ReturnType<typeof setTimeout> | null = null
    private destroyed = false

    constructor(view: EditorView) {
      this.view = view
      this.decorations = this.build(view)
    }

    update(u: ViewUpdate): void {
      this.view = u.view
      const themeChanged = u.transactions.some(t => t.effects.some(e => e.is(setShikiTheme)))
      const rebuildRequested = u.transactions.some(t => t.effects.some(e => e.is(rebuildShiki)))
      if (themeChanged || rebuildRequested) {
        this.cancel()
        this.decorations = this.build(u.view)
        return
      }
      if (u.docChanged) {
        // 输入同步路径:只平移旧装饰(O(视口)),绝不在这里跑 shiki。
        // 停止输入后由 timer dispatch rebuildShiki 重算着色。
        this.decorations = this.decorations.map(u.changes)
        this.schedule(REBUILD_DELAY_MS)
        return
      }
      if (u.viewportChanged) this.schedule(VIEWPORT_DELAY_MS)
    }

    private schedule(ms: number): void {
      if (this.destroyed) return
      this.cancel()
      this.timer = setTimeout(() => {
        this.timer = null
        if (this.destroyed) return
        this.view.dispatch({ effects: rebuildShiki.of(null) })
      }, ms)
    }

    private cancel(): void {
      if (this.timer !== null) {
        clearTimeout(this.timer)
        this.timer = null
      }
    }

    destroy(): void {
      this.destroyed = true
      this.cancel()
    }

    private build(view: EditorView): DecorationSet {
      return measureSync('shiki-build', () =>
        buildShikiDecorations(view, view.state.field(themeField)))
    }
  }, {
    decorations: (v) => v.decorations,
  })
}

/** 便捷:把 field + plugin 打包成一组 extensions(初值 + 高亮 plugin)。
 *  SourceModeEditor 用这个一次拿到两个 extension。 */
export function shikiExtensions(initial: ShikiThemeState): Extension[] {
  const field = shikiThemeField(initial)
  return [field, createShikiHighlighter(field)]
}
