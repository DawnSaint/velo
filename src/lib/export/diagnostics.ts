// 导出引擎结构化诊断码（Layer 0，零上层依赖）。
//
// `src/lib/export/` 不直接 import `src/i18n/`（遵守 .dependency-cruiser.cjs 分层红线），
// 所有面向用户的警告与错误统一编码为 `CODE` 或 `CODE::{"k":"v"}` 字符串，
// 由上层 `src/utils/formatError.ts` 按当前界面语言翻译展示。

export type ExportDiagnosticCode =
  // HTML / DOCX / Image 导出警告
  | 'WARN_MERMAID_RASTER_FALLBACK'
  | 'WARN_MERMAID_PARSE_FAILED'
  | 'WARN_CODE_HIGHLIGHT_FALLBACK'
  | 'WARN_BLOCK_MATH_FAILED'
  | 'WARN_INLINE_MATH_FAILED'
  | 'WARN_IMAGE_EMBED_FAILED'
  // PDF 预览 / 导出警告
  | 'WARN_PDF_MATH_RENDER_FAILED'
  | 'WARN_PDF_MATH_VECTOR_FALLBACK'
  | 'WARN_PDF_MATH_FONT_SUBSET_FAILED'
  | 'WARN_PDF_MATH_MISSING_GLYPHS'
  | 'WARN_PDF_MATH_UNSUPPORTED_SHAPES'
  | 'WARN_PDF_MERMAID_RENDER_FAILED'
  | 'WARN_PDF_MERMAID_VECTOR_FALLBACK'
  | 'WARN_PDF_IMAGE_READ_FAILED'
  | 'WARN_PDF_IMAGE_LOAD_FAILED'
  | 'WARN_PDF_FRAGMENT_RASTER_FAILED'
  | 'WARN_PDF_FRAGMENT_RASTER_ERROR'
  | 'WARN_PDF_SVG_PARSE_FAILED'
  | 'WARN_PDF_SVG_UNSUPPORTED_ELEMENT'
  // 导出引擎异常
  | 'ERR_EXPORT_KATEX_SYNTAX'
  | 'ERR_EXPORT_MERMAID_RENDER'
  | 'ERR_EXPORT_SVG_LOAD'
  | 'ERR_EXPORT_IMAGE_LOAD'
  | 'ERR_PDF_HB_WASM_LOAD'
  | 'ERR_PDF_HB_INPUT_CREATE'
  | 'ERR_PDF_HB_SUBSET_FAILED'
  | 'ERR_PDF_SUBSET_EMPTY'
  | 'ERR_PDF_FONT_LOAD'
  | 'ERR_PDF_KATEX_FONT_NOT_FOUND'
  | 'ERR_PDF_FONTS_NOT_READY'
  | 'ERR_PDF_WOFF2_TIMEOUT'
  | 'ERR_PDF_WOFF2_DECODE'

export function encodeExportDiag(
  code: ExportDiagnosticCode,
  params?: Record<string, string | number>,
): string {
  if (!params || Object.keys(params).length === 0) return code
  return `${code}::${JSON.stringify(params)}`
}
