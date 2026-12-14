// 源代码模式 Markdown 折叠 —— 零外部依赖 CM6 折叠扩展。
//
// 支持三类结构的折叠(与 shikiCmPlugin 同套 CommonMark 围栏/Frontmatter 规则):
//   1. 顶部 YAML(`---`) / TOML(`+++`) Frontmatter
//   2. 围栏代码块(``` / ~~~)
//   3. ATX 标题章节(# .. ######, 折叠至下一个同级或更高级标题前的最后非空行)
//
// 折叠数据按不可变 Text 快照 WeakMap 缓存,单次 O(N) 扫描后 gutter lineMarker O(1) 查询;
// 折叠装饰走 StateField + Decoration.replace + atomicRanges(方向键自动跳过折叠区)。

import {
  EditorView,
  Decoration,
  WidgetType,
  gutter,
  GutterMarker,
  type DecorationSet,
} from '@codemirror/view'
import {
  StateEffect,
  StateField,
  type Extension,
  type Text,
} from '@codemirror/state'
import { chevronDownSvg } from '@/components/icons/widgetIcons'
import { currentLocale, t } from '@/i18n'

export interface FoldInfo {
  /** 折叠起点(首行行尾 pos) */
  from: number
  /** 折叠终点(末行行尾 pos) */
  to: number
  /** 被折叠隐藏的行数 */
  lineCount: number
}

const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/
const ATX_HEADING_RE = /^ {0,3}(#{1,6})(?:\s|$)/

const foldMapCache = new WeakMap<Text, Map<number, FoldInfo>>()

/** 扫描文档所有可折叠起始行(按行首 pos → FoldInfo 索引),结果随 Text 快照缓存。 */
export function getMarkdownFoldMap(doc: Text): Map<number, FoldInfo> {
  const cached = foldMapCache.get(doc)
  if (cached) return cached

  const map = new Map<number, FoldInfo>()
  const totalLines = doc.lines
  if (totalLines < 2) {
    foldMapCache.set(doc, map)
    return map
  }

  // 1. 检测文档头部 Frontmatter
  let fmEnd = 0
  const firstText = doc.line(1).text.trimEnd()
  if (firstText === '---' || firstText === '+++') {
    const limit = Math.min(totalLines, 200)
    for (let n = 2; n <= limit; n++) {
      const t = doc.line(n).text.trimEnd()
      if (t === firstText || (firstText === '---' && t === '...')) {
        fmEnd = n
        break
      }
    }
    if (fmEnd > 1) {
      const startLine = doc.line(1)
      const endLine = doc.line(fmEnd)
      map.set(startLine.from, {
        from: startLine.to,
        to: endLine.to,
        lineCount: fmEnd - 1,
      })
    }
  }

  // 2. 单遍扫描围栏代码块与 ATX 标题
  let fenceChar = ''
  let fenceLen = 0
  let fenceStartLine = 0
  const headings: Array<{ lineNum: number, level: number }> = []

  for (let n = fmEnd > 0 ? fmEnd + 1 : 1; n <= totalLines; n++) {
    const text = doc.line(n).text
    if (!fenceChar) {
      const fm = FENCE_OPEN_RE.exec(text)
      if (fm && (fm[1][0] !== '`' || !fm[2].includes('`'))) {
        fenceChar = fm[1][0]
        fenceLen = fm[1].length
        fenceStartLine = n
        continue
      }
      const hm = ATX_HEADING_RE.exec(text)
      if (hm) {
        headings.push({ lineNum: n, level: hm[1].length })
      }
    }
    else {
      const trimmed = text.trimEnd()
      const cm = FENCE_OPEN_RE.exec(trimmed)
      if (cm && cm[1][0] === fenceChar && cm[1].length >= fenceLen && cm[2].trim() === '') {
        if (n > fenceStartLine) {
          const startLine = doc.line(fenceStartLine)
          const endLine = doc.line(n)
          map.set(startLine.from, {
            from: startLine.to,
            to: endLine.to,
            lineCount: n - fenceStartLine,
          })
        }
        fenceChar = ''
        fenceLen = 0
        fenceStartLine = 0
      }
    }
  }
  // 未闭合的围栏折到文末
  if (fenceChar && totalLines > fenceStartLine) {
    const startLine = doc.line(fenceStartLine)
    const endLine = doc.line(totalLines)
    map.set(startLine.from, {
      from: startLine.to,
      to: endLine.to,
      lineCount: totalLines - fenceStartLine,
    })
  }

  // 3. 计算每个 ATX 标题的折叠区间(至下一个同级/更高级标题前的最后非空行)
  for (let i = 0; i < headings.length; i++) {
    const cur = headings[i]
    let limitLine = totalLines
    for (let j = i + 1; j < headings.length; j++) {
      if (headings[j].level <= cur.level) {
        limitLine = headings[j].lineNum - 1
        break
      }
    }
    // 去掉章节末尾空行,让下一个标题前的呼吸空行保持可见
    while (limitLine > cur.lineNum && doc.line(limitLine).text.trim() === '') {
      limitLine--
    }
    if (limitLine > cur.lineNum) {
      const startLine = doc.line(cur.lineNum)
      const endLine = doc.line(limitLine)
      map.set(startLine.from, {
        from: startLine.to,
        to: endLine.to,
        lineCount: limitLine - cur.lineNum,
      })
    }
  }

  foldMapCache.set(doc, map)
  return map
}

// ============================================================
//  Fold StateEffect / StateField / Placeholder Widget
// ============================================================

export const foldRangeEffect = StateEffect.define<FoldInfo>()
export const unfoldRangeEffect = StateEffect.define<{ from: number, to: number }>()
export const cmFoldLocaleEffect = StateEffect.define<string>()

class FoldPlaceholderWidget extends WidgetType {
  constructor(
    readonly lineCount: number,
    readonly from: number,
    readonly to: number,
    readonly locale: string,
  ) {
    super()
  }

  eq(other: FoldPlaceholderWidget): boolean {
    return (
      this.lineCount === other.lineCount
      && this.from === other.from
      && this.to === other.to
      && this.locale === other.locale
    )
  }

  toDOM(view: EditorView): HTMLElement {
    const span = document.createElement('span')
    span.className = 'velo-cm-fold-placeholder'
    span.textContent = `··· ${t('editor.code.lineCount', { count: this.lineCount })}`
    span.title = t('editor.fold.clickToExpand')
    span.addEventListener('mousedown', (e) => {
      e.preventDefault()
      e.stopPropagation()
      view.dispatch({
        effects: unfoldRangeEffect.of({ from: this.from, to: this.to }),
      })
    })
    return span
  }

  ignoreEvent(): boolean {
    return true
  }
}

/** 查询某行是否已处于折叠态,返回对应的折叠 range(未折叠返回 null)。 */
export function getFoldedRangeAtLine(
  view: EditorView,
  lineTo: number,
): { from: number, to: number } | null {
  const folds = view.state.field(cmFoldField, false)
  if (!folds) return null
  let found: { from: number, to: number } | null = null
  folds.between(lineTo, lineTo, (from, to) => {
    if (from === lineTo) found = { from, to }
  })
  return found
}

const cmFoldField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(folds, tr) {
    let next = tr.docChanged ? folds.map(tr.changes) : folds
    // 移除因编辑导致退化为空的折叠装饰
    if (tr.docChanged) {
      next = next.update({ filter: (from, to) => from < to })
    }
    for (const e of tr.effects) {
      if (e.is(foldRangeEffect)) {
        const { from, to, lineCount } = e.value
        if (from < to) {
          // 若同起点已有折叠先清掉再覆写
          next = next.update({
            filter: (f) => f !== from,
            add: [
              Decoration.replace({
                widget: new FoldPlaceholderWidget(lineCount, from, to, currentLocale.value),
              }).range(from, to),
            ],
          })
        }
      }
      else if (e.is(unfoldRangeEffect)) {
        const { from, to } = e.value
        next = next.update({
          filter: (f, t) => !(f === from && t === to),
        })
      }
      else if (e.is(cmFoldLocaleEffect)) {
        const locale = e.value
        const rebuilt: ReturnType<Decoration['range']>[] = []
        const iter = next.iter()
        while (iter.value) {
          const w = iter.value.spec.widget
          if (w instanceof FoldPlaceholderWidget) {
            rebuilt.push(
              Decoration.replace({
                widget: new FoldPlaceholderWidget(w.lineCount, iter.from, iter.to, locale),
              }).range(iter.from, iter.to),
            )
          }
          iter.next()
        }
        next = Decoration.set(rebuilt, true)
      }
    }
    return next
  },
  provide: (f) => [
    EditorView.decorations.from(f),
    EditorView.atomicRanges.of((view) => view.state.field(f)),
  ],
})

// ============================================================
//  Fold Gutter
// ============================================================

class FoldGutterMarker extends GutterMarker {
  constructor(
    readonly collapsed: boolean,
    readonly locale: string,
  ) {
    super()
  }

  eq(other: FoldGutterMarker): boolean {
    return this.collapsed === other.collapsed && this.locale === other.locale
  }

  toDOM(): HTMLElement {
    const el = document.createElement('span')
    el.className = this.collapsed
      ? 'velo-cm-fold-marker is-collapsed'
      : 'velo-cm-fold-marker'
    el.title = this.collapsed ? t('editor.fold.expand') : t('editor.fold.collapse')
    el.innerHTML = chevronDownSvg(12)
    return el
  }
}

const markerCache = new Map<string, { expanded: FoldGutterMarker, collapsed: FoldGutterMarker }>()

function getMarkersForLocale(locale: string) {
  let pair = markerCache.get(locale)
  if (!pair) {
    pair = {
      expanded: new FoldGutterMarker(false, locale),
      collapsed: new FoldGutterMarker(true, locale),
    }
    markerCache.set(locale, pair)
  }
  return pair
}

const cmFoldGutter = gutter({
  class: 'velo-cm-fold-gutter',
  lineMarker(view, line) {
    const { expanded, collapsed } = getMarkersForLocale(currentLocale.value)
    const folded = getFoldedRangeAtLine(view, line.to)
    if (folded) return collapsed
    const info = getMarkdownFoldMap(view.state.doc).get(line.from)
    return info ? expanded : null
  },
  lineMarkerChange(update) {
    return update.docChanged || update.transactions.some(
      tr => tr.effects.some(
        e => e.is(foldRangeEffect) || e.is(unfoldRangeEffect) || e.is(cmFoldLocaleEffect),
      ),
    )
  },
  initialSpacer: () => getMarkersForLocale(currentLocale.value).expanded,
  domEventHandlers: {
    mousedown(view, line, event) {
      const target = event.target as HTMLElement | null
      if (!target?.closest('.velo-cm-fold-marker')) return false
      event.preventDefault()
      const folded = getFoldedRangeAtLine(view, line.to)
      if (folded) {
        view.dispatch({ effects: unfoldRangeEffect.of(folded) })
        return true
      }
      const info = getMarkdownFoldMap(view.state.doc).get(line.from)
      if (info) {
        view.dispatch({ effects: foldRangeEffect.of(info) })
        return true
      }
      return false
    },
  },
})

/** 打包成可直接注入 CM6 extensions 的折叠扩展。 */
export function cmMarkdownFoldExtensions(): Extension[] {
  return [cmFoldField, cmFoldGutter]
}
