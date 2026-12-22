// PDF Display List 绘制器：分页、命名目标、链接合并、双遍底衬/前景绘制与页眉页脚。

import { runColor, SANS, type Line, type Piece, type Run } from './layoutTypes'
import { decoOp } from './layoutWrap'
import { encodeMixed, layoutGeometry, measureMixed, type Tokens } from './tokens'
import type { DisplayOp, LinkOp, PdfDestinations, PdfLayoutOptions, PdfPage, RichFragment, TextOp } from './types'

export interface DrawOpts {
  bg?: string
  /** 覆盖行高（pt）；不传则按字号推 */
  lh?: number
  /** 影响基线位置的名义字号 */
  size?: number
  /** 同一行前置片段（列表 marker），绝对 x */
  prefix?: { pieces: Piece[]; x: number }
  /** 已由调用方 ensure 过整块高度，跳过逐行分页检查 */
  skipEnsure?: boolean
}

export class Painter {
  pages: PdfPage[] = []
  cur: PdfPage = { ops: [] }
  y = 0
  /** 命名目标：锚点名 → 页码 + 页内落点 */
  dests: PdfDestinations = {}
  constructor(
    readonly geo: ReturnType<typeof layoutGeometry>,
    readonly t: Tokens,
    readonly opts: PdfLayoutOptions,
    readonly frags: Record<string, RichFragment>,
  ) { this.y = geo.marginTop }

  bottom(): number { return this.geo.pageHeight - this.geo.marginBottom }

  contentH(): number { return this.bottom() - this.geo.marginTop }

  newPage(): void { this.pages.push(this.cur); this.cur = { ops: [] }; this.y = this.geo.marginTop }

  ensure(h: number): void {
    if (this.y + h > this.bottom() && this.cur.ops.length > 0) this.newPage()
  }

  /** 注册命名目标；重名只记第一次（PDF 名称必须唯一）。 */
  addDest(name: string, x: number, y: number): void {
    if (!name || this.dests[name]) return
    // 页索引在 finish() 统一 +1（此刻 cur 还没入 pages）。
    this.dests[name] = { page: this.pages.length + 1, x, y }
  }

  /**
   * 把某个 run 在本页的可见矩形并入 LinkOp。同一 (dest|uri) 连续出现时
   * 合并到同一条注解，避免跨行链接炸成几十条 Annot。
   */
  private addLink(kind: 'dest' | 'uri', key: string, x: number, y: number, w: number, h: number): void {
    const ops = this.cur.ops
    for (let i = ops.length - 1; i >= 0; i--) {
      const op = ops[i]
      if (op.op !== 'link') continue
      const same = kind === 'dest' ? (op.dest === key && !op.uri) : (op.uri === key && !op.dest)
      if (!same) break // 只跟「紧邻」的同类合并，跨内容的不并
      op.rects.push({ x, y, w, h })
      return
    }
    const link: LinkOp = kind === 'dest'
      ? { op: 'link', dest: key, rects: [{ x, y, w, h }] }
      : { op: 'link', uri: key, rects: [{ x, y, w, h }] }
    ops.push(link)
  }

  text(x: number, baseline: number, text: string, r: Run, size: number): void {
    const color = runColor(r, this.t, this.opts.dark)
    const startX = x
    let spanUnits = 0
    for (const g of encodeMixed(text, r.font)) {
      const op: TextOp = {
        op: 'text', x, y: baseline, size, color, font: g.font, gids: g.gids,
        ...(g.kerns ? { kerns: g.kerns } : {}),
        ...(r.italic ? { italic: true } : {}),
        text: g.text,
      }
      this.cur.ops.push(op)
      x += g.units / 1000 * size
      spanUnits += g.units
    }
    if ((r.dest || r.uri) && spanUnits > 0) {
      // 热区按整段文字的外接盒估：上探到 0.82em、下探到 0.35em，覆盖上下标。
      const w = spanUnits / 1000 * size
      const top = baseline - size * 1.05
      const h = size * 1.4
      if (r.dest) this.addLink('dest', r.dest, startX, top, w, h)
      else if (r.uri) this.addLink('uri', r.uri, startX, top, w, h)
    }
  }

  drawLine(line: Line, x0: number, base: number, o: DrawOpts = {}): number {
    const size = o.size ?? base
    const h = o.lh ?? Math.max(size * 1.4, line.fragH)
    if (!o.skipEnsure) this.ensure(h)
    const top = this.y
    const baseline = top + size * 0.82 + (h - size) / 2
    if (o.bg) {
      const w = Math.max(0, this.geo.pageWidth - this.geo.marginRight - x0) + 8
      this.cur.ops.push({ op: 'rect', x: x0 - 4, y: top, w, h, fill: o.bg })
    }
    if (o.prefix) {
      let px = o.prefix.x
      for (const p of o.prefix.pieces) {
        if (!p.frag) {
          const pSize = base * p.run.scale * (p.run.deco?.scale ?? 1)
          const shift = p.run.deco?.shiftEm ?? 0
          this.text(px + (p.padX ?? 0), baseline + shift * pSize, p.text, p.run, pSize)
        }
        px += p.w
      }
    }
    // 两遍绘制：先画整行所有片段的底色/底衬（bgKey / deco），再画前景文字/片段，
    // 避免相邻片段的扩展背景矩形盖住前一片段末字；同 run 连续片段合并成一整块底衬。
    let bgX = x0
    for (let i = 0; i < line.pieces.length; i++) {
      const p = line.pieces[i]
      if (!p.frag) {
        const pSize = base * p.run.scale * (p.run.deco?.scale ?? 1)
        const padL = p.padX ?? 0
        const padR = p.padR ?? 0
        const textW = p.w - padL - padR
        if (p.run.bgKey) {
          this.cur.ops.push({ op: 'rect', x: bgX + padL - 1, y: baseline - pSize * 1.02, w: textW + 2, h: pSize * 1.3, fill: this.t[p.run.bgKey] ?? this.t.inlineBg })
        }
        const shift = p.run.deco?.shiftEm ?? 0
        if (p.run.deco && (p.run.deco.fill || p.run.deco.fillKey || p.run.deco.stroke || p.run.deco.strokeKey)) {
          let spanW = p.w
          let lastPadR = padR
          while (i + 1 < line.pieces.length && !line.pieces[i + 1].frag && line.pieces[i + 1].run === p.run) {
            i++
            spanW += line.pieces[i].w
            lastPadR = line.pieces[i].padR ?? 0
          }
          const groupTextW = spanW - padL - lastPadR
          this.cur.ops.push(decoOp(bgX + padL, baseline, groupTextW, pSize, p.run.deco, this.t, shift))
          bgX += spanW
          continue
        }
      }
      bgX += p.w
    }
    let x = x0
    for (const p of line.pieces) {
      const pSize = base * p.run.scale * (p.run.deco?.scale ?? 1)
      if (p.frag && p.run.fragId) {
        // 行内片段按行盒垂直居中，而不是用 basline * 0.82 硬推 ——
        // 公式的视觉盒含上下标 / 分母，按基线推算会把顶部顶出裁切区。
        const fy = top + (h - p.h) / 2
        this.cur.ops.push({ op: 'fragment', id: p.run.fragId, x, y: fy, w: p.w, h: p.h })
        if (p.run.dest) this.addLink('dest', p.run.dest, x, fy, p.w, p.h)
        else if (p.run.uri) this.addLink('uri', p.run.uri, x, fy, p.w, p.h)
        x += p.w
        continue
      }
      // run 级内边距：文字从 padL 起画，总宽已含左右 pad。
      const padL = p.padX ?? 0
      const padR = p.padR ?? 0
      const textW = p.w - padL - padR
      const shift = p.run.deco?.shiftEm ?? 0
      this.text(x + padL, baseline + shift * pSize, p.text, p.run, pSize)
      if (p.run.strike) {
        this.cur.ops.push({ op: 'line', x1: x + padL, y1: baseline - pSize * 0.3, x2: x + padL + textW, y2: baseline - pSize * 0.3, color: runColor(p.run, this.t, this.opts.dark), width: 0.6 })
      }
      if (p.run.underline) {
        this.cur.ops.push({ op: 'line', x1: x + padL, y1: baseline + pSize * 0.16, x2: x + padL + textW, y2: baseline + pSize * 0.16, color: runColor(p.run, this.t, this.opts.dark), width: 0.65 })
      }
      if (p.run.deco?.dottedUnderline) {
        this.cur.ops.push({ op: 'line', x1: x + padL, y1: baseline + pSize * 0.16, x2: x + padL + textW, y2: baseline + pSize * 0.16, color: runColor(p.run, this.t, this.opts.dark), width: 0.85, dotted: true })
      }
      x += p.w
    }
    this.y = top + h
    return h
  }

  rule(y: number, x1: number, x2: number, color: string, width = 0.6): void {
    this.cur.ops.push({ op: 'line', x1, y1: y, x2, y2: y, color, width })
  }

  /** 页眉 / 页脚 / 页码：分页完成后统一追加，预览与导出都看得到。 */
  finish(): PdfPage[] {
    if (this.cur.ops.length || this.pages.length === 0) this.pages.push(this.cur)
    const total = this.pages.length
    // 目标页号此刻才最终确定：cur 已入 pages，之前记的 page+1 正好等于下标。
    for (const d of Object.values(this.dests)) {
      if (d.page < 1) d.page = 1
      if (d.page > total) d.page = total
    }
    const mid = this.geo.pageWidth / 2
    const put = (ops: DisplayOp[], text: string, x: number, y: number, size: number) => {
      let cx = x
      for (const g of encodeMixed(text, SANS)) {
        ops.push({
          op: 'text', x: cx, y, size, color: this.t.muted, font: g.font, gids: g.gids,
          ...(g.kerns ? { kerns: g.kerns } : {}),
          text: g.text,
        })
        cx += g.units / 1000 * size
      }
    }
    for (let i = 0; i < total; i++) {
      const page = this.pages[i]
      const ops: DisplayOp[] = []
      if (this.opts.showHeader) {
        const y = this.geo.marginTop * 0.5
        if (this.opts.headerText) put(ops, this.opts.headerText, this.geo.marginLeft, y, this.geo.bodySize * 0.72)
        ops.push({ op: 'line', x1: this.geo.marginLeft, y1: y + 6, x2: this.geo.pageWidth - this.geo.marginRight, y2: y + 6, color: this.t.hr, width: 0.5 })
      }
      if (this.opts.showFooter) {
        // 仅页码，不画横线（对齐导出 HTML / webview 版）。
        const y = this.geo.pageHeight - this.geo.marginBottom * 0.5
        const label = `${i + 1} / ${total}`
        const size = this.geo.bodySize * 0.72
        put(ops, label, mid - measureMixed(label, SANS, size) / 2, y, size)
      }
      page.ops.push(...ops)
    }
    return this.pages
  }

  fr(id: string): RichFragment | undefined { return this.frags[id] }
}

// ---- 块级间距与列表 marker（对齐主编辑器 CSS 的 margin） -------------------------

/** 标题字号（相对正文），对齐 _editor-typography.scss 的 h1..h6。 */
export const HEADING_SCALE = [2, 1.6, 1.4, 1.2, 1, 1]

/** 标题 margin [before, after]，单位 em（相对标题自身字号）。 */
const HEADING_SPACE: [number, number][] = [
  [2, 1],       // h1
  [1.5, 0.5],   // h2
  [1, 1],       // h3（after = UA 默认 1em）
  [0.5, 1.33],  // h4（after = UA 默认 1.33em）
  [1.2, 1.67],  // h5（after = UA 默认 1.67em）
  [1.2, 2.33],  // h6（after = UA 默认 2.33em）
]

/**
 * 块的 margin（pt，相对正文 body）。值域见各 partial：
 *   _editor-typography / _editor-lists / _editor-code / _editor-tables /
 *   _editor-toc / _editor-alerts / _editor-image。
 */
export function blockSpace(b: import('./layoutTypes').Block, body: number): { before: number; after: number } {
  switch (b.kind) {
    case 'heading': {
      const i = Math.min(Math.max(b.level ?? 1, 1), 6) - 1
      const em = body * (HEADING_SCALE[i] ?? 1)
      return { before: HEADING_SPACE[i][0] * em, after: HEADING_SPACE[i][1] * em }
    }
    case 'para': return { before: body * 0.5, after: body * 0.5 }
    case 'quote': return b.variant ? { before: body, after: body } : { before: 0, after: 0 }
    case 'code': return { before: body, after: body }
    case 'hr': return { before: body, after: body }
    case 'details': return { before: body * 0.5, after: body * 0.5 }
    case 'table': return { before: body * 1.8, after: body }
    case 'toc': return { before: body * 0.25, after: body * 0.25 }
    case 'fragment': {
      const k = b.fragMode
      if (k === 'mermaid' || k === 'math') return { before: body, after: body }
      if (k === 'html') return { before: body * 0.5, after: body * 0.5 }
      return { before: body * 0.25, after: body * 0.15 }
    }
    case 'listItem': return { before: body * 0.25, after: body * 0.25 }
    case 'footnote': return { before: body, after: body * 0.5 }
    case 'spacer': return { before: 0, after: 0 }
    default: return { before: 0, after: 0 }
  }
}

/**
 * 列表 marker 文本，对齐 _editor-lists.scss 的 list-style-type：
 *   ul: disc → circle → square（第 3 层起恒定 square）
 *   ol: decimal → lower-alpha → lower-roman
 */
export function markerText(ordered: boolean, ordinal: number, depth: number): string {
  if (!ordered) return depth === 0 ? '•' : depth === 1 ? '◦' : '▪'
  if (depth === 0) return `${ordinal}.`
  if (depth === 1) return `${String.fromCharCode(97 + ((ordinal - 1) % 26))}.`
  const table: [number, string][] = [
    [1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'],
    [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i'],
  ]
  let out = ''
  let v = ordinal
  for (const [n, sym] of table) while (v >= n) { out += sym; v -= n }
  return `${out}.`
}
