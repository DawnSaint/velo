// 段落间空行在 PDF 预览 / 导出中的垂直留白回归。
//
// remarkPreserveEmptyLine 会把多空行（3+ 个 \n）替换成独立 `<br />` 块；
// 主编辑器将其转为空 <p>（占 1 行 lineHeight + 上下 0.5em margin）。
// layoutEngine 曾把 `<br />` 交给 parseNativeHtmlDoc → trimRunsWhitespace 丢弃，
// 导致 PDF 预览里空行消失、段落挤在一起。

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'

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

const { buildPdf } = await import('../index')
const { DEFAULT_PDF_LAYOUT_OPTIONS } = await import('../types')
const { layoutGeometry } = await import('../tokens')
type TextOp = import('../types').TextOp

const GEO = layoutGeometry(DEFAULT_PDF_LAYOUT_OPTIONS)
const BODY = GEO.bodySize
const LINE_H = GEO.lineHeight

async function paragraphBaselines(content: string) {
  const src = { content, currentFilePath: null, lightTheme: 'vitesse-light', darkTheme: 'vitesse-dark' }
  const { doc } = await buildPdf(src, { ...DEFAULT_PDF_LAYOUT_OPTIONS, showFooter: false })
  const textOps = doc.pages.flatMap(p => p.ops).filter((o): o is TextOp => o.op === 'text')
  return { doc, textOps }
}

describe('PDF 预览保留主编辑器空行', () => {
  it('段落间 1 个空行比普通段间距精确多出 1 个空段落高度（lineHeight + 0.5em）', async () => {
    const plain = await paragraphBaselines('第一段\n\n第二段')
    const withOneBlank = await paragraphBaselines('第一段\n\n\n第二段')

    const plainY1 = plain.textOps.find(o => o.text.includes('第一段'))!.y
    const plainY2 = plain.textOps.find(o => o.text.includes('第二段'))!.y
    const blankY1 = withOneBlank.textOps.find(o => o.text.includes('第一段'))!.y
    const blankY2 = withOneBlank.textOps.find(o => o.text.includes('第二段'))!.y

    const plainDelta = plainY2 - plainY1
    const blankDelta = blankY2 - blankY1

    expect(plainDelta).toBeCloseTo(LINE_H + BODY * 0.5, 4)
    expect(blankDelta - plainDelta).toBeCloseTo(LINE_H + BODY * 0.5, 4)
  }, 60_000)

  it('连续多个空行按空段数量累加高度，且不渲染字面量 <br />', async () => {
    const { textOps } = await paragraphBaselines('甲段\n\n\n\n\n乙段')

    expect(textOps.some(o => o.text.includes('<br'))).toBe(false)
    const y1 = textOps.find(o => o.text.includes('甲段'))!.y
    const y2 = textOps.find(o => o.text.includes('乙段'))!.y
    // 5 个 \n → preserveEmptyLine 注入 2 个 <br /> 空段
    const expected = LINE_H + BODY * 0.5 + 2 * (LINE_H + BODY * 0.5)
    expect(y2 - y1).toBeCloseTo(expected, 4)
  }, 60_000)

  it('文档尾部空行不会翻出多余空白页', async () => {
    const { doc } = await paragraphBaselines('仅有一段\n\n\n\n\n')
    expect(doc.pages.length).toBe(1)
  }, 60_000)
})
