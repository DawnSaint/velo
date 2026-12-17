import { beforeAll, describe, expect, it } from 'vitest'
import type { FontSet, SubsetFont } from '../fontSubset'
import { relayout, type BlockIR, type Run } from '../layoutEngine'
import { installFontSet, layoutGeometry } from '../tokens'
import { DEFAULT_PDF_LAYOUT_OPTIONS, type DisplayOp, type RichFragment } from '../types'

function stubSubsetFont(): SubsetFont {
  const chars: Record<string, [number, number]> = { '?': [1, 500], ' ': [2, 500] }
  for (let code = 33; code <= 126; code++) {
    chars[String.fromCharCode(code)] = [code, 550]
  }
  return {
    meta: {
      upem: 1000,
      chars,
      widths: Array.from({ length: 128 }, () => 550),
      bbox: [0, -200, 1000, 800],
      ascent: 800,
      descent: -200,
      capHeight: 700,
      glyphCount: 128,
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

const OPTS = { ...DEFAULT_PDF_LAYOUT_OPTIONS, showFooter: false }
const geo = layoutGeometry(OPTS)
const bottomLimit = geo.pageHeight - geo.marginBottom

function assertWithinMargins(ops: DisplayOp[]): void {
  for (const op of ops) {
    if (op.op === 'rect') {
      expect(op.y).toBeGreaterThanOrEqual(geo.marginTop - 1)
      expect(op.y + op.h).toBeLessThanOrEqual(bottomLimit + 1)
    } else if (op.op === 'line') {
      expect(Math.min(op.y1, op.y2)).toBeGreaterThanOrEqual(geo.marginTop - 1)
      expect(Math.max(op.y1, op.y2)).toBeLessThanOrEqual(bottomLimit + 1)
    } else if (op.op === 'text') {
      expect(op.y).toBeGreaterThanOrEqual(geo.marginTop - 1)
      expect(op.y).toBeLessThanOrEqual(bottomLimit + 1)
    } else if (op.op === 'fragment') {
      expect(op.y).toBeGreaterThanOrEqual(geo.marginTop - 1)
      expect(op.y + op.h).toBeLessThanOrEqual(bottomLimit + 1)
    }
  }
}

const textOf = (ops: DisplayOp[]): string =>
  ops.filter(o => o.op === 'text').map(o => o.text).join('\n')

const mono = (text: string): Run => ({ text, font: 'mono', scale: 0.9, colorKey: 'ink' })
const sans = (text: string): Run => ({ text, font: 'sans', scale: 1, colorKey: 'ink' })

describe('relayout multi-page pagination', () => {
  it('splits over-tall code block across pages without losing lines or overflowing margins', () => {
    const lineCount = 80
    const ir: BlockIR = {
      blocks: [{
        kind: 'code',
        codeLines: Array.from({ length: lineCount }, (_, i) => [mono(`line_${String(i).padStart(2, '0')} = ${i}`)]),
      }],
      headings: [],
    }
    const doc = relayout(ir, {}, OPTS)
    expect(doc.pages.length).toBeGreaterThanOrEqual(2)
    for (const page of doc.pages) {
      assertWithinMargins(page.ops)
      expect(page.ops.some(o => o.op === 'rect')).toBe(true)
    }
    const allText = textOf(doc.pages.flatMap(p => p.ops))
    expect(allText).toContain('line_00')
    expect(allText).toContain(`line_${lineCount - 1}`)
  })

  it('starts code block on current page and slices across pages when it exceeds remaining page height', () => {
    const fillerParas: BlockIR['blocks'] = Array.from({ length: 12 }, (_, i) => ({
      kind: 'para',
      runs: [sans(`Intro paragraph ${i}`)],
    }))
    const codeLineCount = 30
    const ir: BlockIR = {
      blocks: [
        ...fillerParas,
        {
          kind: 'code',
          codeLines: Array.from({ length: codeLineCount }, (_, i) => [mono(`code_${String(i).padStart(2, '0')}`)]),
        },
      ],
      headings: [],
    }
    const doc = relayout(ir, {}, OPTS)
    expect(doc.pages.length).toBe(2)
    for (const page of doc.pages) assertWithinMargins(page.ops)
    // 代码块应从第 1 页起排并截断到第 2 页，而不是整块推到第 2 页
    expect(textOf(doc.pages[0].ops)).toContain('code_00')
    expect(doc.pages[0].ops.some(o => o.op === 'rect')).toBe(true)
    expect(textOf(doc.pages[1].ops)).toContain(`code_${codeLineCount - 1}`)
    expect(doc.pages[1].ops.some(o => o.op === 'rect')).toBe(true)
  })

  it('splits over-tall TOC across pages without losing entries or overflowing margins', () => {
    const headings = Array.from({ length: 70 }, (_, i) => ({
      level: 2,
      text: `Section_${i}`,
      anchor: `h-section-${i}`,
    }))
    const ir: BlockIR = {
      blocks: [{ kind: 'toc' }],
      headings,
    }
    const doc = relayout(ir, {}, OPTS)
    expect(doc.pages.length).toBeGreaterThanOrEqual(2)
    for (const page of doc.pages) {
      assertWithinMargins(page.ops)
      expect(page.ops.some(o => o.op === 'rect')).toBe(true)
      expect(page.ops.some(o => o.op === 'line')).toBe(true)
    }
    const allText = textOf(doc.pages.flatMap(p => p.ops))
    expect(allText).toContain('Section_0')
    expect(allText).toContain('Section_69')
  })

  it('splits over-tall blockquote and dark alert across pages with valid per-page border bars', () => {
    const quoteIr: BlockIR = {
      blocks: [{
        kind: 'quote',
        quoteItems: Array.from({ length: 50 }, (_, i) => ({
          depth: i % 5 === 0 ? 2 : 1,
          runs: [sans(`QuoteParagraph_${i}`)],
        })),
      }],
      headings: [],
    }
    const quoteDoc = relayout(quoteIr, {}, OPTS)
    expect(quoteDoc.pages.length).toBeGreaterThanOrEqual(2)
    for (const page of quoteDoc.pages) {
      assertWithinMargins(page.ops)
      const bars = page.ops.filter(o => o.op === 'line')
      expect(bars.length).toBeGreaterThan(0)
      for (const bar of bars) {
        expect(bar.y2).toBeGreaterThan(bar.y1)
      }
    }
    const quoteText = textOf(quoteDoc.pages.flatMap(p => p.ops))
    expect(quoteText).toContain('QuoteParagraph_0')
    expect(quoteText).toContain('QuoteParagraph_49')

    const alertIr: BlockIR = {
      blocks: [{
        kind: 'quote',
        variant: 'note',
        label: 'Note',
        runs: [sans(Array.from({ length: 300 }, (_, i) => `AlertWord_${i}`).join(' '))],
      }],
      headings: [],
    }
    const alertDoc = relayout(alertIr, {}, { ...OPTS, dark: true })
    expect(alertDoc.pages.length).toBeGreaterThanOrEqual(2)
    for (const page of alertDoc.pages) {
      assertWithinMargins(page.ops)
      expect(page.ops.some(o => o.op === 'rect')).toBe(true)
      const bars = page.ops.filter(o => o.op === 'line')
      expect(bars.length).toBe(1)
      expect(bars[0].y2).toBeGreaterThan(bars[0].y1)
    }
    const alertText = textOf(alertDoc.pages.flatMap(p => p.ops))
    expect(alertText).toContain('AlertWord_0')
    expect(alertText).toContain('AlertWord_299')
  })

  it('splits over-tall footnote across pages without clipping', () => {
    const ir: BlockIR = {
      blocks: [{
        kind: 'footnote',
        label: '1',
        anchor: 'fn-1',
        runs: [sans(Array.from({ length: 350 }, (_, i) => `FnWord_${i}`).join(' '))],
      }],
      headings: [],
    }
    const doc = relayout(ir, {}, OPTS)
    expect(doc.pages.length).toBeGreaterThanOrEqual(2)
    for (const page of doc.pages) assertWithinMargins(page.ops)
    const allText = textOf(doc.pages.flatMap(p => p.ops))
    expect(allText).toContain('FnWord_0')
    expect(allText).toContain('FnWord_349')
  })

  it('scales down tall fragments to fit within page content height', () => {
    const fr: RichFragment = {
      id: 'tall-mermaid',
      kind: 'mermaid',
      w: 300,
      h: 2000,
      previewEl: null,
      pdf: '0 0 300 2000 re f',
      formula: null,
      srcW: 300,
      srcH: 2000,
      contentSize: { w: 300, h: 2000 },
      contentOffset: { x: 0, y: 0 },
      image: null,
    }
    const ir: BlockIR = {
      blocks: [{ kind: 'fragment', fragId: 'tall-mermaid', fragMode: 'mermaid' }],
      headings: [],
    }
    const doc = relayout(ir, { 'tall-mermaid': fr }, OPTS)
    expect(doc.pages.length).toBe(1)
    assertWithinMargins(doc.pages[0].ops)
    const fragOp = doc.pages[0].ops.find(o => o.op === 'fragment')
    expect(fragOp).toBeDefined()
    if (fragOp && fragOp.op === 'fragment') {
      expect(fragOp.h).toBeLessThanOrEqual(bottomLimit - geo.marginTop + 0.5)
      // Aspect ratio preserved
      expect(fragOp.w / fragOp.h).toBeCloseTo(300 / 2000, 3)
    }
  })

  it('keeps task checkbox and unordered bullet aligned with text across page break', () => {
    const blocks: BlockIR['blocks'] = Array.from({ length: 45 }, (_, i) => ({
      kind: 'listItem',
      depth: 0,
      markerDepth: 0,
      ordered: false,
      checked: i % 2 === 0 ? true : undefined,
      runs: [sans(`Item_${i}`)],
    }))
    const doc = relayout({ blocks, headings: [] }, {}, OPTS)
    expect(doc.pages.length).toBeGreaterThanOrEqual(2)
    for (const page of doc.pages) {
      assertWithinMargins(page.ops)
      const texts = page.ops.filter(o => o.op === 'text')
      const minTextY = Math.min(...texts.map(t => t.y))
      const maxTextY = Math.max(...texts.map(t => t.y))
      for (const op of page.ops) {
        if (op.op === 'deco' || op.op === 'rect') {
          expect(op.y).toBeGreaterThanOrEqual(minTextY - 30)
          expect(op.y).toBeLessThanOrEqual(maxTextY + 30)
        }
      }
    }
  })
})
