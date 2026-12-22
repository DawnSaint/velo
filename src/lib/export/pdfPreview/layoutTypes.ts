// 轻量布局引擎的内部与公开 IR 类型及共享小工具。

import type { HtmlTextAlign } from './htmlToBlocks'
import type { Tokens } from './tokens'
import type { FontKey } from './types'

export interface Run {
  text: string
  font: FontKey
  /** 相对传入 base 字号的倍数 */
  scale: number
  /**
   * 左右内边距（pt，单侧）。模拟 CSS inline-block 的 `padding` ——
   * 脚注引用 `.footnote-ref { padding: 0 2px }`。0 / 未设时行为与旧版一致。
   */
  padX?: number
  colorKey?: keyof Tokens
  hex?: string
  hexDark?: string
  bgKey?: keyof Tokens
  strike?: boolean
  /** 下划线（<u>...</u>） */
  underline?: boolean
  /** 斜体（*em* / _em_） */
  italic?: boolean
  /**
   * 自写 HTML 行内标签的底衬样式（kbd / mark / sub / sup / abbr / 自定义标签）。
   * 与 inlineRuns 里合并出的 html 行区域同源，由 htmlInlineDeco() 生成。
   */
  deco?: DecoStyle
  /** 行内富片段（公式 / 图片） */
  fragId?: string
  fragW?: number
  fragH?: number
  /** 外部链接（https:// / mailto: / asset: …）→ PDF /URI 注解 */
  uri?: string
  /** 页内锚点名 → PDF 命名目标跳转 */
  dest?: string
}

/** 自写 HTML 标签的视觉样式（值域与 SCSS / inline style 对齐，颜色由布局时按主题选）。 */
export interface DecoStyle {
  /** 背景填充（用户 inline style 覆盖；未设则按 fillKey 查当前主题令牌） */
  fill?: string
  fillKey?: keyof Tokens
  /** 描边色（用户 inline style 覆盖；未设则按 strokeKey 查当前主题令牌） */
  stroke?: string
  strokeKey?: keyof Tokens
  /** 描边宽度 pt（>0 才画框） */
  strokeWidth?: number
  /** 底边描边宽度 pt（kbd 模拟 CSS border-bottom-width: 2px） */
  bottomWidth?: number
  radius?: number
  /** 盒内水平内边距（相对自身字号 em；同步计入断行占位，避免与相邻字符重叠） */
  padXEm?: number
  /** 盒内垂直内边距（相对自身字号 em） */
  padYEm?: number
  /** 盒外水平呼吸间距（相对自身字号 em；仅推开相邻字符，不撑大边框盒） */
  marginXEm?: number
  /** 相对所在行的字号缩放（sub/sup = 0.75） */
  scale?: number
  /** 点状下划线（<abbr title="..."> 对齐 CSS text-decoration: underline dotted） */
  dottedUnderline?: boolean
  /**
   * 相对基线的纵向偏移 em，向上为负（与 CSS `top` 同号：sup = -0.5、sub = +0.25）。
   * 引擎内部 y 向下，故绘制时按 `baseline + shiftEm * size` 换算。
   */
  shiftEm?: number
}

export type FragMode = 'math' | 'mermaid' | 'image' | 'html'

export interface Block {
  kind: 'para' | 'heading' | 'code' | 'table' | 'listItem' | 'quote' | 'hr' | 'toc' | 'footnote' | 'fragment' | 'spacer' | 'details'
  runs?: Run[]
  /** 嵌套引用段落序列（保留层级深度与分段，替代扁平 runs） */
  quoteItems?: { depth: number; runs: Run[] }[]
  /** <details><summary> 折叠块标题 */
  summary?: string
  /** <details> 内部折叠内容块（在静态 PDF 中随折叠卡片一起包裹展示） */
  detailsBody?: Block[]
  codeLines?: Run[][]
  level?: number
  /** heading / footnoteDefinition 的锚点名（PDF 命名目标） */
  anchor?: string
  depth?: number
  /** 同类列表（ol 或 ul）的独立嵌套层级，对齐 CSS `ol ol` / `ul ul` 选择器 */
  markerDepth?: number
  ordered?: boolean
  ordinal?: number
  checked?: boolean | null
  label?: string
  variant?: string
  fragId?: string
  fragMode?: FragMode
  rows?: Run[][][]
  align?: (string | null)[]
  /** 段落 / 标题水平对齐（如 <div align="center"> 内原生矢量块） */
  textAlign?: HtmlTextAlign
  spacer?: number
}

export interface BlockIR {
  blocks: Block[]
  headings: { level: number; text: string; anchor: string }[]
}

export interface Piece { run: Run; text: string; w: number; frag: boolean; h: number; padX?: number; padR?: number }
export interface Line { pieces: Piece[]; w: number; fragH: number }

export const SANS: FontKey = 'sans'
export const BOLD: FontKey = 'bold'

export function run(text: string, patch: Partial<Run> = {}): Run {
  return { text, font: SANS, scale: 1, colorKey: 'ink', ...patch }
}

export function runColor(r: Run, t: Tokens, dark: boolean): string {
  if (r.hex) return dark ? (r.hexDark ?? r.hex) : r.hex
  return t[r.colorKey ?? 'ink'] ?? t.ink
}

/** run 级水平单侧占位（pt）：显式 padX + deco 盒内 padding 与盒外 margin。 */
export function runPadX(r: Run, size: number): number {
  const decoPad = r.deco?.padXEm !== undefined ? size * (r.deco.padXEm + (r.deco.marginXEm ?? 0)) : 0
  return (r.padX ?? 0) + decoPad
}
