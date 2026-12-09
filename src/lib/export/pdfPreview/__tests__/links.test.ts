// 链接 / 锚点 / 脚注回归：确认 ts 导出 PDF 的链接注解与命名目标真的写进字节。
//
// 之前的问题（2026-11-20）：ts 链路只画文字，从不产出 /Annots —— 目录跳转、
// 脚注互跳、外部链接全部失效（webview 版有 53 条 /Link）。这里用真实 markdown
// 跑完整 buildPdf → writePdf，再解析产物字节断言注解存在。

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it, vi } from 'vitest'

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

const { buildPdf, serializePdf } = await import('../index')

const MD = [
  '# 标题一',
  '',
  '[TOC]',
  '',
  '跳到 [第二节](#第二节) 与 [CommonMark](https://commonmark.org/)。',
  '',
  '脚注引用[^a] 再来一次[^a]。',
  '',
  '## 第二节',
  '',
  '正文。',
  '',
  '[^a]: 脚注内容，含 [链接](https://example.com/)。',
  '',
].join('\n')

async function build() {
  const src = { content: MD, currentFilePath: null, lightTheme: 'vitesse-light', darkTheme: 'vitesse-dark' }
  const opts = {
    margins: { horizontal: 16, vertical: 18 },
    fontSize: 12, lineHeight: 1.75,
    showHeader: false, showFooter: true, headerText: '', dark: false,
  }
  const pdf = await buildPdf(src, opts)
  const bytes = await serializePdf(pdf.doc)
  return { doc: pdf.doc, bytes }
}

describe('PDF 链接注解（/Annots）', () => {
  let bytes: Uint8Array
  let doc: import('../types').PdfDocument
  beforeAll(async () => {
    const res = await build()
    doc = res.doc
    bytes = res.bytes
  }, 60_000)

  const text = () => new TextDecoder('latin1').decode(bytes)

  it('产物里出现 Link 注解与 URI 动作', () => {
    const s = text()
    expect(s).toContain('/Subtype /Link')
    expect(s).toContain('/S /URI')
    expect(s).toContain('https://commonmark.org/')
    expect(s).toContain('https://example.com/')
  })

  it('内部锚点走命名目标：catalog 挂 /Dests，注解用 /Dest', () => {
    const s = text()
    expect(s).toContain('/Type /Catalog')
    expect(s).toMatch(/\/Dests \d+ 0 R/)
    expect(s).toContain('/Dest /h-')
    expect(s).toContain('/Dest /fn-a')
    // 目录项 + 正文内链都指向 heading 锚点（2 条 h- 注解：目录 + 正文内链）
    expect((s.match(/\/Dest \/h-/g) ?? []).length).toBeGreaterThanOrEqual(2)
  })

  it('/Dests 是 Name 字典（key 是 /name 而非字符串），且没有 /Names 包装', () => {
    const s = text()
    // 回归：曾误写成 << (name) [...] >> + << /Names ... >>，pypdf/reader 解析不出映射 → 跳转全失效。
    expect(s).not.toContain('/Names')
    const dict = s.match(/(\d+) 0 obj\n<<\n(\/[^\n]+ \[.+\]\n)+>>/)
    expect(dict, '/Dests 目标字典不存在').toBeTruthy()
    // key 必须是 PDF Name：每个条目行以 '/name [' 开头，不能是 '(name) ['
    const lines = (dict?.[0].match(/^\/[^\n]+ \[.*\]$/gm) ?? [])
    expect(lines.length).toBeGreaterThanOrEqual(3)
    expect(lines.every(l => /^\/[^\s(]+ \[/.test(l))).toBe(true)
  })

  it('每个 /Dest 目标都能在 /Dests 字典里找到（含中文 slug 的 #XX 编码一致）', () => {
    const s = text()
    const keys = new Set(
      [...s.matchAll(/^\/([^\s(]+) \[[^\n]+\]$/gm)].map(m => m[1]),
    )
    const dests = [...s.matchAll(/\/Dest \/([^\s\[\]<>]+)/g)].map(m => m[1])
    expect(dests.length).toBeGreaterThanOrEqual(3)
    for (const d of dests) expect(keys.has(d), `/Dest /${d} 无对应目标`).toBe(true)
  })

  it('每个 /Rect 恰好 4 个数（多块热区拆成多个注解，不能塞进一个 /Rect）', () => {
    const s = text()
    const rects = [...s.matchAll(/\/Rect \[([^\]]+)\]/g)].map(m => m[1].trim().split(/\s+/))
    expect(rects.length).toBeGreaterThanOrEqual(3)
    for (const r of rects) expect(r.length, `/Rect 数字个数=${r.length}`).toBe(4)
  })

  it('页对象带 /Annots 数组', () => {
    const s = text()
    expect(s).toMatch(/\/Type \/Page[^]*?\/Annots \[/)
  })

  it('目录目标指向真实标题位置而非目录自身，脚注回链指向正文引用而非文末定义', () => {
    // 「## 第二节」位于 [TOC] 与正文段落之后，其目标 y 应落在真实标题处而非目录项处
    const h2Dest = doc.destinations['h-第二节']
    expect(h2Dest).toBeTruthy()
    const tocLink = doc.pages[0].ops.find(
      (o): o is import('../types').LinkOp => o.op === 'link' && o.dest === 'h-第二节',
    )
    expect(tocLink).toBeTruthy()
    expect(h2Dest.y).toBeGreaterThan((tocLink?.rects[0].y ?? Infinity) + 20)

    // 脚注回链 fnref-a 指向正文引用处（在文末脚注定义 fn-a 之前）
    const fnDef = doc.destinations['fn-a']
    const fnRef = doc.destinations['fnref-a']
    expect(fnDef).toBeTruthy()
    expect(fnRef).toBeTruthy()
    expect(fnRef.y).toBeLessThan(fnDef.y - 20)
  })

  it('raw-html 富片段提取的 links 在 relayout / writePdf 中产出内部锚点与外部 /URI 注解', async () => {
    const { relayout } = await import('../layoutEngine')
    const { writePdf } = await import('../pdfWriter')
    const { DEFAULT_PDF_LAYOUT_OPTIONS } = await import('../types')
    const fr = {
      id: 'fr-html',
      kind: 'image' as const,
      w: 300,
      h: 80,
      previewEl: null,
      pdf: null,
      formula: null,
      srcW: 300,
      srcH: 80,
      contentSize: { w: 400, h: 106 },
      contentOffset: { x: 0, y: 0 },
      image: null,
      links: [
        { href: '#功能介绍', rects: [{ x: 10, y: 50, w: 60, h: 14 }] },
        { href: 'docs/RELEASE_NOTES.md', rects: [{ x: 80, y: 50, w: 60, h: 14 }] },
        { href: 'https://github.com/DawnSaint/velo', rects: [{ x: 150, y: 20, w: 80, h: 20 }] },
      ],
    }
    const ir = {
      blocks: [
        { kind: 'fragment' as const, fragId: 'fr-html', fragMode: 'html' as const },
        { kind: 'heading' as const, level: 2, anchor: 'h-功能介绍', runs: [] },
      ],
      headings: [],
    }
    const laidOut = relayout(ir, { 'fr-html': fr }, DEFAULT_PDF_LAYOUT_OPTIONS)
    const linkOps = laidOut.pages[0].ops.filter((o): o is import('../types').LinkOp => o.op === 'link')
    expect(linkOps.some(l => l.dest === 'h-功能介绍')).toBe(true)
    expect(linkOps.some(l => l.uri === 'docs/RELEASE_NOTES.md')).toBe(true)
    expect(linkOps.some(l => l.uri === 'https://github.com/DawnSaint/velo')).toBe(true)

    const bytes = await writePdf(laidOut)
    const pdfText = new TextDecoder('latin1').decode(bytes)
    expect(pdfText).toContain('/URI (docs/RELEASE_NOTES.md)')
    expect(pdfText).toContain('/URI (https://github.com/DawnSaint/velo)')
    expect(pdfText).toContain('/Dest /h-')
  })

  it('结构化 HTML 块（<div align="center">）直接产出原生矢量 TextOp + 居中 + 链接注解，不走位图', async () => {
    const { buildPdf } = await import('../index')
    const { writePdf } = await import('../pdfWriter')
    const { DEFAULT_PDF_LAYOUT_OPTIONS } = await import('../types')
    const md = [
      '<div align="center">',
      '  <h1>Velo</h1>',
      '  <p><strong>轻量纯粹</strong></p>',
      '',
      '  <p>',
      '    <a href="#功能介绍">功能介绍</a> ·',
      '    <a href="docs/RELEASE_NOTES.md">更新日志</a>',
      '  </p>',
      '</div>',
      '',
      '## 功能介绍',
    ].join('\n')
    const built = await buildPdf({
      content: md,
      currentFilePath: null,
      lightTheme: 'github-light',
      darkTheme: 'github-dark',
    }, DEFAULT_PDF_LAYOUT_OPTIONS)
    const ops = built.doc.pages[0].ops
    // 无 raw-html 位图 fragment
    expect(ops.filter(o => o.op === 'fragment')).toHaveLength(0)
    // 文字是原生矢量 TextOp（可选中/复制/搜索），且水平居中（x > 左边距 45pt）
    const textOps = ops.filter((o): o is import('../types').TextOp => o.op === 'text')
    const veloOp = textOps.find(o => o.text.includes('Velo'))
    const subOp = textOps.find(o => o.text.includes('轻量纯粹'))
    expect(veloOp).toBeTruthy()
    expect(subOp).toBeTruthy()
    expect(veloOp!.x).toBeGreaterThan(200)
    expect(subOp!.x).toBeGreaterThan(200)
    // 链接走原生 /Dest 与 /URI
    const pdfText = new TextDecoder('latin1').decode(await writePdf(built.doc))
    expect(pdfText).toContain('/URI (docs/RELEASE_NOTES.md)')
    expect(pdfText).toContain('/Dest /h-')
  })
})
