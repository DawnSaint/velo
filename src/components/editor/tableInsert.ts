// 共享表格插入尺寸约束与 GFM 表格文本生成器（供 WYSIWYG 与源码模式共用）。

export const TABLE_MIN_ROWS = 1
export const TABLE_MAX_ROWS = 50
export const TABLE_MIN_COLS = 1
export const TABLE_MAX_COLS = 20

export const TABLE_DEFAULT_ROWS = 2
export const TABLE_DEFAULT_COLS = 2

export function clampTableRows(rows: number): number {
  const n = Math.trunc(rows)
  if (!Number.isFinite(n) || n < TABLE_MIN_ROWS) return TABLE_MIN_ROWS
  return Math.min(TABLE_MAX_ROWS, n)
}

export function clampTableCols(cols: number): number {
  const n = Math.trunc(cols)
  if (!Number.isFinite(n) || n < TABLE_MIN_COLS) return TABLE_MIN_COLS
  return Math.min(TABLE_MAX_COLS, n)
}

/**
 * 生成 rows × cols 标准 GFM 表格文本（rows 含首行表头，最小 1×1）。
 * 返回文本及首行首列 cell 内的推荐光标偏移（位于 `|  |` 两空格之间）。
 */
export function buildMarkdownTable(
  rows: number,
  cols: number,
): { markdown: string; firstCellOffset: number } {
  const safeRows = clampTableRows(rows)
  const safeCols = clampTableCols(cols)
  const emptyRow = `|${Array.from({ length: safeCols }, () => '  ').join('|')}|`
  const sepRow = `|${Array.from({ length: safeCols }, () => ' --- ').join('|')}|`
  const lines = [emptyRow, sepRow]
  for (let r = 1; r < safeRows; r++) {
    lines.push(emptyRow)
  }
  return {
    markdown: lines.join('\n'),
    // `|  |` 中偏移 2 落在首个空格之后、第二个空格之前，输入文本自动带两侧留白
    firstCellOffset: 2,
  }
}
