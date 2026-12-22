// mdast 行内节点 / HTML 行内标签 / HTML DOM → Run[] 及代码块 shiki 高亮行。

import { get as emojiGet, has as emojiHas } from 'node-emoji'
import { footnoteSlug, slugifyHeading as headingSlug } from '@/lib/markdown/mdastUtils'
import { renderCodeBlockHtml } from '../shikiHtml'
import type { FragmentBuild } from './fragmentBuilder'
import { readElementAlign, type HtmlTextAlign } from './htmlToBlocks'
import { BOLD, run, type Block, type DecoStyle, type Run } from './layoutTypes'
import type { Tokens } from './tokens'
import type { PdfSource } from './types'
import { PX_TO_PT } from './types'

export interface BuildCtx { src: PdfSource; fb: FragmentBuild; tokens: Tokens }

export function plainText(nodes: any[]): string {
  const out: string[] = []
  for (const n of nodes ?? []) {
    if (n.type === 'text' || n.type === 'inlineCode') out.push(String(n.value ?? ''))
    else if (Array.isArray(n.children)) out.push(plainText(n.children))
  }
  return out.join('')
}

/** raw HTML → 纯文本（行内 kbd / sub / sup 等只保留文字）。 */
export function stripTags(raw: string): string {
  return raw.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
}

// ---- 自写 HTML 行内标签（kbd / mark / sub / sup / abbr / 自定义标签）--------------
//
// 编辑器 / 导出 HTML 靠 SCSS（_velo-editor kbd {…}）给这些标签上视觉；PDF 是
// Display List，没有 CSS 引擎，只能把「标签语义」翻译成显式的底衬算子。
// 这里复刻 _editor-typography.scss 里已定稿的那几条规则，并允许用户用 inline
// style / class 覆盖颜色 —— 否则自写样式在 PDF 里整块丢失。

const TAG_RE = /<([a-zA-Z][a-zA-Z0-9]*)\b([^>]*)>([\s\S]*?)<\/\1>/g
const ATTR_RE = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*"([^"]*)"/g

function parseAttrs(raw: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const m of raw.matchAll(ATTR_RE)) out[m[1].toLowerCase()] = m[2]
  return out
}

/** 用户 inline style 里的少量声明（color / border-color / background / border-radius / font-size）。 */
function parseStyleDeco(style: string): Partial<DecoStyle> {
  const d: Partial<DecoStyle> = {}
  const pick = (re: RegExp): string | undefined => re.exec(style)?.[1]?.trim()
  const borderColor = pick(/(?:^|;)\s*border-color\s*:\s*([^;]+)/i)
  const color = pick(/(?:^|;)\s*color\s*:\s*([^;]+)/i)
  if (borderColor || color) d.stroke = borderColor ?? color
  const bg = pick(/(?:^|;)\s*(?:background(?:-color)?)\s*:\s*([^;]+)/i)
  if (bg && !/^transparent$/i.test(bg)) d.fill = bg
  const br = pick(/(?:^|;)\s*border-radius\s*:\s*([\d.]+)(?:px|em|rem)?/i)
  if (br) d.radius = parseFloat(br)
  // px 按导出基准 16px 折算倍数；em/rem 直接当倍数。
  const fsPx = pick(/(?:^|;)\s*font-size\s*:\s*([\d.]+)px/i)
  const fsEm = pick(/(?:^|;)\s*font-size\s*:\s*([\d.]+)(?:em|rem)/i)
  if (fsPx) d.scale = parseFloat(fsPx) / 16
  else if (fsEm) d.scale = parseFloat(fsEm)
  return d
}

/**
 * 单个自写标签 → 底衬样式。默认值对齐 _editor-typography.scss / _editor-dark.scss：
 * kbd = 等宽 + 边框 + 加粗下沿 + 内边距；mark = 黄底；sub/sup = 缩小 + 基线偏移；
 * 自定义标签（无规则）退化为「有 inline style 才画」，避免误加装饰。
 */
function decoOf(tag: string, attrs: Record<string, string>): DecoStyle | undefined {
  const user = parseStyleDeco(attrs.style ?? '')
  switch (tag.toLowerCase()) {
    case 'kbd':
      return {
        fill: user.fill,
        fillKey: 'kbdBg',
        stroke: user.stroke,
        strokeKey: 'kbdBorder',
        strokeWidth: 0.75,
        bottomWidth: 1.5,
        radius: user.radius ?? 3,
        scale: user.scale ?? 0.85,
        padXEm: 0.5,
        padYEm: 0.15,
        marginXEm: 0.1,
      }
    case 'mark':
      return {
        fill: user.fill,
        fillKey: 'highlight',
        radius: user.radius ?? 2,
        padXEm: 0.2,
        padYEm: 0.08,
      }
    case 'sub':
    case 'sup': {
      // 纯缩放 + 基线偏移，没有底衬可画；deco 仅作「已处理」标记，
      // Painter 对无 fill/stroke 的 deco 直接跳过。
      const d: DecoStyle = { scale: user.scale ?? 0.75 }
      if (user.shiftEm !== undefined) d.shiftEm = user.shiftEm
      else d.shiftEm = tag.toLowerCase() === 'sub' ? 0.25 : -0.5
      return d
    }
    case 'abbr':
      return { dottedUnderline: true, scale: user.scale }
    default:
      // 未知标签：仅当用户给了可识别的视觉声明（底色 / 边框色 / 字号）才翻译，
      // 否则保持纯文本（与"自写样式没生效"区分开）。
      if (!user.fill && !user.stroke && user.scale === undefined) return undefined
      return {
        fill: user.fill,
        stroke: user.stroke,
        strokeWidth: user.stroke ? 1 : undefined,
        radius: user.radius ?? 3,
        scale: user.scale,
      }
  }
}

/**
 * 行内 HTML 区域 → run 序列（每个标签一个 run，带 deco）。
 *
 * remark 把 `<kbd>Mod</kbd>+<kbd>B</kbd>` 拆成 html/text/html/...，必须先合并成
 * 完整标签再处理，否则孤立开标签会丢内容（与 htmlRenderer.mergeHtmlInlineRunsMdast
 * 同一约束）。这里复用同一份标签栈状态机思路：收齐一对标签就产出。
 */
function htmlInlineRuns(nodes: any[], style: Partial<Run>): Run[] {
  // 只有真的出现过 html 节点才走标签解析；纯文本段落不要过一遍扫描。
  if (!nodes?.some((n: any) => n.type === 'html')) return []

  const out: Run[] = []
  let buf = ''
  const flushText = () => {
    if (buf) { out.push(run(buf, style)); buf = '' }
  }
  for (const n of nodes ?? []) {
    // 非 html/text 节点终止当前 HTML 区：它自己的 run 由外层 inlineRuns 生成，
    // 这里只负责把连续 html/text 拼回完整标签对。
    if (n.type !== 'html' && n.type !== 'text') { flushText(); continue }
    buf += String(n.value ?? '')
    // 保险：正常一轮必消费至少一个字符；若正则出现空匹配 / lastIndex 未推进
    // 导致 buf 不动，这里兜底退出，绝不在预览主线程里死循环。
    for (let guard = 0; guard < buf.length + 1; guard++) {
      TAG_RE.lastIndex = 0
      const m = TAG_RE.exec(buf)
      if (!m) break
      // 标签对前的裸文本（`<kbd>Mod</kbd>` 的开标签残片 / "按 "）先出栈，
      // 否则 `<span>前</span><kbd>Mod</kbd>` 里开标签残留会污染 buf。
      const head = buf.slice(0, m.index)
      if (head) { out.push(run(head, style)); }
      const tag = m[1]
      const attrs = parseAttrs(m[2])
      const text = stripTags(m[0])
      const deco = decoOf(tag, attrs)
      const isKbd = tag.toLowerCase() === 'kbd'
      out.push(run(text, {
        ...style,
        ...(isKbd ? { font: 'mono', colorKey: 'kbdInk' } : {}),
        deco: deco ?? style.deco,
      }))
      buf = buf.slice(m.index + m[0].length)
    }
  }
  flushText()
  return out
}

/** 允许 inlineRuns 覆盖的 run 字段（html 底衬 / 背景色等）。 */
export function inlineRuns(nodes: any[], style: Partial<Run>, ctx: BuildCtx): Run[] {
  const out: Run[] = []
  // 连续 html / text 节点先合并成完整标签对，再逐段产出（含底衬）；
  // 其余节点保持原 switch 语义。
  for (let i = 0; i < (nodes ?? []).length;) {
    const n = nodes[i]
    if (n?.type === 'html' || n?.type === 'text') {
      let j = i
      while (j < nodes.length && (nodes[j]?.type === 'html' || nodes[j]?.type === 'text')) j++
      const seg = nodes.slice(i, j)
      if (seg.some((s: any) => s?.type === 'html')) {
        for (const r of htmlInlineRuns(seg, style)) {
          // 外部传入的 bgKey（highlight）优先于标签自身底色
          out.push(style.bgKey ? run(r.text, { ...r, bgKey: style.bgKey }) : r)
        }
      } else {
        // 纯文本段：直接按 text 产出 run（不能返回空，否则整段文字丢失）
        for (const s of seg) out.push(run(String(s.value ?? ''), style))
      }
      i = j
      continue
    }
    switch (n.type) {
      case 'inlineCode':
        out.push(run(String(n.value ?? ''), {
          ...style,
          font: 'mono',
          scale: (style.scale ?? 1) * 0.9,
          deco: { fillKey: 'inlineBg', radius: 3, padXEm: 0.35, padYEm: 0.12, marginXEm: 0.1 },
        }))
        i++; continue
      case 'strong': out.push(...inlineRuns(n.children, { ...style, font: 'bold' }, ctx)); i++; continue
      case 'emphasis': out.push(...inlineRuns(n.children, { ...style, italic: true }, ctx)); i++; continue
      case 'delete': out.push(...inlineRuns(n.children, { ...style, strike: true }, ctx)); i++; continue
      case 'underline': out.push(...inlineRuns(n.children, { ...style, underline: true }, ctx)); i++; continue
      case 'superscript': out.push(...inlineRuns(n.children, { ...style, deco: { scale: 0.75, shiftEm: -0.5 } }, ctx)); i++; continue
      case 'subscript': out.push(...inlineRuns(n.children, { ...style, deco: { scale: 0.75, shiftEm: 0.25 } }, ctx)); i++; continue
      case 'highlight': out.push(...inlineRuns(n.children, { ...style, bgKey: 'highlight' }, ctx)); i++; continue
      case 'link': {
        // 内部锚点（#fragment）→ PDF 命名目标；外部地址 → /URI。
        // slug 与 htmlRenderer 的 walker 同源，HTML / PDF 两条导出指向同一目标。
        let url = String(n.url ?? '')
        try { url = decodeURIComponent(url) } catch { /* 原样 */ }
        let patch: Partial<Run> = { colorKey: 'link' as const }
        if (url.startsWith('#')) {
          const frag = headingSlug(url.slice(1))
          if (frag) patch = { ...patch, dest: `h-${frag}` }
        } else if (url) {
          patch = { ...patch, uri: url }
        }
        out.push(...inlineRuns(n.children, { ...style, ...patch }, ctx))
        i++; continue
      }
      case 'break': out.push(run(' ', style)); i++; continue
      case 'inlineMath': {
        const id = ctx.fb.byNode.get(n as object)
        const fr = id ? ctx.fb.fragments[id] : null
        if (fr) out.push(run('', { ...style, fragId: id, fragW: fr.w, fragH: fr.h }))
        else out.push(run(String(n.value ?? ''), { ...style, font: 'mono' }))
        i++; continue
      }
      case 'image': {
        const id = ctx.fb.byNode.get(n as object)
        const fr = id ? ctx.fb.fragments[id] : null
        if (fr) out.push(run('', { ...style, fragId: id, fragW: fr.w, fragH: fr.h }))
        else out.push(run(`[${String(n.alt ?? 'image')}]`, { ...style, colorKey: 'muted' }))
        i++; continue
      }
      case 'footnoteReference': {
        // 引用端：对齐导出 HTML 的 <sup class="footnote-ref"><a>label</a></sup> ——
        // 只有 label 本身（无方括号），主色 + 0.85em + 加粗 + 上标抬高，
        // 可跳到定义（锚点与导出 HTML 的 #velo-fn-{slug} 同源）。
        const label = String(n.identifier ?? '')
        const slug = footnoteSlug(label)
        out.push(run(label, {
          ...style,
          colorKey: 'primary',
          scale: (style.scale ?? 1) * 0.85,
          font: 'bold',
          dest: `fn-${slug}`,
          // .footnote-ref 是 inline-block + padding:0 2px —— 两侧各留 2px 空隙。
          padX: 2 * PX_TO_PT,
          deco: { shiftEm: -0.5 },
        }))
        i++; continue
      }
      case 'emoji': {
        const sc = String(n.shortcode ?? '')
        out.push(run(sc && emojiHas(sc) ? (emojiGet(sc) ?? `:${sc}:`) : `:${sc}:`, style))
        i++; continue
      }
      default:
        if (Array.isArray(n.children)) out.push(...inlineRuns(n.children, style, ctx))
        i++; continue
    }
  }
  return out
}

/** blockquote 内部递归提取分层段落，保留嵌套层级与段落换行（不再把多层引用拍扁成一行）。 */
export function collectQuoteItems(nodes: any[], depth: number, ctx: BuildCtx, style: Partial<Run>): { depth: number; runs: Run[] }[] {
  const out: { depth: number; runs: Run[] }[] = []
  for (const n of nodes ?? []) {
    if (n.type === 'blockquote') {
      out.push(...collectQuoteItems(n.children, depth + 1, ctx, style))
    } else if (n.type === 'paragraph') {
      const runs = inlineRuns(n.children, style, ctx)
      if (runs.length) out.push({ depth, runs })
    } else if (Array.isArray(n.children)) {
      const runs = flattenRuns(n.children, ctx, style)
      if (runs.length) out.push({ depth, runs })
    }
  }
  return out
}

/** blockquote / alert / footnote 内部的块 → 一整条 run 序列（嵌套展平）。 */
export function flattenRuns(nodes: any[], ctx: BuildCtx, style: Partial<Run> = {}): Run[] {
  const out: Run[] = []
  for (const n of nodes ?? []) {
    if (n.type === 'paragraph') {
      if (out.length) out.push(run(' ', style))
      out.push(...inlineRuns(n.children, style, ctx))
    } else if (Array.isArray(n.children)) {
      out.push(...flattenRuns(n.children, ctx, style))
    }
  }
  return out
}

/** shiki HTML → 带 light / dark 两套颜色的逐行 run。 */
export async function shikiLines(value: string, lang: string, src: PdfSource): Promise<Run[][]> {
  const { html } = await renderCodeBlockHtml({
    code: value, lang, lightTheme: src.lightTheme, darkTheme: src.darkTheme,
  })
  if (!html) return value.replace(/\t/g, '    ').split('\n').map(line => [run(line, { font: 'mono', scale: 0.9 })])
  const code = new DOMParser().parseFromString(html, 'text/html').querySelector('code')
  if (!code) return []
  const lines: Run[][] = [[]]
  const push = (text: string, light?: string, dark?: string) => {
    if (!text) return
    const parts = text.replace(/\t/g, '    ').split('\n')
    parts.forEach((part, i) => {
      if (i > 0) lines.push([])
      if (part) lines[lines.length - 1].push(run(part, {
        font: 'mono', scale: 0.9,
        hex: light || undefined,
        hexDark: dark || light || undefined,
      }))
    })
  }
  for (const child of Array.from(code.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) push(child.textContent ?? '')
    else if (child instanceof Element) {
      const st = child.getAttribute('style') ?? ''
      push(child.textContent ?? '',
        /--shiki-light:\s*([^;]+)/.exec(st)?.[1]?.trim(),
        /--shiki-dark:\s*([^;]+)/.exec(st)?.[1]?.trim())
    }
  }
  return lines
}

const HTML_BLOCK_TAGS = new Set([
  'div', 'center', 'section', 'header', 'footer', 'article', 'main', 'aside',
  'figure', 'figcaption', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr',
  'blockquote', 'ul', 'ol', 'li', 'details', 'summary', 'pre',
])

function trimRunsWhitespace(runs: Run[]): Run[] {
  const out = runs.slice()
  while (out.length && !out[0].fragId) {
    const t = out[0].text.replace(/^\s+/, '')
    if (!t) out.shift()
    else { out[0] = { ...out[0], text: t }; break }
  }
  while (out.length && !out[out.length - 1].fragId) {
    const last = out[out.length - 1]
    const t = last.text.replace(/\s+$/, '')
    if (!t) out.pop()
    else { out[out.length - 1] = { ...last, text: t }; break }
  }
  return out
}

function domInlineRuns(
  node: ChildNode,
  style: Partial<Run>,
  imgIds: (string | null)[],
  imgCursor: { idx: number },
  fb: FragmentBuild,
): Run[] {
  if (node.nodeType === 3) {
    const collapsed = (node.textContent ?? '').replace(/\s+/g, ' ')
    return collapsed ? [run(collapsed, style)] : []
  }
  if (node.nodeType !== 1) return []
  const el = node as HTMLElement
  const tag = el.tagName.toLowerCase()
  if (tag === 'br') return [run(' ', style)]
  if (tag === 'img') {
    const fragId = imgIds[imgCursor.idx++] ?? null
    const fr = fragId ? fb.fragments[fragId] : null
    if (fr && fragId) {
      return [run('', { ...style, fragId, fragW: fr.w, fragH: fr.h })]
    }
    const alt = el.getAttribute('alt')?.trim()
    return alt ? [run(alt, { ...style, colorKey: 'muted' })] : []
  }
  let patch: Partial<Run> = {}
  if (tag === 'strong' || tag === 'b') patch = { font: BOLD }
  else if (tag === 'em' || tag === 'i') patch = { italic: true }
  else if (tag === 'code') patch = { font: 'mono', scale: 0.9, bgKey: 'inlineBg', padX: 3 }
  else if (tag === 'del' || tag === 's' || tag === 'strike') patch = { strike: true }
  else if (tag === 'u') patch = { underline: true }
  else if (tag === 'small') patch = { scale: 0.85 }
  else if (tag === 'a') {
    let url = el.getAttribute('href')?.trim() ?? ''
    try { url = decodeURIComponent(url) } catch { /* 原样 */ }
    patch = { colorKey: 'link' as const }
    if (url.startsWith('#')) {
      const frag = headingSlug(url.slice(1))
      if (frag) patch = { ...patch, dest: `h-${frag}` }
    } else if (url) {
      patch = { ...patch, uri: url }
    }
  } else {
    const deco = decoOf(tag, { style: el.getAttribute('style') ?? '' })
    if (deco) patch = { deco }
  }
  const merged = { ...style, ...patch }
  const out: Run[] = []
  for (const child of Array.from(el.childNodes)) {
    out.push(...domInlineRuns(child, merged, imgIds, imgCursor, fb))
  }
  return out
}

export function convertHtmlDomToBlocks(
  root: HTMLElement,
  imgIds: (string | null)[],
  fb: FragmentBuild,
  blocks: Block[],
): void {
  const imgCursor = { idx: 0 }

  const walkContainer = (
    container: HTMLElement,
    targetBlocks: Block[],
    inheritedAlign?: HtmlTextAlign,
    skipFirstSummary = false,
  ): void => {
    const align = readElementAlign(container, inheritedAlign)
    let inlineBuf: Run[] = []
    let skippedSummary = !skipFirstSummary
    const flushInline = () => {
      const cleaned = trimRunsWhitespace(inlineBuf)
      inlineBuf = []
      if (cleaned.length) {
        targetBlocks.push({ kind: 'para', runs: cleaned, ...(align ? { textAlign: align } : {}) })
      }
    }

    for (const child of Array.from(container.childNodes)) {
      if (child.nodeType === 1) {
        const el = child as HTMLElement
        const tag = el.tagName.toLowerCase()
        if (HTML_BLOCK_TAGS.has(tag)) {
          flushInline()
          const childAlign = readElementAlign(el, align)
          if (tag === 'summary' && !skippedSummary) {
            skippedSummary = true
            continue
          }
          if (/^h[1-6]$/.test(tag)) {
            const level = Number(tag[1])
            const baseStyle: Partial<Run> = { font: BOLD, colorKey: level <= 5 ? 'primary' : 'ink' }
            const runs = trimRunsWhitespace(
              Array.from(el.childNodes).flatMap(c => domInlineRuns(c, baseStyle, imgIds, imgCursor, fb)),
            )
            const text = runs.map(r => r.text).join('').trim()
            const anchor = headingSlug(text) ? `h-${headingSlug(text)}` : ''
            if (runs.length) {
              targetBlocks.push({ kind: 'heading', level, anchor, runs, ...(childAlign ? { textAlign: childAlign } : {}) })
            }
          } else if (tag === 'p') {
            const runs = trimRunsWhitespace(
              Array.from(el.childNodes).flatMap(c => domInlineRuns(c, {}, imgIds, imgCursor, fb)),
            )
            if (runs.length) {
              targetBlocks.push({ kind: 'para', runs, ...(childAlign ? { textAlign: childAlign } : {}) })
            }
          } else if (tag === 'hr') {
            targetBlocks.push({ kind: 'hr' })
          } else if (tag === 'blockquote') {
            const runs = trimRunsWhitespace(
              Array.from(el.childNodes).flatMap(c => domInlineRuns(c, { colorKey: 'muted' }, imgIds, imgCursor, fb)),
            )
            if (runs.length) targetBlocks.push({ kind: 'quote', runs })
          } else if (tag === 'ul' || tag === 'ol') {
            const ordered = tag === 'ol'
            let ordinal = Number(el.getAttribute('start') ?? 1) || 1
            for (const li of Array.from(el.children)) {
              if (li.tagName.toLowerCase() !== 'li') continue
              const runs = trimRunsWhitespace(
                Array.from(li.childNodes).flatMap(c => domInlineRuns(c, {}, imgIds, imgCursor, fb)),
              )
              if (runs.length) {
                targetBlocks.push({ kind: 'listItem', depth: 0, markerDepth: 0, ordered, ordinal: ordinal++, runs })
              }
            }
          } else if (tag === 'details') {
            const summaryEl = Array.from(el.children).find(c => c.tagName.toLowerCase() === 'summary')
            const summary = (summaryEl?.textContent ?? '').replace(/\s+/g, ' ').trim() || 'Details'
            const detailsBody: Block[] = []
            walkContainer(el, detailsBody, childAlign, Boolean(summaryEl))
            targetBlocks.push({ kind: 'details', summary, detailsBody })
          } else if (tag === 'summary') {
            const summary = (el.textContent ?? '').replace(/\s+/g, ' ').trim() || 'Details'
            targetBlocks.push({ kind: 'details', summary })
          } else if (tag === 'pre') {
            const rawCode = (el.textContent ?? '').replace(/^\n/, '').replace(/\n$/, '')
            const codeLines = rawCode.replace(/\t/g, '    ').split('\n').map(line => [run(line, { font: 'mono', scale: 0.9 })])
            targetBlocks.push({ kind: 'code', codeLines })
          } else {
            walkContainer(el, targetBlocks, childAlign)
          }
          continue
        }
      }
      inlineBuf.push(...domInlineRuns(child, {}, imgIds, imgCursor, fb))
    }
    flushInline()
  }

  walkContainer(root, blocks, undefined)
}
