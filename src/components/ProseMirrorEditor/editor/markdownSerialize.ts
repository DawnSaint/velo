import type { Node as PMNode } from 'prosemirror-model'
import type { Root, RootContent, BlockContent, DefinitionContent, PhrasingContent, Table, ListItem } from 'mdast'
import { serializeHtmlImageSource } from '../image/imageSource'
import type { FrontmatterLang } from '../syntax/block/frontmatter'
import { CHAR_REF_MARK } from './charRef'
import type { CharRefSegment } from './charRef'
import { ESCAPE_MARK, expandEscapedText } from './escape'

type StringifyFn = (tree: Root) => string
let stringifyImpl: StringifyFn | null = null
export function registerMarkdownStringifier(fn: StringifyFn): void { stringifyImpl = fn }

export function finalizeMarkdown(doc: PMNode, body: string): string {
  let k = 0
  for (let i = doc.childCount - 1; i >= 0; i--) {
    const c = doc.child(i)
    if (c.type.name === 'paragraph' && c.childCount === 0) k++
    else break
  }
  // 唯一空段是 schema 'block+' 强制的占位段 —— 那才是真空文档,canonical 为 '';
  // 空文档里按 Enter 造出的多个空段是用户有意留的空行,必须走 2K+1 补偿,
  // 否则整篇空行塌缩成 '' → content 永远等于 lastSavedContent → 不 dirty。
  if (k === doc.childCount && k <= 1) return ''
  let leadK = 0
  if (k < doc.childCount) {
    for (let i = 0; i < doc.childCount; i++) {
      const c = doc.child(i)
      if (c.type.name === 'paragraph' && c.childCount === 0) leadK++
      else break
    }
  }
  const normalized = leadK > 0
    ? '\n'.repeat(leadK) + body.replace(/^\n+/, '')
    : body
  return normalized.replace(/\n*$/, '') + (k > 0 ? '\n'.repeat(2 * k + 1) : '\n')
}

export function toMarkdown(doc: PMNode): string {
  const tree: Root = {
    type: 'root',
    children: pmBlocksToMdast(doc),
  }
  let out = (stringifyImpl ? stringifyImpl(tree) : "")
  // 把 text 值中的 \u0001 占位符替换回 \\（markdown 转义反斜杠）。
  // 见 spanToLeaf 注释：绕过 escapeBackslashes 的 round-trip bug。
  out = out.replace(/\u0001/g, '\\\\')
  return finalizeMarkdown(doc, out)
}

function pmBlocksToMdast(parent: PMNode): RootContent[] {
  const out: RootContent[] = []
  parent.forEach(child => {
    const node = pmBlockToMdast(child)
    if (node) out.push(node)
  })
  return out
}

function pmBlockToMdast(node: PMNode): RootContent | null {
  switch (node.type.name) {
    case 'paragraph':
      if (node.childCount === 0) {
        return { type: 'paragraph', children: [{ type: 'text', value: '' }] }
      }
      // 单个 htmlSource image 独占段落 → 序列化为 html 块节点(非 paragraph),
      // remark-stringify 原样输出 `<img ...>`,round-trip 回 html_block → image。
      // 不规范化为 `![]()` —— HTML 图片保持 HTML 形态。
      if (node.childCount === 1 && node.firstChild!.type.name === 'image'
        && node.firstChild!.attrs.htmlSource) {
        return { type: 'html', value: serializeHtmlImageSource({
          src: node.firstChild!.attrs.src as string,
          alt: node.firstChild!.attrs.alt as string,
          title: node.firstChild!.attrs.title as string,
          extraAttrs: (node.firstChild!.attrs.htmlAttrs as Record<string, string>) || {},
        }) }
      }
      return { type: 'paragraph', children: pmInlineToMdast(node) }

    case 'heading':
      return {
        type: 'heading',
        depth: node.attrs.level as 1 | 2 | 3 | 4 | 5 | 6,
        children: pmInlineToMdast(node) as PhrasingContent[],
      }

    case 'blockquote':
      return {
        type: 'blockquote',
        children: pmBlocksToMdast(node) as (BlockContent | DefinitionContent)[],
      }

    case 'alert': {
      const variant = String(node.attrs.variant ?? 'note').toUpperCase()
      const marker = `[!${variant}]`
      const children = pmBlocksToMdast(node) as (BlockContent | DefinitionContent)[]

      // marker 用 mdast html 节点而不是 text 节点 —— mdast-util-to-markdown 对
      // phrasing 内的 `[` 默认转义(防 link reference 歧义),但 html 节点不受
      // 这条规则约束,原样写出 `[!NOTE]`。
      if (children[0]?.type === 'paragraph') {
        const first = children[0] as { type: 'paragraph'; children: PhrasingContent[] }
        first.children.unshift({ type: 'html', value: `${marker}\n` })
      }
      else {
        children.unshift({
          type: 'paragraph',
          children: [{ type: 'html', value: marker }],
        })
      }

      return {
        type: 'blockquote',
        children,
      }
    }

    case 'hr':
      return { type: 'thematicBreak' }

    case 'code_block':
      return {
        type: 'code',
        lang: (node.attrs.language as string) || null,
        value: node.textContent,
      }

case 'math_block':
// B2:content 含首尾 `$$`(独占行),剥离 $$ 并 trim 首尾换行后得纯 source。
// `$$\nx^2\n$$` → strip `$$` → `\nx^2\n` → trim → `x^2` 给 mdast math.value。
return { type: 'math', value: stripMathDelimiters(node.textContent).replace(/^\n+|\n+$/g, '') } as RootContent

    case 'html_block':
      // 原样写出 attrs.value;remark-stringify 对 mdast html 节点不做 escape
      return { type: 'html', value: node.attrs.value as string }

    case 'bullet_list':
    case 'ordered_list': {
      const isOrdered = node.type.name === 'ordered_list'
      const items: ListItem[] = []
      node.forEach(item => {
        items.push(pmListItemToMdast(item))
      })
      return {
        type: 'list',
        ordered: isOrdered,
        start: isOrdered ? (node.attrs.order as number) : null,
        spread: node.attrs.spread as boolean,
        children: items,
      }
    }

    case 'footnote_definition': {
      // identifier 从 firstChild(footnote_label 节点)读 text content,
      // 非 attrs.label(已删除)—— 与 footnote_reference 'label as text content'
      // 修复同范式。
      const label = node.firstChild?.textContent ?? ''
      return {
        type: 'footnoteDefinition',
        identifier: label,
        label,
        children: pmBlocksToMdast(node) as (BlockContent | DefinitionContent)[],
      }
    }

    case 'table':
      return pmTableToMdast(node)

    case 'frontmatter': {
      // frontmatter 节点序列回 mdast 节点,lang 属性决定种类(yaml / toml);
      // remark-frontmatter 的 stringify handler 会按节点种类包裹对应 fence
      // (`---` / `+++`) 输出。
      const lang = (node.attrs.lang as FrontmatterLang) || 'yaml'
      return { type: lang, value: node.textContent } as RootContent
    }

    case 'toc':
      // toc 节点序列化回 [TOC] 独占段落。
      // 用 html 节点而非 text 节点:remark-stringify 对 text 节点里的 `[` 会
      // 转义成 `\[`(防 link reference 歧义),html 节点不受此规则,原样输出。
      return { type: 'paragraph', children: [{ type: 'html', value: '[TOC]' }] }

    default:
      return null
  }
}

function pmListItemToMdast(item: PMNode): ListItem {
  return {
    type: 'listItem',
    spread: item.attrs.spread as boolean,
    checked: item.attrs.checked as boolean | null,
    children: pmBlocksToMdast(item) as ListItem['children'],
  }
}

function pmTableToMdast(table: PMNode): Table {
  const rows: Table['children'] = []
  const align: Table['align'] = []
  let alignReady = false

  table.forEach(row => {
    const cells: PhrasingContent[][] = []
    row.forEach(cell => {
      // cell 内容固定为单 paragraph
      const para = cell.firstChild
      const inline = para ? pmInlineToMdast(para) : []
      cells.push(inline as PhrasingContent[])
      if (!alignReady) {
        // mdast align:null = 未指定;'left'/'right'/'center' = 显式
        // 我们 schema 里 alignment 默认 'left',但这是 PM 内部默认
        // 不代表 markdown 源码里写了 `:-`。源码里 `| - |` parse 出来是 null,
        // 我们 schema 没法区分"用户写了 :-"和"未指定",这里统一回 null
        // 避免 round-trip 把 `| - |` 变成 `| :- |`。
        const a = cell.attrs.alignment as string | undefined
        align.push(a === 'center' ? 'center' : a === 'right' ? 'right' : null)
      }
    })
    alignReady = true
    rows.push({
      type: 'tableRow',
      children: cells.map(c => ({ type: 'tableCell', children: c })),
    })
  })

  return {
    type: 'table',
    align,
    children: rows,
  }
}

/**
 * 序列化单个表格行节点（复用主 processor 的 tableCell 转义与全部行内 handler）。
 * 依赖 remarkGfm 的 tablePipeAlign: false，输出与整表序列化单行字节一致且不跨行补空格。
 */
export function serializeTableRow(row: PMNode): string {
  const cells: PhrasingContent[][] = []
  row.forEach(cell => {
    const para = cell.firstChild
    cells.push((para ? pmInlineToMdast(para) : []) as PhrasingContent[])
  })
  const tree: Root = {
    type: 'root',
    children: [{
      type: 'table',
      align: [],
      children: [{
        type: 'tableRow',
        children: cells.map(c => ({ type: 'tableCell', children: c })),
      }],
    }],
  }
  const out = (stringifyImpl ? stringifyImpl(tree) : "").replace(/\u0001/g, '\\\\')
  const nl = out.indexOf('\n')
  return nl >= 0 ? out.slice(0, nl) : out
}

// ============================================================
//  PM 行内 → mdast(text + marks → emphasis/strong/.../inlineCode 树)
// ============================================================

// B1:math_inline content 含 `$` 分隔符,序列化时剥离首尾连续 $ 得纯 source。
// `$x^2$` → `x^2`、`$$x^2$$` → `x^2`。mathInlineUnwrapPlugin 保证进来的 content
// 必匹配 `$...$`,此处兜底处理边缘(剥完为空返回空串)。
function stripMathDelimiters(s: string): string {
  return s.replace(/^\$+/, '').replace(/\$+$/, '')
}

// PM 行内子节点扁平化描述 —— pmInlineToMdast 第一步产出,processSpans 消费。
type InlineSpan =
  | { kind: 'text'; marks: ReadonlyArray<{ name: string; attrs: Record<string, unknown> }>; value: string }
  | { kind: 'image'; marks: never[]; src: string; alt: string; title: string }
  | { kind: 'break'; marks: never[]; hard: boolean }
  | { kind: 'inlineMath'; marks: never[]; value: string; delimiterCount: number }
  | { kind: 'footnoteRef'; marks: never[]; label: string }
  | { kind: 'htmlInline'; marks: never[]; value: string }
  | { kind: 'emoji'; marks: never[]; shortcode: string }

function pmInlineToMdast(parent: PMNode): PhrasingContent[] {
  // 第一步:把每个 PM 子节点扁平化成 InlineSpan
  const spans: InlineSpan[] = []
  parent.forEach(child => {
    const name = child.type.name
    const markList = child.marks.map(m => ({ name: m.type.name, attrs: m.attrs as Record<string, unknown> }))
    if (name === 'text') {
      spans.push({ kind: 'text', marks: markList, value: child.text ?? '' })
    }
    else if (name === 'image') {
      if (child.attrs.htmlSource) {
        // htmlSource image 在内联位置(非独占段落)→ 序列化为 inline html,
        // 保持 `<img>` 形态而非 `![]()`。独占段落在 pmBlockToMdast 已拦截为 html 块。
        spans.push({
          kind: 'htmlInline', marks: [],
          value: serializeHtmlImageSource({
            src: child.attrs.src as string,
            alt: child.attrs.alt as string,
            title: child.attrs.title as string,
            extraAttrs: (child.attrs.htmlAttrs as Record<string, string>) || {},
          }),
        })
      } else {
        spans.push({
          kind: 'image', marks: [],
          src: child.attrs.src as string,
          alt: child.attrs.alt as string,
          title: child.attrs.title as string,
        })
      }
    }
    else if (name === 'hardbreak') {
      // hard=true(来自 mdast break,即 `  \n` / `\\\n`)→ 序列化为 mdast break
      // hard=false(来自 text \n soft break)→ 序列化为 text \n
      spans.push({ kind: 'break', marks: [], hard: !!child.attrs.hard })
    }
    else if (name === 'math_inline') {
      // B1:content 含 `$`,序列化时剥离首尾 $ 得纯 source 给 mdast inlineMath.value
      // delimiterCount(2026-07-01):从 content 首尾 $ 数量判断,保留 `$$x$$` 双 $ 信息,
      // 避免 toMarkdown 把双 $ 降级成单 $。
      const text = child.textContent
      const openCount = (text.match(/^\$+/)?.[0] ?? '').length
      const closeCount = (text.match(/\$+$/)?.[0] ?? '').length
      const dc = Math.min(openCount, closeCount) || 1
      spans.push({ kind: 'inlineMath', marks: [], value: stripMathDelimiters(text), delimiterCount: dc })
    }
    else if (name === 'footnote_reference') {
      // label 从 text content 读(非 attrs.label)—— schema 里 footnote_reference
      // 是 content:'text*' 的非 atom inline 节点
      spans.push({ kind: 'footnoteRef', marks: [], label: child.textContent || '' })
    }
    else if (name === 'html_inline') {
      // atom 节点:marks 字段在 dispatch 时也硬编码为 []，与 image 一致
      spans.push({ kind: 'htmlInline', marks: [], value: child.attrs.value as string })
    }
    else if (name === 'emoji') {
      // emoji atom 节点:shortcode 在 attrs,序列化时输出 `:shortcode:`
      spans.push({ kind: 'emoji', marks: [], shortcode: child.attrs.shortcode as string })
    }
    // fold_placeholder:视觉节点,不序列化到 markdown(折叠态占位符)
  })

  // 第二步:按连续共享的外层 mark 构建容器树(见 processSpans)。
  return processSpans(spans)
}

// ============================================================
//  行内 mark → mdast 容器树
// ============================================================

// 容器 mark 的固定嵌套顺序(外 → 内)。PM 的 marks 是无序集合,mdast 容器有
// 先后,序列化必须选定一个稳定顺序;与 markSourceEdit 的 OPEN_ORDER 对齐。
// code 不在此列 —— inlineCode 是叶子节点,由 spanToLeaf 把 text 变成它,
// 其余 mark 照常包在外面(`**a `b` c**` 里的 `b` 仍属于 strong)。
//
// underline / highlight / sup / sub 没有 GFM 原生 mdast 容器,用 html 边界节点
// 输出(与 stringify handlers 同款),所以也纳入同一套 stack。
const CONTAINER_MARK_ORDER = [
  'underline', 'highlight', 'superscript', 'subscript',
  'link', 'strong', 'emphasis', 'strike_through',
] as const

type ContainerMarkName = typeof CONTAINER_MARK_ORDER[number]
type SpanMark = ReadonlyArray<{ name: string, attrs: Record<string, unknown> }>

interface ContainerMark {
  name: ContainerMarkName
  marker?: string
  href?: string
  title?: string | null
}

interface MarkedLeaf {
  leaf: PhrasingContent
  /** 外 → 内的容器 mark 栈 */
  stack: ContainerMark[]
}

function markFromSpan(name: ContainerMarkName, marks: SpanMark): ContainerMark | null {
  const m = marks.find(x => x.name === name)
  if (!m) return null
  if (name === 'link') {
    return {
      name,
      href: m.attrs.href as string,
      title: (m.attrs.title as string | null) ?? null,
    }
  }
  if (name === 'strong' || name === 'emphasis') {
    return { name, marker: (m.attrs.marker as string) || '*' }
  }
  return { name }
}

function sameMark(a: ContainerMark | undefined, b: ContainerMark): boolean {
  if (!a || a.name !== b.name) return false
  if (b.name === 'link') return a.href === b.href && a.title === b.title
  if (b.name === 'strong' || b.name === 'emphasis') return a.marker === b.marker
  return true
}

function htmlNode(value: string): PhrasingContent {
  return { type: 'html', value } as PhrasingContent
}

/** 单个 span → 叶子 mdast 节点。code mark 把 text 变成 inlineCode 叶子。 */
function spanToLeaf(span: InlineSpan): PhrasingContent {
  switch (span.kind) {
    case 'text':
      if (span.marks.some(m => m.name === 'code')) {
        return { type: 'inlineCode', value: span.value }
      }
      // char_ref mark 的 text 节点只含实体解码字符 —— 原样写回实体字面量。
      // segments 与文本对不上(用户在 mark 内编辑过)时退回普通 text,不写坏源码。
      {
        const refMark = span.marks.find(m => m.name === CHAR_REF_MARK)
        const segments = refMark?.attrs.segments as CharRefSegment[] | undefined
        if (Array.isArray(segments) && segments.length
          && segments.map(s => s.text).join('') === span.value) {
          return { type: 'charRef', value: segments.map(s => s.raw).join('') } as unknown as PhrasingContent
        }
      }
      // escape mark 的 text 节点存转义后的字符 —— 原样写回 `\<char>`,不走 state.safe。
      if (span.marks.some(m => m.name === ESCAPE_MARK)) {
        return { type: 'escapedChar', value: expandEscapedText(span.value) } as unknown as PhrasingContent
      }
      // \ → \u0001 占位符,让 state.safe 不处理 \ 的转义(上游 escapeBackslashes
      // 对连续 \\ 的转义规则 N→(N+1) 与 remark-parse 的 N→ceil(N/2) 不对称,
      // 导致 round-trip 不 idempotent)。toMarkdown 输出后替换回 \\。
      return { type: 'text', value: span.value.replace(/\\/g, '\u0001') }

    case 'image':
      return {
        type: 'image',
        url: span.src,
        alt: span.alt || null,
        title: span.title || null,
      }

    case 'break':
      // hard break → mdast break(`\\\n`);soft break → 裸 \n
      return span.hard ? { type: 'break' } : { type: 'text', value: '\n' }

    case 'inlineMath':
      return {
        type: 'inlineMath',
        value: span.value,
        delimiterCount: span.delimiterCount,
      } as PhrasingContent

    case 'footnoteRef':
      return {
        type: 'footnoteReference',
        identifier: span.label,
        label: span.label,
      }

    case 'htmlInline':
      return htmlNode(span.value)

    case 'emoji':
      return htmlNode(`:${span.shortcode}:`)
  }
}

function wrapMark(mark: ContainerMark, children: PhrasingContent[]): PhrasingContent[] {
  switch (mark.name) {
    case 'link':
      return [{
        type: 'link',
        url: mark.href as string,
        title: mark.title ?? null,
        children,
      } as PhrasingContent]
    case 'strong':
      return [{ type: 'strong', children, _marker: mark.marker } as PhrasingContent & { _marker: string }]
    case 'emphasis':
      return [{ type: 'emphasis', children, _marker: mark.marker } as PhrasingContent & { _marker: string }]
    case 'strike_through':
      return [{ type: 'delete', children } as PhrasingContent]
    // 自定义 mark 没有 GFM 原生 mdast 节点 —— html 节点原样输出,不受 safe() 转义。
    case 'underline':
      return [htmlNode('<u>'), ...children, htmlNode('</u>')]
    case 'highlight':
      return [htmlNode('=='), ...children, htmlNode('==')]
    case 'superscript':
      return [htmlNode('^'), ...children, htmlNode('^')]
    case 'subscript':
      return [htmlNode('~'), ...children, htmlNode('~')]
  }
}

/**
 * 按「连续共享的外层 mark」把叶子分组包成容器树。
 *
 * 逐 span 独立包裹会把 `**a `b` c**` 切成 `**a** `b` **c**`,canonical
 * round-trip 据此静默改写用户源码(打开文件即变、保存后写盘也是改后串)。
 * 把共享前缀提到外层后,inlineCode / delete / link 都留在同一个容器内,
 * 分隔符只在整段两端各出现一次。
 *
 * 已知限制:atom 节点(image / math_inline / footnoteRef / hardbreak)在 schema
 * 里 marks 为空,跨 atom 的外层 mark 信息已丢失,这里无法还原。
 */
function buildMarkTree(leaves: MarkedLeaf[]): PhrasingContent[] {
  const out: PhrasingContent[] = []
  let i = 0
  while (i < leaves.length) {
    const first = leaves[i]
    const mark = first.stack[0]
    if (!mark) {
      out.push(first.leaf)
      i++
      continue
    }
    let end = i + 1
    while (end < leaves.length && sameMark(leaves[end].stack[0], mark)) end++
    const inner = leaves.slice(i, end).map(l => ({ leaf: l.leaf, stack: l.stack.slice(1) }))
    const children = buildMarkTree(inner)
    if (children.length > 0) out.push(...wrapMark(mark, children))
    i = end
  }
  return out
}

/**
 * InlineSpan[] → mdast PhrasingContent[]:每个 span 先降成叶子 + 外层 mark 栈,
 * 再交给 buildMarkTree 合并相邻的同 mark run。
 */
function processSpans(spans: InlineSpan[]): PhrasingContent[] {
  const leaves: MarkedLeaf[] = spans.map(span => {
    const marks: SpanMark = span.kind === 'text' ? span.marks : []
    return {
      leaf: spanToLeaf(span),
      stack: CONTAINER_MARK_ORDER
        .map(name => markFromSpan(name, marks))
        .filter((m): m is ContainerMark => m !== null),
    }
  })
  return buildMarkTree(leaves)
}
