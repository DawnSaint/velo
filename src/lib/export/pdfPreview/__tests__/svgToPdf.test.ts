import { beforeAll, describe, expect, it } from 'vitest'
import { encodeExportDiag } from '../../diagnostics'
import { renderMermaidSvg } from '../../mermaidHtml'
import type { FontSet, SubsetFont } from '../fontSubset'
import { svgToPdf } from '../svgToPdf'
import { installFontSet, tokensOf } from '../tokens'
import { DEFAULT_PDF_LAYOUT_OPTIONS } from '../types'

function stubSubsetFont(): SubsetFont {
  const chars: Record<string, [number, number]> = { '?': [1, 500], ' ': [2, 300] }
  return {
    meta: {
      upem: 1000,
      chars,
      widths: [500, 500, 300],
      bbox: [0, -200, 1000, 800],
      ascent: 800,
      descent: -200,
      capHeight: 700,
      glyphCount: 3,
    },
    ttf: new Uint8Array(),
  }
}

beforeAll(() => {
  const font = stubSubsetFont()
  const set: FontSet = {
    slots: { sans: font, bold: font, mono: font },
    chains: { sans: ['sans'], bold: ['bold'], mono: ['mono'] },
    sans: font,
    bold: font,
    mono: font,
  }
  installFontSet(set)
})

const tokens = tokensOf(DEFAULT_PDF_LAYOUT_OPTIONS)

describe('svgToPdf', () => {
  it('converts polygon to closed PDF path without warnings', () => {
    const svg = `<svg viewBox="0 0 100 100">
      <g transform="translate(50, 50)">
        <polygon points="0,-20 40,0 0,20 -40,0" fill="#ffffff" stroke="#1f1f1f" stroke-width="1.5"/>
      </g>
    </svg>`
    const res = svgToPdf(svg, tokens)
    expect(res.warnings).toEqual([])
    expect(res.pdf).toContain('0 120 m 40 100 l 0 80 l -40 100 l h B')
    expect(res.pdf).not.toContain('NaN')
  })

  it('converts polyline to open PDF path without closing h', () => {
    const svg = `<svg viewBox="0 0 100 100">
      <polyline points="10,10 50,40 90,10" fill="none" stroke="#333333" stroke-width="2"/>
    </svg>`
    const res = svgToPdf(svg, tokens)
    expect(res.warnings).toEqual([])
    expect(res.pdf).toContain('10 90 m 50 60 l 90 90 l S')
    expect(res.pdf).not.toContain(' h ')
  })

  it('converts line as stroke-only path ignoring inherited fill', () => {
    const svg = `<svg viewBox="0 0 100 100">
      <line x1="10" y1="20" x2="80" y2="60" stroke="#1f1f1f" stroke-width="1"/>
    </svg>`
    const res = svgToPdf(svg, tokens)
    expect(res.warnings).toEqual([])
    expect(res.pdf).toContain('10 80 m 80 40 l S')
    expect(res.pdf).not.toContain(' B\n')
    expect(res.pdf).not.toContain(' f\n')
  })

  it('converts circle and ellipse (including omitted cx/cy) into closed cubic curves', () => {
    const svg = `<svg viewBox="0 0 100 100">
      <circle r="10" fill="#1f1f1f"/>
      <ellipse cx="50" cy="40" rx="20" ry="10" fill="none" stroke="#1f1f1f"/>
    </svg>`
    const res = svgToPdf(svg, tokens)
    expect(res.warnings).toEqual([])
    expect((res.pdf.match(/ c /g) ?? []).length).toBe(8)
    expect(res.pdf).toContain('h f\n')
    expect(res.pdf).toContain('h S\n')
    expect(res.pdf).not.toContain('NaN')
  })

  it('traverses <a> containers without degrading to raster', () => {
    const svg = `<svg viewBox="0 0 100 50">
      <a href="https://example.com"><rect x="10" y="10" width="80" height="30" fill="#eeeeee"/></a>
    </svg>`
    const res = svgToPdf(svg, tokens)
    expect(res.warnings).toEqual([])
    expect(res.pdf).toContain('10 10 80 30 re f')
  })

  it('converts quadratic bezier Q and T path commands to cubic curves', () => {
    const svg = `<svg viewBox="0 0 100 100">
      <path d="M 10 50 Q 30 10 50 50 T 90 50" fill="none" stroke="#1f1f1f"/>
    </svg>`
    const res = svgToPdf(svg, tokens)
    expect(res.warnings).toEqual([])
    expect((res.pdf.match(/ c /g) ?? []).length).toBe(2)
    expect(res.pdf).toContain('90 50 c S')
    expect(res.pdf).not.toContain('NaN')
  })

  it('applies rotate and combined translate+rotate transforms in flipped PDF coordinates', () => {
    const svg = `<svg viewBox="0 0 100 100">
      <g transform="rotate(-90 20 50)"><rect x="20" y="50" width="10" height="10" fill="#1f1f1f"/></g>
      <g transform="translate(20, 50) rotate(-90)"><line x1="0" y1="0" x2="10" y2="0" stroke="#1f1f1f"/></g>
    </svg>`
    const res = svgToPdf(svg, tokens)
    expect(res.warnings).toEqual([])
    // rotate(-90 20 50) in y-down = +90° around (20, 50) in y-up: [0 1 -1 0 70 30]
    expect(res.pdf).toContain('0 1 -1 0 70 30 cm\n')
    // translate(20, 50) rotate(-90) -> translate(20, -50) then +90° around (0, 100): [0 1 -1 0 100 100]
    expect(res.pdf).toContain('1 0 0 1 20 -50 cm\n0 1 -1 0 100 100 cm\n')
    expect(res.pdf).not.toContain('NaN')
  })

  it('deduplicates repeated warnings for truly unsupported elements', () => {
    const svg = `<svg viewBox="0 0 100 100">
      <foreignObject width="20" height="20"/>
      <foreignObject width="20" height="20"/>
    </svg>`
    const res = svgToPdf(svg, tokens)
    expect(res.warnings).toEqual([
      encodeExportDiag('WARN_PDF_SVG_UNSUPPORTED_ELEMENT', { tag: 'foreignobject' }),
    ])
  })

  it('keeps real pele mermaid flowchart with diamond nodes and state circles as pure vector', async () => {
    const flowchart = await renderMermaidSvg(`
flowchart TD
    A["开始"] --> B{"是否命中字典"}
    B -- "是" --> C["直出"]
    B -- "否" --> D{"二次判断"}
    D --> C
`)
    expect(flowchart.error).toBeNull()
    expect(flowchart.svg).toContain('<polygon')
    const flowPdf = svgToPdf(flowchart.svg, tokens)
    expect(flowPdf.warnings).toEqual([])
    expect(flowPdf.pdf.length).toBeGreaterThan(0)
    expect(flowPdf.pdf).not.toContain('NaN')

    const stateDiagram = await renderMermaidSvg(`
stateDiagram-v2
    [*] --> Idle
    Idle --> Active
    Active --> [*]
`)
    expect(stateDiagram.error).toBeNull()
    expect(stateDiagram.svg).toContain('<circle')
    const statePdf = svgToPdf(stateDiagram.svg, tokens)
    expect(statePdf.warnings).toEqual([])
    expect(statePdf.pdf.length).toBeGreaterThan(0)
    expect(statePdf.pdf).not.toContain('NaN')
  })
})
