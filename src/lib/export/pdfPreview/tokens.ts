// 版式设计令牌与字体度量。
//
// 颜色 / 字号 / 行高的值取自 exportStyles.scss 与 _editor-*.scss，
// PDF 预览也必须从同一份令牌派生，不能另写一套常量（否则必然漂移）。
//
// 字体度量（FONT_META）不再是静态资产：由 fontSubset.ts 在 buildPdf() 阶段
// 按文档字符集运行时子集化 + 解析注入（installFontSet）。布局 / 序列化开始前
// 必须已注入；未注入时 glyph() 会抛错而不是静默画错字。

import { encodeExportDiag } from '../diagnostics'
import type { FontKey, FontRole, PdfLayoutOptions } from './types'
import { segmentGraphemes, type FontMeta, type FontSet, type Type3FontData } from './fontSubset'
import { MM_TO_PT, PDF_PAPER_SIZES } from './types'

export type { FontMeta, Type3FontData } from './fontSubset'
export { segmentGraphemes } from './fontSubset'

let activeFonts: FontSet | null = null
/** 当前字体集槽位 → PDF 资源名（F1..Fn）。默认三套固定占 F1/F2/F3，扩展槽位顺延。 */
export const FONT_RES: Record<FontKey, string> = { sans: 'F1', bold: 'F2', mono: 'F3' }
/** 预览侧 @font-face 的字体族名（仅打包字体用；系统字体由 SubsetFont.previewCss 直出）。 */
export const FONT_FAMILY: Record<FontKey, string> = {
  sans: 'VeloPdfSans', bold: 'VeloPdfBold', mono: 'VeloPdfMono',
}

function rebuildFontMaps(set: FontSet): void {
  for (const k of Object.keys(FONT_RES)) delete FONT_RES[k]
  for (const k of Object.keys(FONT_FAMILY)) delete FONT_FAMILY[k]
  const ordered = [
    ...(['sans', 'bold', 'mono'].filter(k => k in set.slots)),
    ...Object.keys(set.slots).filter(k => k !== 'sans' && k !== 'bold' && k !== 'mono'),
  ]
  ordered.forEach((slotKey, idx) => {
    FONT_RES[slotKey] = `F${idx + 1}`
    if (slotKey === 'sans') FONT_FAMILY[slotKey] = 'VeloPdfSans'
    else if (slotKey === 'bold') FONT_FAMILY[slotKey] = 'VeloPdfBold'
    else if (slotKey === 'mono') FONT_FAMILY[slotKey] = 'VeloPdfMono'
    else FONT_FAMILY[slotKey] = `VeloPdfSlot_${idx + 1}`
  })
}

/** 注入运行时子集字体（buildPdf 调）。同一份字节供预览 @font-face 与 PDF 嵌入。 */
export function installFontSet(set: FontSet): void {
  activeFonts = set
  rebuildFontMaps(set)
}

export function fontSet(): FontSet {
  if (!activeFonts) throw new Error(encodeExportDiag('ERR_PDF_FONTS_NOT_READY'))
  return activeFonts
}

/** 当前字体集全部槽位键（与 FONT_RES 分配顺序一致）。 */
export function fontSlotKeys(): FontKey[] {
  const s = fontSet()
  return [
    ...(['sans', 'bold', 'mono'].filter(k => k in s.slots)),
    ...Object.keys(s.slots).filter(k => k !== 'sans' && k !== 'bold' && k !== 'mono'),
  ]
}

export function fontMeta(): Record<FontKey, FontMeta> {
  const s = fontSet()
  const out: Record<string, FontMeta> = {}
  for (const [k, v] of Object.entries(s.slots)) out[k] = v.meta
  return out
}

/** 当前子集 TTF 字节（PDF FontFile2 嵌入用）。 */
export function loadFontBytes(): Promise<Record<FontKey, Uint8Array>> {
  const s = fontSet()
  const out: Record<string, Uint8Array> = {}
  for (const [k, v] of Object.entries(s.slots)) out[k] = v.ttf
  return Promise.resolve(out)
}

/** 查询槽位是否为 Type3 彩色字体，返回其 Type3 数据（普通 CIDFont 返回 undefined）。 */
export function type3FontData(font: FontKey): Type3FontData | undefined {
  return activeFonts?.slots[font]?.type3
}

/** 按槽位类型把 gid 序列编码为 PDF 十六进制字符串：Type3 为单字节 2 位 hex，CIDFont 为 2 字节 4 位 hex。 */
export function encodeGidsHex(font: FontKey, gids: number[]): string {
  const pad = type3FontData(font) ? 2 : 4
  return gids.map(g => g.toString(16).toUpperCase().padStart(pad, '0')).join('')
}

/**
 * 公式矢量用的 KaTeX 子集族（按需，见 katexVector.ts）。
 * 与正文三套一样走全局注入：多文档缓存命中时由 layout() 重新 install。
 */
export interface FormulaFontEntry {
  /** 族名（Main-Regular / Math-Italic / Size2-Regular ...） */
  key: string
  meta: FontMeta
  ttf: Uint8Array
}

let activeFormulaFonts: FormulaFontEntry[] = []

export function installFormulaFonts(list: FormulaFontEntry[]): void {
  activeFormulaFonts = list
}

export function formulaFontList(): FormulaFontEntry[] {
  return activeFormulaFonts
}

export interface GlyphHit {
  ch: string
  font: FontKey
  gid: number
  /** 1000 单位字宽 */
  w: number
}

const missing = new Set<string>()

export function resetMissingGlyphs(): void { missing.clear() }
export function drainMissingGlyphs(): string[] { return [...missing] }

/**
 * 任务列表勾选符：NotoSansSC 没有 U+2610/U+2611，JetBrainsMono 有同形的
 * □ / ✓。不做替换会整片出现 '?'。
 */
const SUBSTITUTES: Record<string, [string, FontKey]> = {
  '☐': ['□', 'mono'], '☑': ['✓', 'mono'],
  '■': ['■', 'mono'], '▲': ['▲', 'mono'], '●': ['●', 'mono'], '○': ['○', 'mono'],
}

/** 变体选择符（VS15/VS16）与零宽连接符（ZWJ）：本身无独立字形，不占宽、不报缺字。 */
const IGNORABLE_JOINERS = new Set(['\uFE0E', '\uFE0F', '\u200D'])

/** 查询同字体内两个相邻 gid 的 1000 单位水平字距微调（GPOS / kern）。 */
function kernOf(font: FontKey, leftGid: number, rightGid: number): number {
  return activeFonts?.slots[font]?.meta.kern?.[`${leftGid},${rightGid}`] ?? 0
}

/** 查多码点序列（ZWJ emoji / 国旗 / 肤色修饰 / 按键序列等）在 Type3 槽位中的整簇命中。 */
function lookupSequenceGlyph(seq: string, preferred: FontKey): GlyphHit | null {
  const s = fontSet()
  const slots = s.slots
  const check = (keys: string[]): GlyphHit | null => {
    for (const slotKey of keys) {
      const slot = slots[slotKey]
      if (!slot?.type3) continue
      const hit = slot.meta.chars[seq]
      if (hit) return { ch: seq, font: slotKey, gid: hit[0], w: hit[1] }
    }
    return null
  }
  const ownChain = preferred === 'sans' || preferred === 'bold' || preferred === 'mono'
    ? s.chains[preferred]
    : preferred in slots ? [preferred] : s.chains.sans
  return check(ownChain) ?? check(s.chains.sans)
}

/**
 * 字符 → glyph。
 *
 * 解析顺序：
 *   0. 若 preferColor=true（紧跟 U+FE0F），优先命中 Type3 彩色槽位（避免被单色正文字体截胡）
 *   1. preferred 对应的字体链（按用户 CSS 栈顺序 + 系统兜底）
 *   2. 其余逻辑角色链（sans → mono）
 *   3. 同形替换（如非 Tauri 环境下 ☑→✓）
 *   4. '?' 并记账给 missingGlyphs
 */
export function glyph(ch: string, preferred: FontKey, preferColor = false): GlyphHit {
  if (IGNORABLE_JOINERS.has(ch)) {
    return { ch: '', font: preferred, gid: 0, w: 0 }
  }
  if (ch.length > 1) {
    const seqHit = lookupSequenceGlyph(ch, preferred)
    if (seqHit) return seqHit
  }
  const s = fontSet()
  const slots = s.slots

  const chainOf = (roleOrKey: FontKey): string[] => {
    if (roleOrKey === 'sans' || roleOrKey === 'bold' || roleOrKey === 'mono') {
      return s.chains[roleOrKey]
    }
    return roleOrKey in slots ? [roleOrKey] : s.chains.sans
  }

  // 空白 / 控制字符统一当空格，不进缺字统计，也不污染 ToUnicode。
  // 宽度必须取**所在角色主字体**的空格：等宽字体空格通常 600/1000，
  // 比例字体约 224–330/1000，避免代码块缩进错位。
  if (/\s/.test(ch)) {
    const primary = chainOf(preferred)[0] ?? 'sans'
    const own = slots[primary]?.meta.chars[' ']
    if (own) return { ch: ' ', font: primary, gid: own[0], w: own[1] }
    for (const k of s.chains.sans) {
      const sp = slots[k]?.meta.chars[' ']
      if (sp) return { ch: ' ', font: k, gid: sp[0], w: sp[1] }
    }
    return { ch: ' ', font: primary, gid: 1, w: 250 }
  }

  // 0. 显式请求彩色 emoji 呈现（base + U+FE0F）：优先查 Type3 彩色槽位
  if (preferColor) {
    for (const slotKey of chainOf(preferred)) {
      const slot = slots[slotKey]
      if (!slot?.type3) continue
      const hit = slot.meta.chars[ch]
      if (hit) return { ch, font: slotKey, gid: hit[0], w: hit[1] }
    }
    for (const slotKey of s.chains.sans) {
      const slot = slots[slotKey]
      if (!slot?.type3) continue
      const hit = slot.meta.chars[ch]
      if (hit) return { ch, font: slotKey, gid: hit[0], w: hit[1] }
    }
  }

  // 1. 先按首选角色链查找（含用户字体栈 + Rust 兜底字体）
  for (const slotKey of chainOf(preferred)) {
    const hit = slots[slotKey]?.meta.chars[ch]
    if (hit) return { ch, font: slotKey, gid: hit[0], w: hit[1] }
  }

  // 2. 跨角色兜底（sans → mono）
  const fallbackRoles: FontRole[] = preferred === 'sans'
    ? ['mono']
    : preferred === 'mono'
      ? ['sans']
      : ['sans', 'mono']
  for (const role of fallbackRoles) {
    for (const slotKey of s.chains[role]) {
      const hit = slots[slotKey]?.meta.chars[ch]
      if (hit) return { ch, font: slotKey, gid: hit[0], w: hit[1] }
    }
  }

  // 3. 同形替换（如非 Tauri 环境下 ☑ → ✓）
  const sub = SUBSTITUTES[ch]
  if (sub) {
    for (const slotKey of chainOf(sub[1])) {
      const hit = slots[slotKey]?.meta.chars[sub[0]]
      if (hit) return { ch: sub[0], font: slotKey, gid: hit[0], w: hit[1] }
    }
  }

  // 4. 实在没有：记入缺字并画 '?'
  missing.add(ch)
  for (const slotKey of s.chains.sans) {
    const q = slots[slotKey]?.meta.chars['?']
    if (q) return { ch: '?', font: slotKey, gid: q[0], w: q[1] }
  }
  return { ch: '?', font: s.chains.sans[0] ?? 'sans', gid: 1, w: 500 }
}

/** 把单个字素簇解析为一个或多个 GlyphHit（多码点 emoji 优先整簇命中 Type3，未命中则逐码点降级）。 */
function resolveGrapheme(seg: string, preferred: FontKey): { hit: GlyphHit; displayText: string }[] {
  const cps = [...seg]
  if (cps.length === 1) {
    if (IGNORABLE_JOINERS.has(cps[0])) return []
    const hit = glyph(cps[0], preferred, false)
    return [{ hit, displayText: hit.ch }]
  }
  // 1. 整簇命中（Rust rustybuzz shaping 产出的 ZWJ / 国旗 / 肤色 / 按键 Type3 字形）
  const seqHit = lookupSequenceGlyph(seg, preferred)
  if (seqHit) return [{ hit: seqHit, displayText: seg }]
  // 2. base + VS16 (⚠️ / ❤️)：单基字形优先走 Type3 彩色槽位，预览文本保留 VS16
  if (cps.length === 2 && cps[1] === '\uFE0F') {
    const hit = glyph(cps[0], preferred, true)
    return [{ hit, displayText: `${hit.ch}\uFE0F` }]
  }
  if (cps.length === 2 && cps[1] === '\uFE0E') {
    const hit = glyph(cps[0], preferred, false)
    return [{ hit, displayText: hit.ch }]
  }
  // 3. 未命中整簇（如非 Tauri 或系统字库缺该序列）：逐码点降级，跳过不可见连接符/变体选择符
  const out: { hit: GlyphHit; displayText: string }[] = []
  for (let i = 0; i < cps.length; i++) {
    if (IGNORABLE_JOINERS.has(cps[i])) continue
    const preferColor = cps[i + 1] === '\uFE0F'
    const hit = glyph(cps[i], preferred, preferColor)
    out.push({ hit, displayText: preferColor ? `${hit.ch}\uFE0F` : hit.ch })
  }
  return out
}

export interface EncodedRun {
  font: FontKey
  gids: number[]
  /** 可选字距微调表（1000 单位，长度 = gids.length - 1）；全 0 时省略 */
  kerns?: number[]
  text: string
  /** 未乘字号的 1000 单位宽度（含字距微调） */
  units: number
}

/**
 * 字符串 → 按「实际解析到的字体」分组的 gid 序列（支持多码点 emoji 集群与 GPOS/kern 字距微调）。
 *
 * 不能直接 `encode(text, preferred)`：glyph() 遇到缺字会回退 sans，遇到 ⌘
 * 会切 mono。若整段都标成 preferred，PDF 用 preferred 字体画回退字符的 gid
 * 就是错字。这里把连续同源字符切段，layoutEngine 一段产一个 TextOp。
 */
export function encodeMixed(text: string, preferred: FontKey): EncodedRun[] {
  const runs: (EncodedRun & { _kerns: number[]; _hasKern: boolean })[] = []
  for (const seg of segmentGraphemes(text)) {
    for (const { hit: g, displayText } of resolveGrapheme(seg, preferred)) {
      const last = runs[runs.length - 1]
      if (last && last.font === g.font) {
        const k = kernOf(g.font, last.gids[last.gids.length - 1], g.gid)
        last._kerns.push(k)
        if (k !== 0) last._hasKern = true
        last.gids.push(g.gid)
        last.text += displayText
        last.units += g.w + k
      } else {
        runs.push({
          font: g.font,
          gids: [g.gid],
          text: displayText,
          units: g.w,
          _kerns: [],
          _hasKern: false,
        })
      }
    }
  }
  return runs.map(({ font, gids, text: t, units, _kerns, _hasKern }) =>
    _hasKern ? { font, gids, kerns: _kerns, text: t, units } : { font, gids, text: t, units },
  )
}

/** 字符串宽度（pt），与 encodeMixed 完全同源（含多码点集群与字距微调） */
export function measure(text: string, font: FontKey, size: number): number {
  return measureMixed(text, font, size)
}

/** 与 encodeMixed 完全同源的宽度（含缺字回退、多码点集群与字距微调） */
export function measureMixed(text: string, preferred: FontKey, size: number): number {
  let units = 0
  let prevFont: FontKey | null = null
  let prevGid = 0
  for (const seg of segmentGraphemes(text)) {
    for (const { hit: g } of resolveGrapheme(seg, preferred)) {
      if (prevFont === g.font) units += kernOf(g.font, prevGid, g.gid)
      units += g.w
      prevFont = g.font
      prevGid = g.gid
    }
  }
  return units / 1000 * size
}

/** CSS 颜色 → PDF "r g b" 三分量。支持 #rgb / #rrggbb / rgb(...) */
export function colorToRgb(value: string): string {
  const s = value.trim()
  let r: number, g: number, b: number
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(s)
  if (hex) {
    const h = hex[1].length === 3 ? hex[1].split('').map(c => c + c).join('') : hex[1]
    const v = parseInt(h, 16)
    r = (v >> 16) & 255; g = (v >> 8) & 255; b = v & 255
  } else {
    const nums = /^rgba?\(([^)]+)\)/i.exec(s)?.[1]
    if (!nums) return '0 0 0'
    const parts = nums.split(',').map(n => parseFloat(n))
    r = parts[0] || 0; g = parts[1] || 0; b = parts[2] || 0
  }
  const f = (n: number) => (Math.round(n / 255 * 1000) / 1000).toString()
  return `${f(r)} ${f(g)} ${f(b)}`
}

export interface Tokens {
  ink: string
  muted: string
  link: string
  codeBg: string
  codeInk: string
  quoteBorder: string
  hr: string
  h2Border: string
  tocBorder: string
  tocBg: string
  tableBorder: string
  highlight: string
  inlineBg: string
  kbdBg: string
  kbdBorder: string
  kbdInk: string
  pageBg: string
  /**
   * 脚注描述色。webview 侧 `.footnote-content` 是正文色 opacity:0.6，
   * 这里按 pageBg 预混出等价实色，避免 PDF 额外 alpha。
   */
  footnoteInk: string
  /** 脚注回链 ↩：webview 侧是主色 opacity:0.6，同样预混成实色。 */
  footnoteBack: string
  /** 主题主色（脚注引用端 / 回链；编辑器 primaryColor）。 */
  primary: string
}

/** 对齐 _editor-typography.scss / _editor-code.scss / _editor-alerts.scss 的导出侧取值 */
const LIGHT: Tokens = {
  ink: '#333333', muted: '#666666', link: '#576b95',
  codeBg: '#f6f6f6', codeInk: '#24292e', quoteBorder: '#cccccc',
  hr: '#dddddd', h2Border: '#eeeeee', tocBorder: '#0F4C81',
  tocBg: '#fcfcfc', tableBorder: '#dddddd', highlight: '#fff3a3',
  inlineBg: '#f0f0f0', kbdBg: '#f6f8fa', kbdBorder: '#d0d7de', kbdInk: '#24292f',
  pageBg: '#ffffff',
  footnoteInk: '#848484', footnoteBack: '#78aae8', primary: '#1F71D9',
}

const DARK: Tokens = {
  ink: '#d4d4d4', muted: '#9a9a9a', link: '#8ab4f8',
  codeBg: '#252526', codeInk: '#d4d4d4', quoteBorder: '#555555',
  hr: '#444444', h2Border: '#3a3a3a', tocBorder: '#4a90d9',
  tocBg: '#1f1f1f', tableBorder: '#444444', highlight: '#6b5a15',
  inlineBg: '#333333', kbdBg: '#21262d', kbdBorder: '#444c56', kbdInk: '#c9d1d9',
  pageBg: '#1e1e1e',
  footnoteInk: '#959595', footnoteBack: '#416fa5', primary: '#6aa3e0',
}

function hexToRgb(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return null
  const v = parseInt(m[1], 16)
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255]
}

/** 把 color 按 alpha 叠到 bg 上返回实色（PDF 没有 CSS alpha，必须预混）。 */
function mixOn(color: string, bg: string, alpha: number): string {
  const c = hexToRgb(color)
  const b = hexToRgb(bg)
  if (!c || !b) return color
  const ch = (i: number) => Math.round(c[i] * alpha + b[i] * (1 - alpha))
  return `#${[ch(0), ch(1), ch(2)].map(v => v.toString(16).padStart(2, '0')).join('')}`
}

export function tokensOf(opts: PdfLayoutOptions): Tokens {
  const base = opts.dark ? DARK : LIGHT
  const primary = opts.primaryColor || base.primary
  return {
    ...base,
    primary,
    // webview 的 opacity:0.6 是相对 pageBg 的，主色可配 → 这里实时预混。
    footnoteInk: mixOn(base.ink, base.pageBg, 0.6),
    footnoteBack: mixOn(primary, base.pageBg, 0.6),
  }
}

export const ALERT_COLORS: Record<string, string> = {
  note: '#0969da', tip: '#1a7f37', important: '#8250df',
  warning: '#bf8700', caution: '#cf222e',
}

export const ALERT_COLORS_DARK: Record<string, string> = {
  note: '#58a6ff', tip: '#3fb950', important: '#a371f7',
  warning: '#d29922', caution: '#f85149',
}

export const ALERT_LABELS: Record<string, string> = {
  note: 'Note', tip: 'Tip', important: 'Important',
  warning: 'Warning', caution: 'Caution',
}

/** GitHub Octicon 16×16 矢量路径，与 src/styles/_editor-alerts.scss 保持一致 */
export const ALERT_ICONS: Record<string, { d: string; evenOdd?: boolean }> = {
  note: {
    evenOdd: true,
    d: 'M0 8a8 8 0 1 1 16 0A8 8 0 0 1 0 8Zm8-6.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM6.5 7.75A.75.75 0 0 1 7.25 7h1a.75.75 0 0 1 .75.75v2.75h.25a.75.75 0 0 1 0 1.5h-2a.75.75 0 0 1 0-1.5h.25v-2h-.25a.75.75 0 0 1-.75-.75ZM8 6a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z',
  },
  tip: {
    d: 'M8 1.5c-2.363 0-4 1.69-4 3.75 0 .984.424 1.625.984 2.304l.214.253c.223.264.47.556.673.848.284.411.537.896.621 1.49a.75.75 0 0 1-1.484.211c-.04-.282-.163-.547-.37-.847a8.456 8.456 0 0 0-.542-.68c-.084-.1-.173-.205-.268-.32C3.201 7.75 2.5 6.766 2.5 5.25 2.5 2.31 4.863 0 8 0s5.5 2.31 5.5 5.25c0 1.516-.701 2.5-1.328 3.259-.095.115-.184.22-.268.319-.207.245-.383.453-.541.681-.208.3-.33.565-.37.847a.751.751 0 0 1-1.485-.212c.084-.593.337-1.078.621-1.489.203-.292.45-.584.673-.848.075-.088.147-.173.213-.253.561-.679.985-1.32.985-2.304 0-2.06-1.637-3.75-4-3.75ZM5.75 12h4.5a.75.75 0 0 1 0 1.5h-4.5a.75.75 0 0 1 0-1.5ZM6 15.25a.75.75 0 0 1 .75-.75h2.5a.75.75 0 0 1 0 1.5h-2.5a.75.75 0 0 1-.75-.75Z',
  },
  important: {
    d: 'M0 1.75C0 .784.784 0 1.75 0h12.5C15.216 0 16 .784 16 1.75v9.5A1.75 1.75 0 0 1 14.25 13H8.06l-2.573 2.573A1.458 1.458 0 0 1 3 14.543V13H1.75A1.75 1.75 0 0 1 0 11.25Zm1.75-.25a.25.25 0 0 0-.25.25v9.5c0 .138.112.25.25.25h2a.75.75 0 0 1 .75.75v2.19l2.72-2.72a.749.749 0 0 1 .53-.22h6.5a.25.25 0 0 0 .25-.25v-9.5a.25.25 0 0 0-.25-.25Zm7 2.25v2.5a.75.75 0 0 1-1.5 0v-2.5a.75.75 0 0 1 1.5 0ZM9 9a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z',
  },
  warning: {
    evenOdd: true,
    d: 'M6.457 1.047c.659-1.234 2.427-1.234 3.086 0l6.082 11.378A1.75 1.75 0 0 1 14.082 15H1.918a1.75 1.75 0 0 1-1.543-2.575Zm1.763.707a.25.25 0 0 0-.44 0L1.698 13.132a.25.25 0 0 0 .22.368h12.164a.25.25 0 0 0 .22-.368Zm.53 3.996v2.996a.75.75 0 0 1-1.5 0V5.75a.75.75 0 0 1 1.5 0ZM9 11a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z',
  },
  caution: {
    d: 'M4.47.22A.749.749 0 0 1 5 0h6c.199 0 .389.079.53.22l4.25 4.25c.141.14.22.331.22.53v6a.749.749 0 0 1-.22.53l-4.25 4.25A.749.749 0 0 1 11 16H5a.749.749 0 0 1-.53-.22L.22 11.53A.749.749 0 0 1 0 11V5c0-.199.079-.389.22-.53Zm.84 1.28L1.5 5.31v5.38l3.81 3.81h5.38l3.81-3.81V5.31L10.69 1.5ZM8 4a.75.75 0 0 1 .75.75v3.5a.75.75 0 0 1-1.5 0v-3.5A.75.75 0 0 1 8 4Zm0 8a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z',
  },
}

/** 用户面板值（mm）→ 布局用 pt；纸张尺寸由 opts.paperSize 决定（默认 A4） */
export function layoutGeometry(opts: PdfLayoutOptions) {
  const m = opts.margins
  const paper = PDF_PAPER_SIZES[opts.paperSize ?? 'a4'] ?? PDF_PAPER_SIZES.a4
  return {
    pageWidth: paper.width,
    pageHeight: paper.height,
    marginTop: m.vertical * MM_TO_PT,
    marginRight: m.horizontal * MM_TO_PT,
    marginBottom: m.vertical * MM_TO_PT,
    marginLeft: m.horizontal * MM_TO_PT,
    bodySize: opts.fontSize,
    lineHeight: opts.fontSize * opts.lineHeight,
  }
}
