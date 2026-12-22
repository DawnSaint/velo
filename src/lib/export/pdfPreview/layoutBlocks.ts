// mdast → 块级 IR（BlockIR）。只跑一次，与实时版式参数无关。

import type { Root } from 'mdast'
import { parseHtmlImageSource } from '@/lib/markdown/imageSource'
import { footnoteSlug, isEmptyBrPlaceholder, isTocParagraph, slugifyHeading as headingSlug } from '@/lib/markdown/mdastUtils'
import type { FragmentBuild } from './fragmentBuilder'
import { parseNativeHtmlDoc } from './htmlToBlocks'
import {
  collectQuoteItems, convertHtmlDomToBlocks, flattenRuns, inlineRuns,
  plainText, shikiLines, stripTags, type BuildCtx,
} from './layoutInline'
import { run, type Block, type BlockIR, type Run } from './layoutTypes'
import { ALERT_LABELS, tokensOf } from './tokens'
import type { PdfSource } from './types'
import { DEFAULT_PDF_LAYOUT_OPTIONS } from './types'

// 标签底衬颜色 / 边框色只依赖版式主题（亮 / 暗），与边距、字号无关，
// 所以 IR 构建时用默认 options 取一次即可 —— relayout 只做几何变换。
export async function buildBlocks(tree: Root, src: PdfSource, fb: FragmentBuild): Promise<BlockIR> {
  const ctx: BuildCtx = { src, fb, tokens: tokensOf({ ...DEFAULT_PDF_LAYOUT_OPTIONS }) }
  const blocks: Block[] = []
  const headings: { level: number; text: string; anchor: string }[] = []

  const walkList = (node: any, depth: number, olDepth = 0, ulDepth = 0) => {
    const ordered = !!node.ordered
    const markerDepth = ordered ? olDepth : ulDepth
    let ordinal = node.start ?? 1
    for (const item of node.children ?? []) {
      const first = (item.children ?? [])[0]
      const hasFirstPara = first?.type === 'paragraph'
      blocks.push({
        kind: 'listItem',
        runs: hasFirstPara ? inlineRuns(first.children, {}, ctx) : [],
        depth, markerDepth, ordered,
        ordinal: ordered ? ordinal++ : undefined,
        checked: item.checked ?? null,
      })
      for (const child of (item.children ?? []).slice(hasFirstPara ? 1 : 0)) {
        if (child.type === 'list') walkList(child, depth + 1, ordered ? olDepth + 1 : olDepth, ordered ? ulDepth : ulDepth + 1)
        else if (child.type === 'blockquote') blocks.push({ kind: 'quote', runs: flattenRuns(child.children, ctx, { colorKey: 'muted' }), depth: depth + 1 })
        else if (child.type === 'paragraph') blocks.push({ kind: 'para', runs: inlineRuns(child.children, {}, ctx), depth: depth + 1 })
        else void walkNode(child)
      }
    }
  }

  const walkNode = async (node: any): Promise<void> => {
    switch (node.type) {
      case 'paragraph': {
        if (isTocParagraph(node)) {
          blocks.push({ kind: 'toc' }); break
        }
        const kids = node.children ?? []
        if (isEmptyBrPlaceholder(node)) {
          blocks.push({ kind: 'para', runs: [] }); break
        }
        if (kids.length === 1 && kids[0].type === 'image') {
          const id = fb.byNode.get(kids[0] as object)
          if (id) { blocks.push({ kind: 'fragment', fragId: id, fragMode: 'image' }); break }
        }
        if (kids.length === 1 && kids[0].type === 'html' && parseHtmlImageSource(String(kids[0].value ?? '')) !== null) {
          const imgIds = fb.htmlImages?.get(kids[0] as object) ?? []
          if (imgIds[0]) { blocks.push({ kind: 'fragment', fragId: imgIds[0], fragMode: 'image' }); break }
        }
        const runs = inlineRuns(kids, {}, ctx)
        if (runs.length) blocks.push({ kind: 'para', runs })
        break
      }
      case 'heading': {
        const level = Math.min(Math.max(node.depth ?? 1, 1), 6)
        const text = plainText(node.children)
        const anchor = headingSlug(text) ? `h-${headingSlug(text)}` : ''
        headings.push({ level, text, anchor })
        blocks.push({ kind: 'heading', level, runs: inlineRuns(node.children, { font: 'bold' }, ctx), anchor })
        break
      }
      case 'code': {
        const lang = String(node.lang ?? '').toLowerCase()
        if (lang === 'mermaid') {
          const id = fb.byNode.get(node as object)
          if (id) blocks.push({ kind: 'fragment', fragId: id, fragMode: 'mermaid' })
          else blocks.push({ kind: 'para', runs: [run(String(node.value ?? ''), { font: 'mono', scale: 0.86 })] })
        } else {
          blocks.push({ kind: 'code', codeLines: await shikiLines(String(node.value ?? ''), lang, src) })
        }
        break
      }
      case 'math': {
        const id = fb.byNode.get(node as object)
        if (id) blocks.push({ kind: 'fragment', fragId: id, fragMode: 'math' })
        break
      }
      case 'blockquote': blocks.push({ kind: 'quote', quoteItems: collectQuoteItems(node.children, 1, ctx, { colorKey: 'muted' }) }); break
      case 'alert': {
        const variant = String(node.variant ?? 'note').toLowerCase()
        const label = ALERT_LABELS[variant] ?? (variant ? variant[0].toUpperCase() + variant.slice(1) : 'Note')
        blocks.push({ kind: 'quote', variant, label, runs: flattenRuns(node.children, ctx) })
        break
      }
      case 'list': walkList(node, 0); break
      case 'table': {
        const rows: Run[][][] = (node.children ?? []).map((row: any) =>
          (row.children ?? []).map((cell: any) => inlineRuns(cell.children, {}, ctx)))
        blocks.push({ kind: 'table', rows, align: node.align ?? [] })
        break
      }
      case 'thematicBreak': blocks.push({ kind: 'hr' }); break
      case 'html': {
        const raw = String(node.value ?? '').trim()
        // remarkPreserveEmptyLine 在多空行处注入独立 `<br />` 占位（主编辑器转为空 <p>），
        // 保留为空段落以对齐主编辑器的垂直留白；不能落入 parseNativeHtmlDoc 被 trim 丢弃。
        if (/^<br\s*\/?>$/i.test(raw)) {
          blocks.push({ kind: 'para', runs: [] })
          break
        }
        if (/^<\/details>$/i.test(raw)) break
        const nativeBody = parseNativeHtmlDoc(raw)
        if (nativeBody) {
          const imgIds = fb.htmlImages?.get(node as object) ?? []
          // 独立 `<img ...>` 与 Markdown 图片一致走居中 fragment（按 zoom/width/height 与版心自适应缩放）
          if (parseHtmlImageSource(raw) !== null && imgIds[0]) {
            blocks.push({ kind: 'fragment', fragId: imgIds[0], fragMode: 'image' })
            break
          }
          convertHtmlDomToBlocks(nativeBody, imgIds, fb, blocks)
          break
        }
        const id = fb.byNode.get(node as object)
        if (id) blocks.push({ kind: 'fragment', fragId: id, fragMode: 'html' })
        else {
          const t = stripTags(raw)
          if (t.trim()) blocks.push({ kind: 'para', runs: [run(t, { colorKey: 'muted' })] })
        }
        break
      }
      case 'footnoteDefinition': {
        const label = String(node.identifier ?? '')
        // 描述用正文字号（webview 的 .footnote-content 不缩放），
        // 颜色是正文色 0.6 透明 → tokens.footnoteInk 已预混。
        blocks.push({ kind: 'footnote', label, anchor: `fn-${footnoteSlug(label)}`,
          runs: flattenRuns(node.children, ctx, { colorKey: 'footnoteInk' }) })
        break
      }
      case 'definition': case 'yaml': case 'toml': break
      default:
        if (Array.isArray(node.children)) for (const c of node.children) await walkNode(c)
        break
    }
  }

  for (const node of tree.children as any[]) await walkNode(node)
  return { blocks, headings }
}
