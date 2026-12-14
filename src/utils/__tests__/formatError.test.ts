import { afterEach, describe, expect, it } from 'vitest'
import { setLocalePreference } from '@/i18n'
import { encodeExportDiag } from '@/lib/export/diagnostics'
import { formatDiagnostic, formatError } from '../formatError'

describe('formatError & formatDiagnostic', () => {
  afterEach(() => {
    setLocalePreference('zh-CN')
  })

  it('translates export engine diagnostic codes in zh-CN and en-US', () => {
    const raw = encodeExportDiag('WARN_CODE_HIGHLIGHT_FALLBACK', { lang: 'rust' })
    expect(formatDiagnostic(raw)).toBe('代码块高亮失败 (lang=rust)：降级为纯文本')

    setLocalePreference('en-US')
    expect(formatDiagnostic(raw)).toBe('Code block highlight failed (lang=rust): fell back to plain text')
  })

  it('recursively translates nested diagnostic params', () => {
    const inner = encodeExportDiag('WARN_PDF_SVG_UNSUPPORTED_ELEMENT', { tag: 'foreignObject' })
    const outer = encodeExportDiag('WARN_PDF_MERMAID_VECTOR_FALLBACK', { reason: inner })

    expect(formatDiagnostic(outer)).toBe('mermaid 矢量降级：SVG 元素未适配：foreignObject')
    setLocalePreference('en-US')
    expect(formatDiagnostic(outer)).toBe('Mermaid vector fallback: Unsupported SVG element: foreignObject')
  })

  it('translates Rust backend error codes with and without detail', () => {
    expect(formatError('ERR_GIT_UNAVAILABLE')).toBe('git 不可用')
    expect(formatError(new Error('ERR_INVALID_REGEX: unclosed group'))).toBe('正则表达式无效：unclosed group')

    setLocalePreference('en-US')
    expect(formatError('ERR_GIT_UNAVAILABLE')).toBe('git is unavailable')
    expect(formatError(new Error('ERR_INVALID_REGEX: unclosed group'))).toBe('Invalid regular expression: unclosed group')
  })

  it('passes through unknown messages unchanged', () => {
    expect(formatDiagnostic('unsupported-element: video')).toBe('unsupported-element: video')
    expect(formatError(new Error('plain error'))).toBe('plain error')
  })
})
