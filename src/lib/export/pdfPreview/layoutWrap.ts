// 断行（含 CJK 避头尾禁则 Kinsoku）与自写 HTML 标签底衬算子。

import { runPadX, type Line, type Piece, type Run } from './layoutTypes'
import { glyph, measureMixed, segmentGraphemes, type Tokens } from './tokens'
import type { DisplayOp } from './types'

/** 自写 HTML 标签的底衬算子（kbd / mark / 自定义标签）。画在文字下层。 */
export function decoOp(x: number, baseline: number, w: number, size: number, d: NonNullable<Run['deco']>, t: Tokens, shiftEm = 0): DisplayOp {
  const padX = d.padXEm !== undefined ? size * d.padXEm : size * 0.35
  const padY = d.padYEm !== undefined ? size * d.padYEm : size * 0.14
  const sw = d.strokeWidth ?? 1
  const bw = d.bottomWidth ?? sw
  const fill = d.fill ?? (d.fillKey ? t[d.fillKey] : null)
  const stroke = d.stroke ?? (d.strokeKey ? t[d.strokeKey] : null)
  const borderTop = stroke ? sw : 0
  const borderBottom = stroke ? bw : 0
  return {
    op: 'deco',
    x: x - padX,
    y: baseline + shiftEm * size - size * 0.82 - padY - borderTop,
    w: w + padX * 2,
    h: size + padY * 2 + borderTop + borderBottom,
    fill,
    stroke,
    width: sw,
    ...(d.bottomWidth !== undefined ? { bottomWidth: d.bottomWidth } : {}),
    radius: d.radius ?? 3,
  }
}

export interface WrapOpts {
  /**
   * 保留行首空白（代码块用）。正文 / 列表为 false：Markdown 语义下行首空白
   * 本就无意义，折叠掉可以避免前导空格把段落撑出多余行。
   * 代码块为 true：缩进是内容的一部分，必须原样保留。
   */
  pre?: boolean
}

/** 不得出现在行首的禁则标点（避头：句末 / 停顿 / 右括号 / 右引号等） */
const NO_LINE_START_RE = /^[。，、；：？！』」】》〉）｝〕〗〙〛”’…—～·々.,;:?!)\]}%‰℃°]$/
/** 不得孤立留在行尾的禁则标点（避尾：左括号 / 左引号 / 货币开符号等） */
const NO_LINE_END_RE = /^[（【《〈「『｛〔〖〘〚“‘￥([{]$/
const ASCII_WORD_CHAR_RE = /^[A-Za-z0-9_'’\-+]$/

function firstGrapheme(s: string): string {
  for (const g of segmentGraphemes(s)) return g
  return ''
}

function lastGrapheme(s: string): string {
  let last = ''
  for (const g of segmentGraphemes(s)) last = g
  return last
}

/**
 * 将单个非空白词段切分为遵守 CJK / 拉丁避头尾禁则（Kinsoku）的不可拆断原子单元：
 * 1. 连续拉丁词字符（如 `MLA`、`DeepSeek-V2`）保词不拆；
 * 2. 行尾禁则开标点（`“` / `（` / `《` / `(`）粘到后继单元前端，防止孤立留在行尾；
 * 3. 行首禁则闭/停顿标点（`。` / `，` / `”` / `）` / `.` / `,`）粘到前驱单元末尾，
 *    防止标点符号打头（如 `MLA。` 作为整体换行，不再出现孤立 `。` 起行）。
 */
function splitKinsokuUnits(chunk: string): string[] {
  const base: string[] = []
  let asciiBuf = ''
  const flushAscii = () => {
    if (asciiBuf) { base.push(asciiBuf); asciiBuf = '' }
  }
  for (const g of segmentGraphemes(chunk)) {
    if (ASCII_WORD_CHAR_RE.test(g)) {
      asciiBuf += g
    } else {
      flushAscii()
      base.push(g)
    }
  }
  flushAscii()

  // Pass 1（避尾）：开标点粘到下一个单元前面
  const gluedStart: string[] = []
  let pendingOpen = ''
  for (const seg of base) {
    if (NO_LINE_END_RE.test(seg)) {
      pendingOpen += seg
    } else {
      gluedStart.push(pendingOpen + seg)
      pendingOpen = ''
    }
  }
  if (pendingOpen) gluedStart.push(pendingOpen)

  // Pass 2（避头）：闭/停顿标点粘到前一个单元末尾
  const units: string[] = []
  for (const seg of gluedStart) {
    const fg = firstGrapheme(seg)
    if (fg && NO_LINE_START_RE.test(fg) && units.length > 0) {
      units[units.length - 1] += seg
    } else {
      units.push(seg)
    }
  }
  return units
}

/** 断行：优先按空白分词，超长单词再逐字拆；正文遵守 CJK 避头尾禁则；富片段当原子盒。 */
export function wrap(runs: Run[], maxW: number, base: number, opts: WrapOpts = {}): Line[] {
  const lines: Line[] = []
  let cur: Line = { pieces: [], w: 0, fragH: 0 }
  const fresh = (): Line => ({ pieces: [], w: 0, fragH: 0 })
  const pieceSize = (r: Run) => base * r.scale * (r.deco?.scale ?? 1)
  /** 从行末 piece 拆出最后一个禁则原子带到下一行（合并段只拆末原子，避免整行回退）。 */
  const pullLastAtom = (): Piece | null => {
    if (!cur.pieces.length) return null
    const tail = cur.pieces[cur.pieces.length - 1]
    if (!tail.frag && !tail.padX && !tail.padR && !tail.run.deco && !/^\s+$/.test(tail.text)) {
      const units = splitKinsokuUnits(tail.text)
      if (units.length > 1) {
        const lastUnit = units[units.length - 1]
        const headText = units.slice(0, -1).join('')
        const sz = pieceSize(tail.run)
        const headW = measureMixed(headText, tail.run.font, sz)
        const lastW = measureMixed(lastUnit, tail.run.font, sz)
        cur.w -= tail.w - headW
        tail.text = headText
        tail.w = headW
        return { run: tail.run, text: lastUnit, w: lastW, frag: false, h: 0 }
      }
    }
    if (cur.pieces.length <= 1) return null
    if (!tail.frag && /^\s+$/.test(tail.text)) return null
    cur.pieces.pop()
    cur.w -= tail.w
    return tail
  }
  const flush = (nextStartsWithNoStart = false) => {
    if (!cur.pieces.length) return
    const carry: Piece[] = []
    if (!opts.pre) {
      // 跨 run 避头：新行即将以禁则标点（如 `**MLA**。` 的 `。`）起头时，
      // 把当前行末最后一个非空白原子拉到下一行与标点同行。
      if (nextStartsWithNoStart) {
        const pulled = pullLastAtom()
        if (pulled) carry.unshift(pulled)
      }
      // 跨 run 避尾：当前行末残留孤立开标点（如 `“` / `（`）时一并带到下一行。
      while (cur.pieces.length > 0) {
        const tail = cur.pieces[cur.pieces.length - 1]
        if (tail.frag || /^\s+$/.test(tail.text)) break
        const lg = lastGrapheme(tail.text)
        if (!lg || !NO_LINE_END_RE.test(lg)) break
        const pulled = pullLastAtom()
        if (!pulled) break
        carry.unshift(pulled)
      }
      // 剥离行尾残留空白片段，避免右对齐 / 居中受尾随空格偏移
      while (cur.pieces.length > 1) {
        const tail = cur.pieces[cur.pieces.length - 1]
        if (!tail.frag && /^\s+$/.test(tail.text)) {
          cur.pieces.pop()
          cur.w -= tail.w
        } else {
          break
        }
      }
    }
    if (cur.pieces.length) lines.push(cur)
    cur = fresh()
    for (const c of carry) {
      cur.pieces.push(c)
      cur.w += c.w
      if (c.frag) cur.fragH = Math.max(cur.fragH, c.h)
    }
  }

  // 0.5pt 容差：正好填满一行时浮点误差（504.58000000000004 > 504.58）
  // 会把已经排好的前缀单独挤成一行，视觉上出现「Markdown」孤字行。
  const EPS = 0.5
  const pushRaw = (r: Run, text: string, w: number, padX = 0, padR = 0): { piece: Piece; line: Line } => {
    const fg = !opts.pre && text ? firstGrapheme(text) : ''
    const isNoLineStart = Boolean(fg && NO_LINE_START_RE.test(fg))
    if (cur.w + w > maxW + EPS && cur.pieces.length) flush(isNoLineStart)
    const piece: Piece = { run: r, text, w, frag: false, h: 0, padX, padR }
    cur.pieces.push(piece)
    cur.w += w
    return { piece, line: cur }
  }

  for (const r of runs) {
    if (r.fragId) {
      const w = Math.min(r.fragW ?? 0, maxW)
      const h = (r.fragH ?? 0) * (w / Math.max(1, r.fragW ?? 1))
      if (cur.w + w > maxW && cur.pieces.length) flush()
      cur.pieces.push({ run: r, text: '', w, frag: true, h })
      cur.w += w
      cur.fragH = Math.max(cur.fragH, h)
      continue
    }
    const size = pieceSize(r)
    const chunks = r.text.match(/\s+|[^\s]+/g) ?? []
    // run 级内边距：首块加左侧 pad，末块加右侧 pad（单块 run 则左右都在同一块上），
    // 保证含空格的行内代码（如 `- [ ]`）首尾各有一次完整内边距。
    const pad = runPadX(r, size)
    let firstChunk = true
    const pushed: { piece: Piece; line: Line }[] = []
    const pushRun = (text: string, w: number) => {
      const head = firstChunk
      firstChunk = false
      pushed.push(pushRaw(r, text, w + (head ? pad : 0), head ? pad : 0, 0))
    }
    for (const chunk of chunks) {
      const cw = measureMixed(chunk, r.font, size)
      if (/^\s+$/.test(chunk)) {
        // 代码块行首缩进：整段空白按字符裁进行宽后保留（不能整段 push，
        // 否则超出页宽的缩进会把行撑爆）。折行产生的续行 cur.pieces 为空时
        // 同样走这里，但续行的下一个 chunk 一定是非空白 token，不受影响。
        if (opts.pre && !cur.pieces.length) {
          let buf = '', bw = 0
          for (const ch of chunk) {
            const w = glyph(ch, r.font).w / 1000 * size
            if (cur.w + bw + w > maxW + EPS) break
            buf += ch; bw += w
          }
          if (buf) {
            cur.pieces.push({ run: r, text: buf, w: bw, frag: false, h: 0 })
            cur.w += bw
            firstChunk = false
          }
          continue
        }
        if (cur.pieces.length && cur.w + cw <= maxW + EPS) pushRun(chunk, cw)
        else if (cur.pieces.length) flush()
        continue
      }
      // 代码块保留纯按字符硬断行；正文按避头尾禁则原子单元断行并同行合并，
      // 既保证标点不打头 / 开标点不滞尾 / 英文词不被腰斩，又保持每行最少 TextOp。
      if (opts.pre) {
        if (cw <= maxW) {
          if (cur.w + cw > maxW + EPS && cur.pieces.length) flush()
          pushRun(chunk, cw)
          continue
        }
        let buf = '', bw = 0
        for (const seg of segmentGraphemes(chunk)) {
          const w = measureMixed(seg, r.font, size)
          if (cur.w + bw + w > maxW + EPS && buf) { pushRun(buf, bw); buf = ''; bw = 0 }
          buf += seg; bw += w
        }
        if (buf) pushRun(buf, bw)
        continue
      }

      const cjk = /[\u3400-\u9FFF\u3000-\u303F\uFF00-\uFFEF]/.test(chunk)
      if (!cjk && cw <= maxW) {
        pushRun(chunk, cw)
        continue
      }
      let buf = '', bw = 0
      const flushBuf = () => {
        if (buf) { pushRun(buf, bw); buf = ''; bw = 0 }
      }
      for (const unit of splitKinsokuUnits(chunk)) {
        const uw = measureMixed(unit, r.font, size)
        if (uw > maxW) {
          flushBuf()
          let sbuf = '', sbw = 0
          for (const seg of segmentGraphemes(unit)) {
            const w = measureMixed(seg, r.font, size)
            if (cur.w + sbw + w > maxW + EPS && sbuf) { pushRun(sbuf, sbw); sbuf = ''; sbw = 0 }
            sbuf += seg; sbw += w
          }
          if (sbuf) pushRun(sbuf, sbw)
          continue
        }
        if (cur.w + bw + uw > maxW + EPS && buf) {
          flushBuf()
        }
        buf += unit
        bw += uw
      }
      flushBuf()
    }
    const last = pushed[pushed.length - 1]
    if (pad > 0 && last) {
      last.piece.padR = pad
      last.piece.w += pad
      last.line.w += pad
    }
  }
  if (cur.pieces.length) lines.push(cur)
  return lines
}
