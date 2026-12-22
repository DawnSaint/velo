// 轻量布局引擎：mdast → BlockIR → 分页 Display List。
//
// 两段式是「实时预览」的关键：
//   1) buildBlocks()：只做一次（实现在 layoutBlocks.ts）。解析 mdast、调 shiki / KaTeX / mermaid。
//   2) relayout(opts)：同步、纯计算。按当前页边距 / 字号重新断行 + 分页，产出 PdfPage[]。
//
// 坐标约定：所有 DisplayOp 都是页面左上角原点、y 向下的 pt 坐标。

import { slugifyHeading as headingSlug } from '@/lib/markdown/mdastUtils'
import { blockSpace, HEADING_SCALE, markerText, Painter } from './layoutPainter'
import { BOLD, run, runPadX, type Block, type BlockIR, type Line, type Piece, type Run } from './layoutTypes'
import { wrap } from './layoutWrap'
import {
  ALERT_COLORS, ALERT_COLORS_DARK, ALERT_ICONS,
  drainMissingGlyphs, layoutGeometry, measureMixed, resetMissingGlyphs, tokensOf, type Tokens,
} from './tokens'
import type { FontKey, PdfDocument, PdfLayoutOptions, RichFragment } from './types'

export { buildBlocks } from './layoutBlocks'
export type { BlockIR, Run } from './layoutTypes'

/** 同步重排：改任意 PdfLayoutOptions 都只走这里，不重新解析 mdast / 不重渲染富片段。 */
export function relayout(ir: BlockIR, fragments: Record<string, RichFragment>, opts: PdfLayoutOptions): PdfDocument {
  resetMissingGlyphs()
  const geo = layoutGeometry(opts)
  const t = tokensOf(opts)
  const body = geo.bodySize
  const contentW = geo.pageWidth - geo.marginLeft - geo.marginRight
  const p = new Painter(geo, t, opts, fragments)
  const x0 = geo.marginLeft
  const lineH = geo.lineHeight

  // 相邻块的 margin 按 CSS 规则 collapse（取大者），而不是相加。
  let prevAfter = 0
  for (let bi = 0; bi < ir.blocks.length; bi++) {
    const b = ir.blocks[bi]
    const sp = blockSpace(b, body)
    // 连续同深度列表项：首项 / 末项吃 ul/ol 的 .5em，中间仍是 li 的 .25em。
    if (b.kind === 'listItem') {
      const d = b.depth ?? 0
      const prev = ir.blocks[bi - 1]
      const next = ir.blocks[bi + 1]
      if (prev?.kind !== 'listItem' || (prev.depth ?? 0) !== d) sp.before = body * 0.5
      if (next?.kind !== 'listItem' || (next.depth ?? 0) !== d) sp.after = body * 0.5
    }
    const gap = Math.max(prevAfter, sp.before)
    // 间距计入分页判定，避免标题被留在页底、正文去了下一页。
    p.ensure(gap + lineH)
    p.y += gap
    prevAfter = sp.after

    switch (b.kind) {
      case 'spacer': p.ensure(b.spacer ?? lineH * 0.5); p.y += b.spacer ?? lineH * 0.5; break

      case 'heading': {
        const lvl = b.level ?? 1
        // 字号 / 行高都与主编辑器一致（line-height 继承 .velo-editor 的 1.75）
        const size = body * (HEADING_SCALE[lvl - 1] ?? 1)
        const lh = size * 1.75
        p.ensure(lh)
        // 目录 / 正文锚点都指向标题行顶（PDF 会滚到该行）
        if (b.anchor) p.addDest(b.anchor, x0, p.y)
        const hAlign = b.textAlign ?? (lvl === 1 ? 'center' : 'left')
        for (const l of wrap(b.runs ?? [], contentW, size)) {
          const lx = hAlign === 'center' ? x0 + (contentW - l.w) / 2
            : hAlign === 'right' ? x0 + contentW - l.w
            : x0
          p.drawLine(l, lx, size, { lh })
        }
        if (lvl === 2) p.rule(p.y + 3, x0, x0 + contentW, t.h2Border)
        break
      }

      case 'para': {
        const pAlign = b.textAlign ?? 'left'
        const lines = wrap(b.runs ?? [], contentW, body)
        if (!lines.length) {
          p.y += lineH
          break
        }
        for (const l of lines) {
          const lx = pAlign === 'center' ? x0 + (contentW - l.w) / 2
            : pAlign === 'right' ? x0 + contentW - l.w
            : x0
          p.drawLine(l, lx, body, { lh: Math.max(lineH, l.fragH) })
        }
        break
      }

      case 'quote': {
        const indent = 14
        const palette = opts.dark ? ALERT_COLORS_DARK : ALERT_COLORS
        const color = b.variant ? (palette[b.variant] ?? t.quoteBorder) : t.quoteBorder
        // 普通引用（支持嵌套层级与跨页分页）
        if (!b.variant && b.quoteItems?.length) {
          const padV = body * 0.4
          const paraGap = body * 0.45
          const rows: { line: Line; depth: number; h: number; gapBefore: number }[] = []
          b.quoteItems.forEach((item, idx) => {
            const lines = wrap(item.runs, Math.max(body * 4, contentW - indent * item.depth - 10), body)
            const use = lines.length ? lines : [{ pieces: [], w: 0, fragH: 0 } as Line]
            use.forEach((line, li) => {
              rows.push({
                line,
                depth: item.depth,
                h: Math.max(lineH, line.fragH),
                gapBefore: idx > 0 && li === 0 ? paraGap : 0,
              })
            })
          })
          if (!rows.length) break
          const bodyH = rows.reduce((s, r) => s + r.gapBefore + r.h, 0)
          const totalH = padV * 2 + bodyH
          if (totalH <= p.contentH()) p.ensure(totalH)
          let idx = 0
          while (idx < rows.length) {
            const slicePadTop = idx === 0 ? padV : padV * 0.5
            const firstNeed = slicePadTop + rows[idx].h + (idx + 1 >= rows.length ? padV : padV * 0.5)
            p.ensure(firstNeed)
            const avail = p.bottom() - p.y
            let count = 0
            let usedH = 0
            while (idx + count < rows.length) {
              const r = rows[idx + count]
              const g = count === 0 ? 0 : r.gapBefore
              const wouldBeLast = idx + count + 1 >= rows.length
              const need = slicePadTop + usedH + g + r.h + (wouldBeLast ? padV : padV * 0.5)
              if (count > 0 && need > avail) break
              usedH += g + r.h
              count++
            }
            const isLast = idx + count >= rows.length
            const slicePadBottom = isLast ? padV : padV * 0.5
            const outerTop = p.y
            p.y = outerTop + slicePadTop
            const spans: { depth: number; top: number; bottom: number }[] = []
            for (let k = 0; k < count; k++) {
              const r = rows[idx + k]
              if (k > 0 && r.gapBefore > 0) p.y += r.gapBefore
              const rowTop = p.y
              p.drawLine(r.line, x0 + indent * r.depth, body, { lh: r.h, skipEnsure: true })
              spans.push({ depth: r.depth, top: rowTop, bottom: p.y })
            }
            p.y = outerTop + slicePadTop + usedH + slicePadBottom
            // 第 1 层竖线贯穿本页引用切片；更深层（d >= 2）按本页连续子块范围各自画一条竖线
            p.cur.ops.push({ op: 'line', x1: x0 + 2, y1: outerTop, x2: x0 + 2, y2: p.y, color, width: 3 })
            const maxDepth = Math.max(...spans.map(s => s.depth))
            for (let d = 2; d <= maxDepth; d++) {
              let runTop: number | null = null
              let runBottom = 0
              const flushBar = () => {
                if (runTop !== null) {
                  const bx = x0 + indent * (d - 1) + 2
                  p.cur.ops.push({ op: 'line', x1: bx, y1: runTop - padV * 0.4, x2: bx, y2: runBottom + padV * 0.4, color, width: 3 })
                  runTop = null
                }
              }
              for (const sp2 of spans) {
                if (sp2.depth >= d) {
                  if (runTop === null) runTop = sp2.top
                  runBottom = sp2.bottom
                } else {
                  flushBar()
                }
              }
              flushBar()
            }
            idx += count
            if (idx < rows.length) p.newPage()
          }
          break
        }
        const width = contentW - indent - 10
        const icon = b.variant ? ALERT_ICONS[b.variant] : undefined
        // 对齐 _editor-alerts.scss：.velo-alert::before font-size:1em + 左侧 1em SVG 图标 + padding-left:1.4em + margin-bottom:0.25em
        const labelIndent = icon ? body * 1.4 : 0
        const labelLines = b.label
          ? wrap([run(b.label, { font: 'bold', scale: 1, hex: color, hexDark: color })], Math.max(body, width - labelIndent), body)
          : []
        const bodyRows = wrap(b.runs ?? [], width, body)
        const labelGap = labelLines.length && bodyRows.length ? body * 0.25 : 0
        // blockquote padding:.25em 1em，内部段落 margin:.5em 0（被 padding 挡住
        // 不穿透）→ 顶 / 底各 .75em。alert(.velo-alert) padding:.15em 1em。
        const padV = body * (b.variant ? 0.15 : 0.75)
        const rows: { line: Line; x: number; h: number; gapBefore: number; isIconRow?: boolean }[] = []
        labelLines.forEach((l, li) => {
          rows.push({ line: l, x: x0 + indent + labelIndent, h: Math.max(lineH, l.fragH), gapBefore: 0, isIconRow: li === 0 })
        })
        bodyRows.forEach((l, bi2) => {
          rows.push({ line: l, x: x0 + indent, h: Math.max(lineH, l.fragH), gapBefore: bi2 === 0 ? labelGap : 0 })
        })
        if (!rows.length) break
        const totalH = padV * 2 + rows.reduce((s, r) => s + r.gapBefore + r.h, 0)
        if (totalH <= p.contentH()) p.ensure(totalH)
        let idx = 0
        while (idx < rows.length) {
          const slicePadTop = idx === 0 ? padV : padV * 0.5
          p.ensure(slicePadTop + rows[idx].h + (idx + 1 >= rows.length ? padV : padV * 0.5))
          const avail = p.bottom() - p.y
          let count = 0
          let usedH = 0
          while (idx + count < rows.length) {
            const r = rows[idx + count]
            const g = count === 0 ? 0 : r.gapBefore
            const wouldBeLast = idx + count + 1 >= rows.length
            const need = slicePadTop + usedH + g + r.h + (wouldBeLast ? padV : padV * 0.5)
            if (count > 0 && need > avail) break
            usedH += g + r.h
            count++
          }
          const isLast = idx + count >= rows.length
          const slicePadBottom = isLast ? padV : padV * 0.5
          const sliceH = slicePadTop + usedH + slicePadBottom
          const top = p.y
          if (b.variant && opts.dark) {
            p.cur.ops.push({ op: 'rect', x: x0, y: top, w: contentW, h: sliceH, fill: '#272727' })
          }
          p.y = top + slicePadTop
          for (let k = 0; k < count; k++) {
            const r = rows[idx + k]
            if (k > 0 && r.gapBefore > 0) p.y += r.gapBefore
            if (r.isIconRow && icon) {
              p.cur.ops.push({
                op: 'path',
                x: x0 + indent,
                y: p.y + (r.h - body) / 2,
                w: body,
                h: body,
                viewBox: 16,
                d: icon.d,
                fill: color,
                ...(icon.evenOdd ? { evenOdd: true } : {}),
              })
            }
            p.drawLine(r.line, r.x, body, { lh: r.h, skipEnsure: true })
          }
          p.y = top + sliceH
          // 竖条贯穿本页切片 padding，贴合 border-left 画在块盒上的效果
          p.cur.ops.push({ op: 'line', x1: x0 + 2, y1: top, x2: x0 + 2, y2: p.y, color, width: 3 })
          idx += count
          if (idx < rows.length) p.newPage()
        }
        break
      }

      case 'listItem': {
        const depth = b.depth ?? 0
        const markerDepth = b.markerDepth ?? depth
        // ul / ol { padding-left:2em }，嵌套每层再 +2em
        const base = 2 * body * (depth + 1)
        const isTask = b.checked != null
        const ordered = b.ordered === true
        // task li 另有 padding-left:1.8em（checkbox 占位）
        const textX = x0 + base + (isTask ? 1.8 * body : 0)
        // li::marker 走主色（_editor-lists.scss:20-23），不再是灰的
        const bullet = markerText(ordered, b.ordinal ?? 1, markerDepth)
        const marker = run(bullet, { colorKey: 'primary' })
        // 无序 marker 用矢量图形而不是 '•' 字形：字形墨迹只有 0.22em（偏小），
        // 且 Chromium 的 marker 尺寸随字体度量漂移（实测 0.30–0.39em）。
        // 直径固定 0.32em —— 参考截图实测 11px ÷ em 34.6px ≈ 0.318em；
        // 右缘到文字 0.55em（同图实测 0.577em）。有序 marker 仍走文字层（可搜索）。
        const dot = 0.32 * body
        const markerGap = 0.55 * body
        const vectorMarker = !isTask && !ordered
        const markerW = vectorMarker
          ? dot + markerGap
          : measureMixed(bullet, marker.font, body) + 8
        // 勾选态：整段 muted + 删除线（[data-checked="true"] .task-content）
        const done = isTask && !!b.checked
        const runs: Run[] = (b.runs ?? []).map(r => (done
          ? {
              ...r,
              strike: true,
              colorKey: (r.colorKey === 'ink' || !r.colorKey ? 'muted' : r.colorKey) as keyof Tokens,
            }
          : r))
        const lines = wrap(runs, contentW - (textX - x0) - (isTask ? 0 : markerW), body)
        const use = lines.length ? lines : [{ pieces: [], w: 0, fragH: 0 } as Line]
        if (isTask) {
          // checkbox 1em × 1em，与首行垂直居中；勾选填主色 + 白对勾
          const cb = body
          const h0 = Math.max(lineH, use[0].fragH)
          p.ensure(h0)
          const cbX = x0 + base
          const cbY = p.y + (h0 - cb) / 2
          if (b.checked) {
            p.cur.ops.push({ op: 'rect', x: cbX, y: cbY, w: cb, h: cb, fill: t.primary })
            const lw = Math.max(1, cb * 0.14)
            const x1 = cbX + cb * 0.24, y1 = cbY + cb * 0.52
            const x2 = cbX + cb * 0.42, y2 = cbY + cb * 0.72
            const x3 = cbX + cb * 0.78, y3 = cbY + cb * 0.3
            p.cur.ops.push({ op: 'line', x1, y1, x2, y2, color: '#ffffff', width: lw })
            p.cur.ops.push({ op: 'line', x1: x2, y1: y2, x2: x3, y2: y3, color: '#ffffff', width: lw })
          } else {
            // 白底 + #aaa 边框（.task-checkbox background:#fff / border:1px solid #aaa）
            p.cur.ops.push({ op: 'rect', x: cbX, y: cbY, w: cb, h: cb, fill: '#ffffff' })
            p.cur.ops.push({ op: 'strokeRect', x: cbX, y: cbY, w: cb, h: cb, color: '#aaaaaa', width: 1 })
          }
        }
        use.forEach((l, i) => {
          const h = Math.max(lineH, l.fragH)
          if (isTask) { p.drawLine(l, textX, body, { lh: h }); return }
          // 有序列表：marker 是文字（'1.' / 'a.' / 'i.'），保持可选中
          if (i === 0 && !vectorMarker) {
            const prefix = { pieces: [{ run: marker, text: bullet, w: markerW, frag: false, h: 0 } as Piece], x: textX - markerW }
            p.drawLine(l, textX, body, { lh: h, prefix })
            return
          }
          p.ensure(h)
          const top = p.y
          p.drawLine(l, textX, body, { lh: h, skipEnsure: true })
          if (i > 0) return
          // 圆点圆心对齐首行文字的 x-height 中线（主编辑器 li::marker 的视觉位置）
          const baseline = top + body * 0.82 + (h - body) / 2
          const x = textX - markerGap - dot
          const y = baseline - 0.25 * body - dot / 2
          if (markerDepth === 0) {
            // disc：实心正圆
            p.cur.ops.push({ op: 'deco', x, y, w: dot, h: dot, fill: t.primary, radius: dot / 2 })
          } else if (markerDepth === 1) {
            // circle：空心圆（描边居中，外径 ≈ dot + width ≈ 0.375em）
            p.cur.ops.push({ op: 'deco', x, y, w: dot, h: dot, stroke: t.primary, width: 0.055 * body, radius: dot / 2 })
          } else {
            // square：实心方块
            p.cur.ops.push({ op: 'rect', x, y, w: dot, h: dot, fill: t.primary })
          }
        })
        break
      }

      case 'code': {
        // 对齐 _editor-code.scss：pre { margin:1em 0; padding:.75em 1em }
        // （margin 由循环的 blockSpace 给）；行距 = pre 的 1.6em 绝对值继承给 code；
        // pre code { font-size:.9em }。
        // 注意：**不画** webview 那个空的 header 占位条（pre::before / 2.75em 预留）——
        // 需求明确不要它，所以 padding-top 保持 .75em。
        const codeSize = body * 0.9
        const lh = body * 1.6
        const padX = body
        const padTop = body * 0.75
        const padBottom = body * 0.75
        const allLines: Line[] = []
        for (const line of b.codeLines ?? []) {
          const w = wrap(line.length ? line : [run('', { font: 'mono', scale: 0.9 })], contentW - padX * 2, body, { pre: true })
          if (w.length) allLines.push(...w)
          else allLines.push({ pieces: [], w: 0, fragH: 0 })
        }
        if (!allLines.length) allLines.push({ pieces: [], w: 0, fragH: 0 })
        // 只要当前页能放下至少一行代码，就从当前页起排并按页切片，避免整块推到下一页留下大片空白。
        let idx = 0
        while (idx < allLines.length) {
          const slicePadTop = idx === 0 ? padTop : padTop * 0.5
          p.ensure(slicePadTop + lh + (idx + 1 >= allLines.length ? padBottom : padBottom * 0.5))
          const avail = p.bottom() - p.y
          let count = 0
          while (idx + count < allLines.length) {
            const nextCount = count + 1
            const wouldBeLast = idx + nextCount >= allLines.length
            const need = slicePadTop + nextCount * lh + (wouldBeLast ? padBottom : padBottom * 0.5)
            if (count > 0 && need > avail) break
            count = nextCount
          }
          const isLast = idx + count >= allLines.length
          const slicePadBottom = isLast ? padBottom : padBottom * 0.5
          const sliceH = slicePadTop + count * lh + slicePadBottom
          const top = p.y
          p.cur.ops.push({ op: 'rect', x: x0, y: top, w: contentW, h: sliceH, fill: t.codeBg })
          p.y = top + slicePadTop
          for (let k = 0; k < count; k++) {
            p.drawLine(allLines[idx + k], x0 + padX, body, { lh, size: codeSize, skipEnsure: true })
          }
          p.y = top + sliceH
          idx += count
          if (idx < allLines.length) p.newPage()
        }
        break
      }

      case 'table': {
        const raw = b.rows ?? []
        if (!raw.length) break
        // 表头对齐 webview `th`（font-weight:600 + 灰字）：只覆盖默认 ink 的
        // run，链接 / 代码等自带颜色的 run 保持原样。
        const rows = raw.map((row, ri) => ri === 0
          ? row.map(cell => cell.map(r => ({
              ...r,
              font: 'bold' as FontKey,
              colorKey: (r.colorKey === 'ink' ? 'muted' : r.colorKey) as keyof Tokens,
            })))
          : row)
        const cols = Math.max(...rows.map(r => r.length))
        const cellBody = body * 0.92
        // 普通表对齐 _editor-tables.scss（padding: 6px 12px ≈ 4.5pt 9pt），超宽表收紧水平 padding 保紧凑
        const cellPadX = cols > 6 ? 4 : 7
        const cellPadY = cols > 6 ? 4 : 4.5
        const widths = new Array<number>(cols).fill(0)
        for (const row of rows) for (let c = 0; c < cols; c++) {
          widths[c] = Math.max(widths[c], (row[c] ?? []).reduce((s, r) => {
            const rSize = cellBody * r.scale * (r.deco?.scale ?? 1)
            return s + measureMixed(r.text, r.font, rSize) + runPadX(r, rSize) * 2 + (r.fragW ?? 0)
          }, 0) + cellPadX * 2 + 2)
        }
        const total = widths.reduce((a, b2) => a + b2, 0) || 1
        const colW = widths.map(w => Math.max(36, w / total * contentW))
        const k = contentW / colW.reduce((a, b2) => a + b2, 0)
        const cw = colW.map(w => w * k)
        for (let ri = 0; ri < rows.length; ri++) {
          const cellLines = Array.from({ length: cols }, (_, ci) => wrap(rows[ri][ci] ?? [], Math.max(body, cw[ci] - cellPadX * 2), cellBody))
          const rowH = Math.max(...cellLines.map(ls => Math.max(1, ls.length) * lineH * 0.92)) + cellPadY * 2
          p.ensure(rowH)
          const top = p.y
          if (ri === 0) p.cur.ops.push({ op: 'rect', x: x0, y: top, w: contentW, h: rowH, fill: t.tableHeaderBg })
          p.rule(top, x0, x0 + contentW, t.tableBorder, 0.5)
          let cx = x0
          for (let ci = 0; ci < cols; ci++) {
            const innerW = Math.max(0, cw[ci] - cellPadX * 2)
            const align = b.align?.[ci] ?? null
            p.y = top + cellPadY
            for (const l of cellLines[ci]) {
              const offsetX = align === 'center'
                ? Math.max(0, (innerW - l.w) / 2)
                : align === 'right'
                  ? Math.max(0, innerW - l.w)
                  : 0
              p.drawLine(l, cx + cellPadX + offsetX, cellBody, { lh: lineH * 0.92, skipEnsure: true })
            }
            cx += cw[ci]
          }
          p.y = top + rowH
          p.rule(p.y, x0, x0 + contentW, t.tableBorder, 0.5)
          let gx = x0
          for (const w of cw) {
            p.cur.ops.push({ op: 'line', x1: gx, y1: top, x2: gx, y2: p.y, color: t.tableBorder, width: 0.5 })
            gx += w
          }
          p.cur.ops.push({ op: 'line', x1: x0 + contentW, y1: top, x2: x0 + contentW, y2: p.y, color: t.tableBorder, width: 0.5 })
        }
        break
      }

      case 'hr': {
        // hr margin:1em 0（循环已给）；细灰分割线
        p.ensure(2)
        p.rule(p.y, x0, x0 + contentW, t.hr, 1)
        p.y += 1
        break
      }

      case 'details': {
        // 对齐 editor-typography.css 的 details / summary：圆角浅底边框容器，
        // 静态 PDF 无法点击展开，因此将折叠正文直接包裹在容器卡片内（有正文时三角朝下 ▼）。
        const padV = body * 0.4
        const padH = body * 0.75
        const triSize = body * 0.65
        const triGap = body * 0.45
        const innerW = Math.max(body * 4, contentW - padH * 2)
        const summaryLines = wrap(
          [run(b.summary ?? 'Details', { font: 'bold', colorKey: 'ink' })],
          Math.max(body * 4, innerW - triSize - triGap),
          body,
        )
        const sumLines = summaryLines.length ? summaryLines : [{ pieces: [], w: 0, fragH: 0 } as Line]
        const hasBody = Boolean(b.detailsBody?.length)

        interface DetailsRow {
          kind: 'line' | 'hr'
          line?: Line
          x: number
          h: number
          size: number
          gapBefore: number
          isSummaryHead?: boolean
          quoteBarX?: number
        }
        const rows: DetailsRow[] = []
        sumLines.forEach((l, li) => {
          rows.push({
            kind: 'line',
            line: l,
            x: x0 + padH + triSize + triGap,
            h: Math.max(lineH, l.fragH),
            size: body,
            gapBefore: 0,
            isSummaryHead: li === 0,
          })
        })

        const pushBodyBlocks = (bodyList: Block[], extraIndent = 0): void => {
          const bx = x0 + padH + extraIndent
          const bw = Math.max(body * 4, innerW - extraIndent)
          for (const child of bodyList) {
            const gapBefore = body * 0.35
            if (child.kind === 'hr') {
              rows.push({ kind: 'hr', x: bx, h: 4, size: body, gapBefore })
              continue
            }
            if (child.kind === 'heading') {
              const lvl = child.level ?? 3
              const hSize = body * (HEADING_SCALE[lvl - 1] ?? 1)
              const hLh = hSize * 1.5
              const hLines = wrap(child.runs ?? [], bw, hSize)
              hLines.forEach((l, li) => {
                const lx = child.textAlign === 'center' ? bx + (bw - l.w) / 2
                  : child.textAlign === 'right' ? bx + bw - l.w
                  : bx
                rows.push({ kind: 'line', line: l, x: lx, h: Math.max(hLh, l.fragH), size: hSize, gapBefore: li === 0 ? gapBefore : 0 })
              })
              continue
            }
            if (child.kind === 'quote') {
              const qIndent = 10
              const qLines = wrap(child.runs ?? [], Math.max(body * 4, bw - qIndent), body)
              qLines.forEach((l, li) => {
                rows.push({ kind: 'line', line: l, x: bx + qIndent, h: Math.max(lineH, l.fragH), size: body, gapBefore: li === 0 ? gapBefore : 0, quoteBarX: bx + 2 })
              })
              continue
            }
            if (child.kind === 'listItem') {
              const bullet = child.ordered ? `${child.ordinal ?? 1}. ` : '• '
              const itemRuns = [run(bullet, { colorKey: 'primary' }), ...(child.runs ?? [])]
              const lLines = wrap(itemRuns, Math.max(body * 4, bw - body), body)
              lLines.forEach((l, li) => {
                rows.push({ kind: 'line', line: l, x: bx + body * 0.8, h: Math.max(lineH, l.fragH), size: body, gapBefore: li === 0 ? body * 0.2 : 0 })
              })
              continue
            }
            if (child.kind === 'code') {
              const cSize = body * 0.9
              const cLh = body * 1.5
              let first = true
              for (const cl of child.codeLines ?? []) {
                const wLines = wrap(cl.length ? cl : [run('', { font: 'mono', scale: 0.9 })], bw, body, { pre: true })
                for (const l of (wLines.length ? wLines : [{ pieces: [], w: 0, fragH: 0 } as Line])) {
                  rows.push({ kind: 'line', line: l, x: bx, h: cLh, size: cSize, gapBefore: first ? gapBefore : 0 })
                  first = false
                }
              }
              continue
            }
            if (child.kind === 'details') {
              const subLines = wrap([run(`▾ ${child.summary ?? 'Details'}`, { font: 'bold', colorKey: 'ink' })], bw, body)
              subLines.forEach((l, li) => {
                rows.push({ kind: 'line', line: l, x: bx, h: Math.max(lineH, l.fragH), size: body, gapBefore: li === 0 ? gapBefore : 0 })
              })
              if (child.detailsBody?.length) pushBodyBlocks(child.detailsBody, extraIndent + body * 0.75)
              continue
            }
            const pLines = wrap(child.runs ?? [], bw, body)
            pLines.forEach((l, li) => {
              const lx = child.textAlign === 'center' ? bx + (bw - l.w) / 2
                : child.textAlign === 'right' ? bx + bw - l.w
                : bx
              rows.push({ kind: 'line', line: l, x: lx, h: Math.max(lineH, l.fragH), size: body, gapBefore: li === 0 ? gapBefore : 0 })
            })
          }
        }
        if (b.detailsBody?.length) pushBodyBlocks(b.detailsBody)

        const totalH = padV * 2 + rows.reduce((s, r) => s + r.gapBefore + r.h, 0)
        if (totalH <= p.contentH()) p.ensure(totalH)
        let idx = 0
        while (idx < rows.length) {
          const slicePadTop = idx === 0 ? padV : padV * 0.5
          p.ensure(slicePadTop + rows[idx].h + (idx + 1 >= rows.length ? padV : padV * 0.5))
          const avail = p.bottom() - p.y
          let count = 0
          let usedH = 0
          while (idx + count < rows.length) {
            const r = rows[idx + count]
            const g = count === 0 ? 0 : r.gapBefore
            const wouldBeLast = idx + count + 1 >= rows.length
            const need = slicePadTop + usedH + g + r.h + (wouldBeLast ? padV : padV * 0.5)
            if (count > 0 && need > avail) break
            usedH += g + r.h
            count++
          }
          const isLast = idx + count >= rows.length
          const slicePadBottom = isLast ? padV : padV * 0.5
          const sliceH = slicePadTop + usedH + slicePadBottom
          const top = p.y
          p.cur.ops.push({
            op: 'deco',
            x: x0,
            y: top,
            w: contentW,
            h: sliceH,
            fill: opts.dark ? '#151820' : '#f7f8fa',
            stroke: opts.dark ? '#30363d' : '#e1e4e8',
            width: 0.75,
            radius: 4,
          })
          p.y = top + slicePadTop
          for (let k = 0; k < count; k++) {
            const r = rows[idx + k]
            if (k > 0 && r.gapBefore > 0) p.y += r.gapBefore
            if (r.isSummaryHead) {
              p.cur.ops.push({
                op: 'path',
                x: x0 + padH,
                y: p.y + (r.h - triSize) / 2,
                w: triSize,
                h: triSize,
                viewBox: 16,
                d: hasBody ? 'M2.5 5 L8 12 L13.5 5 Z' : 'M4.5 2.5 L12.5 8 L4.5 13.5 Z',
                fill: t.ink,
              })
            }
            if (r.kind === 'hr') {
              p.rule(p.y + r.h / 2, r.x, x0 + contentW - padH, t.hr, 0.75)
              p.y += r.h
            } else if (r.line) {
              const rowTop = p.y
              p.drawLine(r.line, r.x, r.size, { lh: r.h, size: r.size, skipEnsure: true })
              if (r.quoteBarX !== undefined) {
                p.cur.ops.push({ op: 'line', x1: r.quoteBarX, y1: rowTop, x2: r.quoteBarX, y2: p.y, color: t.quoteBorder, width: 2.5 })
              }
            }
          }
          p.y = top + sliceH
          idx += count
          if (idx < rows.length) p.newPage()
        }
        break
      }

      case 'toc': {
        // 结构对齐 _editor-toc.scss 的 .velo-toc 容器：整块浅底 + 左侧主色竖条
        // （border-left .25em）+ 项缩进 (level-1)*1.2em + 链接字号 .9em / #666。
        // 编辑器 TocDecoration 与导出 HTML 的 renderTocHtml 都**没有**「目录」
        // 标题，ts 之前多画的标题是独有差异，这里去掉。
        const padV = body * 0.5
        const padH = body
        const barW = Math.max(2, body * 0.25 * 0.75)
        const rows: { lines: Line[]; indent: number }[] = []
        for (const h of ir.headings) {
          // 目录项可点击跳到对应标题。h.anchor 已是 'h-xxx'（heading 分支注册
          // addDest 用的同一个值），不要再拼一次 'h-' —— 否则 dest 变成
          // 'h-h-xxx' 匹配不上 destinations，注解会被丢弃。
          const anchor = h.anchor || undefined
          const item = run(h.text, { scale: 0.9, colorKey: 'muted', dest: anchor })
          const indent = padH + (h.level - 1) * 1.2 * body
          const lines = wrap([item], contentW - indent, body)
          rows.push({
            lines: lines.length ? lines : [{ pieces: [], w: 0, fragH: 0 } as Line],
            indent,
          })
        }
        // 空态对齐 webview 的 .velo-toc-empty（斜体灰字），避免渲染出一个空盒子。
        if (!rows.length) {
          const lines = wrap([run('No headings in this document', { scale: 0.85, colorKey: 'muted' })], contentW - padH, body)
          rows.push({ lines: lines.length ? lines : [{ pieces: [], w: 0, fragH: 0 } as Line], indent: padH })
        }
        const entries: { line: Line; indent: number; h: number }[] = []
        for (const r of rows) {
          for (const l of r.lines) {
            entries.push({ line: l, indent: r.indent, h: Math.max(lineH, l.fragH) })
          }
        }
        const total = padV * 2 + entries.reduce((s, e) => s + e.h, 0)
        if (total <= p.contentH()) p.ensure(total)
        let idx = 0
        while (idx < entries.length) {
          const slicePadTop = idx === 0 ? padV : padV * 0.5
          p.ensure(slicePadTop + entries[idx].h + (idx + 1 >= entries.length ? padV : padV * 0.5))
          const avail = p.bottom() - p.y
          let count = 0
          let linesH = 0
          while (idx + count < entries.length) {
            const e = entries[idx + count]
            const wouldBeLast = idx + count + 1 >= entries.length
            const need = slicePadTop + linesH + e.h + (wouldBeLast ? padV : padV * 0.5)
            if (count > 0 && need > avail) break
            linesH += e.h
            count++
          }
          const isLast = idx + count >= entries.length
          const slicePadBottom = isLast ? padV : padV * 0.5
          const sliceH = slicePadTop + linesH + slicePadBottom
          const top = p.y
          p.cur.ops.push({ op: 'rect', x: x0, y: top, w: contentW, h: sliceH, fill: t.tocBg })
          p.cur.ops.push({ op: 'line', x1: x0, y1: top, x2: x0, y2: top + sliceH, color: t.tocBorder, width: barW })
          p.y = top + slicePadTop
          // 目录项仅作链接源（item.dest → LinkOp），不能在此调用 addDest ——
          // 否则会抢注 h-xxx 到目录自身位置，覆盖后续真实 heading 的坐标。
          for (let k = 0; k < count; k++) {
            const e = entries[idx + k]
            p.drawLine(e.line, x0 + e.indent, body, { lh: e.h, skipEnsure: true })
          }
          p.y = top + sliceH
          idx += count
          if (idx < entries.length) p.newPage()
        }
        break
      }

      case 'footnote': {
        // 对齐导出 HTML 的 .footnote-definition（flex + align-items:baseline）：
        //   <div class="footnote-label">label</div>   ← 与文中引用同款：主色 / 加粗 / 正文字号
        //   <div class="footnote-content">描述</div>   ← 正文色 opacity 0.6
        // label 与内容之间 0.4em；整块从内容左缘起，无缩进。
        const label = b.label ?? ''
        const labelW = measureMixed(label, BOLD, body)
        const gap = body * 0.4
        const textX = x0 + labelW + gap
        const maxW = Math.max(body, contentW - labelW - gap)
        const wrapped = wrap(b.runs ?? [], maxW, body)
        const lines = wrapped.length ? wrapped : [{ pieces: [], w: 0, fragH: 0 }]
        // 整块 ensure：脚注定义不被分页从中间劈开（webview 侧是连续的一块，
        // 之前逐行 drawLine 会把 4 条脚注拆到第 5、6 页，看起来像丢了一条）。
        const total = lines.reduce((s, l) => s + Math.max(lineH, l.fragH), 0)
        // .footnote-definition padding:0.8em 0 0（margin 由循环的 blockSpace 给）
        const padTop = body * 0.8
        if (padTop + total <= p.contentH()) p.ensure(padTop + total)
        else p.ensure(padTop + Math.max(lineH, lines[0].fragH))
        p.y += padTop
        lines.forEach((l, i) => {
          const top = p.y
          const h = Math.max(lineH, l.fragH)
          if (i === 0) {
            if (b.anchor) p.addDest(b.anchor, x0, top)
            p.drawLine(l, textX, body, {
              lh: h,
              skipEnsure: true,
              // label 走 prefix：不占行宽、与描述同基线（webview 的 flex 首项）。
              // 颜色 / 字重与文中引用 .footnote-ref 保持一致（主色加粗），不用黑色。
              prefix: { pieces: [{ run: run(label, { colorKey: 'primary', font: 'bold' }), text: label, w: labelW, frag: false, h: 0 }], x: x0 },
            })
          } else {
            p.drawLine(l, textX, body, { lh: h })
          }
        })
        break
      }

      case 'fragment': {
        const fr = b.fragId ? p.fr(b.fragId) : undefined
        if (!fr) break
        const availH = p.cur.ops.length === 0 ? Math.max(1, p.bottom() - p.y) : p.contentH()
        const scale = Math.min(1, contentW / Math.max(1, fr.w), availH / Math.max(1, fr.h))
        const w = fr.w * scale
        const h = fr.h * scale
        p.ensure(h)
        // 图片 / 公式 / mermaid 在版心内水平居中：编辑器里 mermaid 是
        // .mermaid-svg-area 的 flex 居中（_mermaid.scss:58-67），图片走
        // .velo-image-inline 的居中 wrapper，公式是 .katex-display 居中。
        const left = (b.fragMode === 'image' || b.fragMode === 'math' || b.fragMode === 'mermaid')
          ? x0 + (contentW - w) / 2
          : x0
        p.cur.ops.push({ op: 'fragment', id: fr.id, x: left, y: p.y, w, h })
        if (fr.links?.length) {
          for (const link of fr.links) {
            let url = link.href
            try { url = decodeURIComponent(url) } catch { /* 原样 */ }
            const rects = link.rects.map(r => ({
              x: left + r.x * scale,
              y: p.y + r.y * scale,
              w: r.w * scale,
              h: r.h * scale,
            }))
            if (url.startsWith('#')) {
              const slug = headingSlug(url.slice(1))
              if (slug) p.cur.ops.push({ op: 'link', dest: `h-${slug}`, rects })
            } else if (url) {
              p.cur.ops.push({ op: 'link', uri: url, rects })
            }
          }
        }
        p.y += h
        break
      }
      default: break
    }
  }

  return {
    pages: p.finish(), fragments, destinations: p.dests, warnings: [], missingGlyphs: drainMissingGlyphs(),
    pageWidth: geo.pageWidth, pageHeight: geo.pageHeight, options: opts,
  }
}
