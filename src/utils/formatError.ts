// 错误与诊断消息统一格式化 + 本地化。
//
// Tauri Rust 后端、导出引擎（src/lib/export/）以及浏览器 API 抛出的错误形态不一致：
//   - 导出引擎（Layer 0）：`WARN_*` / `ERR_*` 或 `CODE::{"k":"v"}`
//   - Rust 后端（IPC）：`ERR_*` 或 `ERR_*: <detail>`
//   - 其它原生 Error / string / 未知对象：原样转字符串
//
// 统一由本模块解析标准码并映射到当前界面语言，同时保留底层细节供排查。

import { t, type MessageKey, type MessageParams } from '@/i18n'
import type { ExportDiagnosticCode } from '@/lib/export/diagnostics'

const EXPORT_DIAG_CODES: ReadonlySet<string> = new Set<ExportDiagnosticCode>([
  'WARN_MERMAID_RASTER_FALLBACK',
  'WARN_MERMAID_PARSE_FAILED',
  'WARN_CODE_HIGHLIGHT_FALLBACK',
  'WARN_BLOCK_MATH_FAILED',
  'WARN_INLINE_MATH_FAILED',
  'WARN_IMAGE_EMBED_FAILED',
  'WARN_PDF_MATH_RENDER_FAILED',
  'WARN_PDF_MATH_VECTOR_FALLBACK',
  'WARN_PDF_MATH_FONT_SUBSET_FAILED',
  'WARN_PDF_MATH_MISSING_GLYPHS',
  'WARN_PDF_MATH_UNSUPPORTED_SHAPES',
  'WARN_PDF_MERMAID_RENDER_FAILED',
  'WARN_PDF_MERMAID_VECTOR_FALLBACK',
  'WARN_PDF_IMAGE_READ_FAILED',
  'WARN_PDF_IMAGE_LOAD_FAILED',
  'WARN_PDF_FRAGMENT_RASTER_FAILED',
  'WARN_PDF_FRAGMENT_RASTER_ERROR',
  'WARN_PDF_SVG_PARSE_FAILED',
  'WARN_PDF_SVG_UNSUPPORTED_ELEMENT',
  'ERR_EXPORT_KATEX_SYNTAX',
  'ERR_EXPORT_MERMAID_RENDER',
  'ERR_EXPORT_SVG_LOAD',
  'ERR_EXPORT_IMAGE_LOAD',
  'ERR_PDF_HB_WASM_LOAD',
  'ERR_PDF_HB_INPUT_CREATE',
  'ERR_PDF_HB_SUBSET_FAILED',
  'ERR_PDF_SUBSET_EMPTY',
  'ERR_PDF_FONT_LOAD',
  'ERR_PDF_KATEX_FONT_NOT_FOUND',
  'ERR_PDF_FONTS_NOT_READY',
  'ERR_PDF_WOFF2_TIMEOUT',
  'ERR_PDF_WOFF2_DECODE',
])

const RUST_ERROR_CODES: ReadonlySet<string> = new Set([
  'ERR_WORKSPACE_NOT_FOUND',
  'ERR_WORKSPACE_SCAN_FAILED',
  'ERR_INVALID_REGEX',
  'ERR_WORKSPACE_SEARCH_FAILED',
  'ERR_WORKSPACE_REPLACE_FAILED',
  'ERR_GIT_EXEC_FAILED',
  'ERR_GIT_BARE_REPO',
  'ERR_GIT_INVALID_HASH',
  'ERR_GIT_PATH_NOT_FOUND',
  'ERR_GIT_UNAVAILABLE',
  'ERR_FONT_SUBSET_TASK',
  'ERR_FONT_FALLBACK_TASK',
])

/** 翻译结构化诊断码或 Rust 错误码；无法识别时原样返回。 */
export function formatDiagnostic(raw: string): string {
  // 1. 导出引擎结构化格式：`CODE` 或 `CODE::{"k":"v"}`
  const sepIdx = raw.indexOf('::')
  const head = sepIdx >= 0 ? raw.slice(0, sepIdx) : raw
  if (EXPORT_DIAG_CODES.has(head)) {
    let params: MessageParams | undefined
    if (sepIdx >= 0) {
      try {
        const parsed = JSON.parse(raw.slice(sepIdx + 2)) as Record<string, string | number>
        params = {}
        for (const [k, v] of Object.entries(parsed)) {
          params[k] = typeof v === 'string' ? formatDiagnostic(v) : v
        }
      } catch {
        // JSON 损坏时跳过参数解析
      }
    }
    return t(`export.diagnostics.${head}` as MessageKey, params)
  }

  // 2. Rust 后端错误格式：`ERR_*` 或 `ERR_*: <detail>`
  const match = /^(ERR_[A-Z0-9_]+)(?::\s*([\s\S]*))?$/.exec(raw)
  if (match && RUST_ERROR_CODES.has(match[1])) {
    const code = match[1]
    const detail = match[2] ?? ''
    return t(`common.errors.${code}` as MessageKey, detail ? { detail } : undefined)
  }

  return raw
}

export function formatError(e: unknown): string {
  let raw: string
  if (e instanceof Error) raw = e.message
  else if (typeof e === 'string') raw = e
  else {
    try {
      raw = JSON.stringify(e)
    } catch {
      raw = String(e)
    }
  }
  return formatDiagnostic(raw)
}
