// 自写 HTML 行内标签（kbd / mark / sub / sup）在 PDF 里的底衬回归。
//
// 2026-11-20：ts PDF 链路对行内 raw HTML 只做 stripTags —— `<kbd>Mod</kbd>`
// 变成裸文本 "Mod"，用户自写的 kbd 样式整块丢失（webview 版靠 SCSS 有边框 +
// 圆角 + 底色）。这里把标签语义翻译成显式 deco 算子（底衬 + 圆角边框），
// 并允许 inline style 覆盖颜色。

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { DecoOp } from '../types'

const HB_URL = 'velo-test:hb-subset.wasm'
const WOFF2_URLS = {
  sans: 'velo-test:sans.woff2',
  bold: 'velo-test:bold.woff2',
  mono: 'velo-test:mono.woff2',
} as const

vi.mock('harfbuzzjs/dist/harfbuzz-subset.wasm?url', () => ({ default: HB_URL }))
vi.mock('../../../../fonts/notosanssc/NotoSansSC-Regular.woff2?url', () => ({ default: WOFF2_URLS.sans }))
vi.mock('../../../../fonts/notosanssc/NotoSansSC-Bold.woff2?url', () => ({ default: WOFF2_URLS.bold }))
vi.mock('../../../../fonts/jetbrainsmono/JetBrainsMono-Regular.woff2?url', () => ({ default: WOFF2_URLS.mono }))

function disk(rel: string): Uint8Array {
  const p = fileURLToPath(new URL(rel, import.meta.url))
  const b = readFileSync(p)
  return new Uint8Array(b.buffer, b.byteOffset, b.byteLength)
}

const BYTES: Record<string, Uint8Array> = {
  [HB_URL]: disk('../../../../../node_modules/harfbuzzjs/dist/harfbuzz-subset.wasm'),
  [WOFF2_URLS.sans]: disk('../../../../fonts/notosanssc/NotoSansSC-Regular.woff2'),
  [WOFF2_URLS.bold]: disk('../../../../fonts/notosanssc/NotoSansSC-Bold.woff2'),
  [WOFF2_URLS.mono]: disk('../../../../fonts/jetbrainsmono/JetBrainsMono-Regular.woff2'),
}

vi.stubGlobal('fetch', vi.fn(async (url: string) => {
  const bytes = BYTES[url]
  if (!bytes) throw new Error(`unexpected fetch: ${url}`)
  return {
    ok: true,
    status: 200,
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  }
}))

const { buildPdf, renderPageDom, serializePdf } = await import('../index')
const { collectNativeHtmlImages, parseNativeHtmlDoc } = await import('../htmlToBlocks')
const { DEFAULT_PDF_LAYOUT_OPTIONS } = await import('../types')
type TextOp = import('../types').TextOp

const MD = [
  '# 快捷键',
  '',
  '按 <kbd>Mod</kbd>+<kbd>B</kbd> 加粗，<kbd>Mod</kbd>+<kbd>I</kbd> 斜体。',
  '',
  '<mark>重点</mark> 与 H<sub>2</sub>O、x<sup>2</sup>。',
  '',
].join('\n')

async function build() {
  const src = { content: MD, currentFilePath: null, lightTheme: 'vitesse-light', darkTheme: 'vitesse-dark' }
  return buildPdf(src, DEFAULT_PDF_LAYOUT_OPTIONS)
}

describe('行内自写 HTML 标签', () => {
  let ops: (DecoOp | TextOp)[]
  beforeAll(async () => {
    const { doc } = await build()
    ops = doc.pages.flatMap(p => p.ops).filter((o): o is DecoOp | TextOp => o.op === 'deco' || o.op === 'text')
  }, 60_000)

  it('kbd 产出带底衬 + 边框的 deco，且文字保留', () => {
    const decos = ops.filter((o): o is DecoOp => o.op === 'deco')
    // Mod / B / Mod / I 四个 kbd + 一个 mark，共 5 个
    expect(decos.length).toBe(5)
    const kbds = decos.slice(0, 4)
    for (const d of kbds) {
      expect(d.fill).toBeTruthy()
      expect(d.stroke).toBeTruthy()
      expect(d.radius).toBeGreaterThan(0)
      expect(d.bottomWidth).toBeGreaterThan(d.width ?? 0)
    }
    // 相邻 <kbd>Mod</kbd>+<kbd>B</kbd> 的底衬框不能重叠，需为 "+" 留出间距
    expect(kbds[0].x + kbds[0].w).toBeLessThan(kbds[1].x)
    // mark：只有底色、无边框
    const mark = decos[4]
    expect(mark.fill).toBeTruthy()
    expect(mark.stroke ?? null).toBeNull()
    const textOps = ops.filter((o): o is TextOp => o.op === 'text')
    const modOp = textOps.find(o => o.text === 'Mod')
    expect(modOp?.font).toBe('mono')
    const texts = textOps.map(o => o.text)
    expect(texts).toContain('Mod')
    expect(texts).toContain('B')
  })

  it('sub/sup 只缩放基线偏移，不产生底衬算子', () => {
    // H<sub>2</sub>O / x<sup>2</sup> 的 2 是纯文字 run（scale=0.75 + shiftEm），
    // 不应该出现第三个「无 fill 无 stroke」的框。
    const decos = ops.filter((o): o is DecoOp => o.op === 'deco')
    expect(decos.every(d => d.fill || d.stroke)).toBe(true)
  })

  it('inline style 能覆盖 kbd 颜色', async () => {
    const src = {
      content: '按 <kbd style="background:#ffe4e6;color:#c0392b;border-color:#c0392b">Del</kbd> 删除。',
      currentFilePath: null, lightTheme: 'vitesse-light', darkTheme: 'vitesse-dark',
    }
    const { doc } = await buildPdf(src, DEFAULT_PDF_LAYOUT_OPTIONS)
    const decos = doc.pages.flatMap(p => p.ops).filter((o): o is DecoOp => o.op === 'deco')
    expect(decos.length).toBe(1)
    expect(decos[0].fill?.toLowerCase()).toBe('#ffe4e6')
    expect(decos[0].stroke?.toLowerCase()).toBe('#c0392b')
  }, 60_000)

  it('产物可正常序列化成 PDF 字节', async () => {
    const { doc } = await build()
    const bytes = await serializePdf(doc)
    expect(bytes.length).toBeGreaterThan(1000)
  }, 60_000)

  it('abbr 产出点状下划线、details 与 pre 产出原生矢量块、斜体设置 italic 标记', async () => {
    const src = {
      content: [
        '*斜体* 与 <abbr title="Cascading Style Sheets">CSS</abbr>。',
        '',
        '<details><summary>点击展开</summary><p>折叠正文</p></details>',
        '',
        '<pre><code>const x = 1\nconst y = 2</code></pre>',
      ].join('\n'),
      currentFilePath: null, lightTheme: 'vitesse-light', darkTheme: 'vitesse-dark',
    }
    const { doc } = await buildPdf(src, DEFAULT_PDF_LAYOUT_OPTIONS)
    const allOps = doc.pages.flatMap(p => p.ops)
    expect(allOps.some(o => o.op === 'text' && o.text.includes('斜体') && o.italic === true)).toBe(true)
    expect(allOps.some(o => o.op === 'line' && o.dotted === true)).toBe(true)
    expect(allOps.some(o => o.op === 'path' && o.d.includes('M2.5 5'))).toBe(true)
    const detailsBox = allOps.find((o): o is DecoOp => o.op === 'deco' && o.w > 200)
    expect(detailsBox).toBeDefined()
    const summaryOp = allOps.find((o): o is TextOp => o.op === 'text' && o.text === '点击展开')
    const bodyOp = allOps.find((o): o is TextOp => o.op === 'text' && o.text.includes('折叠正文'))
    expect(summaryOp).toBeDefined()
    expect(bodyOp).toBeDefined()
    // 摘要与正文均包裹在同一折叠卡片容器内
    expect(summaryOp!.y).toBeGreaterThanOrEqual(detailsBox!.y)
    expect(summaryOp!.y).toBeLessThanOrEqual(detailsBox!.y + detailsBox!.h)
    expect(bodyOp!.y).toBeGreaterThanOrEqual(detailsBox!.y)
    expect(bodyOp!.y).toBeLessThanOrEqual(detailsBox!.y + detailsBox!.h)
    const monoText = allOps.filter((o): o is TextOp => o.op === 'text' && o.font === 'mono').map(o => o.text).join('')
    expect(monoText).toContain('const x = 1')
    expect(monoText).toContain('const y = 2')
    expect(allOps.some(o => o.op === 'fragment')).toBe(false)
  }, 60_000)

  it('跨空行 <details> 将带 <abbr> 的正文包裹进同一折叠卡片且保留点状下划线', async () => {
    const src = {
      content: [
        '<details>',
        '<summary>点击展开</summary>',
        '',
        '带标题的缩写：<abbr title="Cascading Style Sheets">CSS</abbr>',
        '',
        '</details>',
      ].join('\n'),
      currentFilePath: null, lightTheme: 'vitesse-light', darkTheme: 'vitesse-dark',
    }
    const { doc } = await buildPdf(src, DEFAULT_PDF_LAYOUT_OPTIONS)
    const allOps = doc.pages.flatMap(p => p.ops)
    const detailsBox = allOps.find((o): o is DecoOp => o.op === 'deco' && o.w > 200)
    expect(detailsBox).toBeDefined()
    const summaryOp = allOps.find((o): o is TextOp => o.op === 'text' && o.text === '点击展开')
    const abbrLabelOp = allOps.find((o): o is TextOp => o.op === 'text' && o.text.includes('带标题的缩写'))
    const cssOp = allOps.find((o): o is TextOp => o.op === 'text' && o.text.includes('CSS'))
    expect(summaryOp).toBeDefined()
    expect(abbrLabelOp).toBeDefined()
    expect(cssOp).toBeDefined()
    for (const op of [summaryOp!, abbrLabelOp!, cssOp!]) {
      expect(op.y).toBeGreaterThanOrEqual(detailsBox!.y)
      expect(op.y).toBeLessThanOrEqual(detailsBox!.y + detailsBox!.h)
    }
    expect(allOps.some(o => o.op === 'line' && o.dotted === true)).toBe(true)
  }, 60_000)

  it('collectNativeHtmlImages 解析 style="zoom:33%" 与小数 zoom', () => {
    const body = parseNativeHtmlDoc(
      '<img src="assets/a.png" alt="a" style="zoom:33%;"><img src="assets/b.png" style="zoom: 0.5">',
    )
    expect(body).not.toBeNull()
    const imgs = collectNativeHtmlImages(body!)
    expect(imgs).toHaveLength(2)
    expect(imgs[0].zoom).toBeCloseTo(0.33, 4)
    expect(imgs[1].zoom).toBeCloseTo(0.5, 4)
  })

  it('复用主编辑器解析链：支持 <u> 下划线、^上标^、~下标~ 与 CJK 粗体', async () => {
    const src = {
      content: '<u>下划线</u> x^2^ H~2~O **中文：**正文',
      currentFilePath: null, lightTheme: 'vitesse-light', darkTheme: 'vitesse-dark',
    }
    const { doc } = await buildPdf(src, DEFAULT_PDF_LAYOUT_OPTIONS)
    const allOps = doc.pages.flatMap(p => p.ops)
    const textOps = allOps.filter((o): o is TextOp => o.op === 'text')
    expect(textOps.some(o => o.text.includes('下划线'))).toBe(true)
    expect(allOps.some(o => o.op === 'line' && !o.dotted)).toBe(true)
    expect(textOps.some(o => o.text.includes('中文：') && o.font === 'bold')).toBe(true)
    expect(textOps.some(o => o.text.includes('正文'))).toBe(true)
  }, 60_000)

  it('正文断行遵守 CJK 避头尾禁则（句号 / 逗号不打头，开引号 / 左括号不滞尾）', async () => {
    const para = '在研发 DeepSeek-V2 时，结合了低秩近似 (Low-Rank Approximation) 理论，引入了“潜在空间 (Latent Space)”的概念，从而正式提出了 MLA。此外，**MLA**。'
    const src = {
      content: para,
      currentFilePath: null, lightTheme: 'vitesse-light', darkTheme: 'vitesse-dark',
    }
    const built = await buildPdf(src, DEFAULT_PDF_LAYOUT_OPTIONS)
    const NO_START = /^[。，、；：？！』」】》〉）｝”’.,;:?!)\]}]/
    const NO_END = /[（【《〈「『“‘([]$/
    // 扫描多个不同版心宽度，确保任何换行位置均不违反避头尾禁则
    for (const marginH of [16, 22, 28, 34, 40, 46, 52]) {
      const doc = built.relayout({
        ...DEFAULT_PDF_LAYOUT_OPTIONS,
        margins: { horizontal: marginH, vertical: 18 },
        showFooter: false,
      })
      const byY = new Map<number, TextOp[]>()
      for (const op of doc.pages.flatMap(p => p.ops)) {
        if (op.op !== 'text') continue
        const key = Math.round(op.y * 10)
        const arr = byY.get(key) ?? []
        arr.push(op)
        byY.set(key, arr)
      }
      for (const lineOps of byY.values()) {
        lineOps.sort((a, b) => a.x - b.x)
        const lineText = lineOps.map(o => o.text).join('').trim()
        if (!lineText) continue
        expect(NO_START.test(lineText), `marginH=${marginH} 行首出现禁则标点: "${lineText}"`).toBe(false)
        expect(NO_END.test(lineText), `marginH=${marginH} 行尾出现禁则开标点: "${lineText}"`).toBe(false)
      }
    }
  }, 60_000)

  it('PDF 预览中表格边框 SVG 位于表头背景层之上，表头竖向分割线不被遮挡', async () => {
    const md = '| 对比维度 | MHA | MQA | GQA |\n| --- | --- | --- | --- |\n| Q 头数 | h | h | h |'
    const { doc } = await buildPdf(
      { content: md, currentFilePath: null, lightTheme: 'vitesse-light', darkTheme: 'vitesse-dark' },
      DEFAULT_PDF_LAYOUT_OPTIONS,
    )
    const pageDom = renderPageDom(doc, 0, 1)
    const children = Array.from(pageDom.children)
    const svgIdx = children.findIndex(el => el.tagName.toLowerCase() === 'svg')
    expect(svgIdx).toBeGreaterThan(0)
    // 表头背景 rect（div）必须排在边框 SVG 之前
    const headerRectIdx = children.findIndex(
      el => el.tagName.toLowerCase() === 'div' && (el as HTMLElement).style.background !== '',
    )
    expect(headerRectIdx).toBeGreaterThanOrEqual(0)
    expect(svgIdx).toBeGreaterThan(headerRectIdx)
    const lines = pageDom.querySelectorAll('svg line')
    expect(lines.length).toBeGreaterThanOrEqual(5)
  }, 60_000)

  it('PDF 暗色模式：页面 DOM 铺深底，且导出 PDF 流首部输出整页深色背景矩形', async () => {
    const { doc } = await buildPdf(
      { content: '# 暗色标题\n\n正文内容。', currentFilePath: null, lightTheme: 'vitesse-light', darkTheme: 'vitesse-dark' },
      { ...DEFAULT_PDF_LAYOUT_OPTIONS, dark: true },
    )
    const pageDom = renderPageDom(doc, 0, 1)
    expect(pageDom.style.background).toBeTruthy()
    expect(pageDom.style.background).not.toBe('rgb(255, 255, 255)')
    const bytes = await serializePdf(doc)
    const pdfStr = new TextDecoder('latin1').decode(bytes)
    // DARK.pageBg = '#1e1e1e' → 0.118 0.118 0.118 rg + 0 0 595.28 841.89 re f
    expect(pdfStr).toContain('0.118 0.118 0.118 rg\n0 0 595.28 841.89 re f')
  }, 60_000)
})
