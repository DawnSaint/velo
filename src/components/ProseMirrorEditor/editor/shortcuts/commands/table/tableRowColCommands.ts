import type { Node as PMNode, Schema } from "prosemirror-model"
import type { EditorState } from "prosemirror-state"
import type { ShortcutCommand } from "../../registry"
import { CellSelection } from "prosemirror-tables"
import { TextSelection } from "prosemirror-state"
import { clampTableCols, clampTableRows } from "@/components/editor/tableInsert"
import {
  BODY_CELL,
  BODY_ROW,
  HEADER_CELL,
  HEADER_ROW,
  TABLE,
  cellOffsetInNewTableContent,
  cloneRowSchema,
  countCells,
  createCell,
  createEmptyBodyRow,
  dispatchReplaceWithCursor,
  findColIndex,
  findTableWrapper,
  rectOfCellSelection,
  resolveAnchor,
  rowIndexForSelection,
  tableChildren,
} from "./tableHelpers"

export function cmdAddRowAfter(schema: Schema, anchorPos?: number): ShortcutCommand {
  return (state, dispatch) => {
    const sel = state.selection
    if (anchorPos != null && sel instanceof CellSelection) {
      const rect = rectOfCellSelection(sel)
      const table = sel.$anchorCell.node(-1)
      const tableStart = sel.$anchorCell.start(-1)
      const tablePos = tableStart - 1
      const baseRowIndex = Math.max(rect.bottom - 1, 1)
      const numCols = table.child(baseRowIndex).childCount
      const children = tableChildren(table)
      children.splice(rect.bottom, 0, createEmptyBodyRow(schema, numCols))
      const newTable = schema.nodes[TABLE].create(table.attrs, children)
      if (dispatch) {
        const offsetInContent = cellOffsetInNewTableContent(newTable, rect.bottom, rect.left)
        dispatchReplaceWithCursor(state, dispatch, tablePos, table.nodeSize, newTable, offsetInContent)
      }
      return true
    }
    const $from = resolveAnchor(state, anchorPos)
    const info = findTableWrapper($from)
    if (!info) return false
    const { table, pos: tablePos } = info
    const rowIdx = rowIndexForSelection($from, table, tablePos)
    if (rowIdx < 0) return false
    const children = tableChildren(table)
    if (rowIdx === 0 && table.child(0).type.name === HEADER_ROW) {
      const numCols = table.child(0).childCount
      children.splice(1, 0, createEmptyBodyRow(schema, numCols))
    } else {
      const newRow = cloneRowSchema(schema, table.child(rowIdx))
      children.splice(rowIdx + 1, 0, newRow)
    }
    const newTable = schema.nodes[TABLE].create(table.attrs, children)
    if (dispatch) {
      const cursorRow = rowIdx === 0 ? 1 : rowIdx + 1
      const offsetInContent = cellOffsetInNewTableContent(newTable, cursorRow, 0)
      dispatchReplaceWithCursor(state, dispatch, tablePos, table.nodeSize, newTable, offsetInContent)
    }
    return true
  }
}

export function cmdAddRowBefore(schema: Schema, anchorPos?: number): ShortcutCommand {
  return (state, dispatch) => {
    const sel = state.selection
    if (anchorPos != null && sel instanceof CellSelection) {
      const rect = rectOfCellSelection(sel)
      const table = sel.$anchorCell.node(-1)
      const tableStart = sel.$anchorCell.start(-1)
      const tablePos = tableStart - 1
      const numCols = table.child(0).childCount
      const children = tableChildren(table)
      if (rect.top === 0) {
        const oldHeader = children[0]
        const newHeaderCells = Array.from({ length: numCols }, () =>
          schema.nodes[HEADER_CELL].create(null, schema.nodes.paragraph.create()))
        const newHeader = schema.nodes[HEADER_ROW].create(null, newHeaderCells)
        const demotedBodyCells = tableChildren(oldHeader).map((cell) =>
          schema.nodes[BODY_CELL].create(cell.attrs, cell.content))
        const demotedBody = schema.nodes[BODY_ROW].create(oldHeader.attrs, demotedBodyCells)
        children.splice(0, 1, newHeader, demotedBody)
      } else {
        const baseRowIndex = rect.top
        const widthCols = table.child(baseRowIndex).childCount
        children.splice(rect.top, 0, createEmptyBodyRow(schema, widthCols))
      }
      const newTable = schema.nodes[TABLE].create(table.attrs, children)
      if (dispatch) {
        const cursorRow = rect.top === 0 ? 0 : rect.top
        const offsetInContent = cellOffsetInNewTableContent(newTable, cursorRow, rect.left)
        dispatchReplaceWithCursor(state, dispatch, tablePos, table.nodeSize, newTable, offsetInContent)
      }
      return true
    }
    const $from = resolveAnchor(state, anchorPos)
    const info = findTableWrapper($from)
    if (!info) return false
    const { table, pos: tablePos } = info
    const rowIdx = rowIndexForSelection($from, table, tablePos)
    if (rowIdx < 0) return false
    const children = tableChildren(table)
    if (rowIdx === 0 && table.child(0).type.name === HEADER_ROW) {
      const oldHeader = children[0]
      const numCols = oldHeader.childCount
      const newHeaderCells = Array.from({ length: numCols }, () =>
        schema.nodes[HEADER_CELL].create(null, schema.nodes.paragraph.create()))
      const newHeader = schema.nodes[HEADER_ROW].create(null, newHeaderCells)
      const demotedBodyCells = tableChildren(oldHeader).map((cell) =>
        schema.nodes[BODY_CELL].create(cell.attrs, cell.content))
      const demotedBody = schema.nodes[BODY_ROW].create(oldHeader.attrs, demotedBodyCells)
      children.splice(0, 1, newHeader, demotedBody)
    } else {
      const newRow = cloneRowSchema(schema, table.child(rowIdx))
      children.splice(rowIdx, 0, newRow)
    }
    const newTable = schema.nodes[TABLE].create(table.attrs, children)
    if (dispatch) {
      const cursorRow = rowIdx === 0 ? 0 : rowIdx
      const offsetInContent = cellOffsetInNewTableContent(newTable, cursorRow, 0)
      dispatchReplaceWithCursor(state, dispatch, tablePos, table.nodeSize, newTable, offsetInContent)
    }
    return true
  }
}

export function cmdDeleteRow(_schema: Schema, anchorPos?: number): ShortcutCommand {
  return (state, dispatch) => {
    const sel = state.selection
    if (anchorPos != null && sel instanceof CellSelection) {
      const rect = rectOfCellSelection(sel)
      const table = sel.$anchorCell.node(-1)
      const tableStart = sel.$anchorCell.start(-1)
      const tablePos = tableStart - 1
      const children = tableChildren(table)
      const removeFrom = Math.max(rect.top, 1)
      const removedBodyRows = Math.max(0, Math.min(rect.bottom, children.length) - removeFrom)
      if (removedBodyRows <= 0) return false
      if (rect.top === 0 && rect.bottom >= children.length) {
        if (dispatch) dispatch(state.tr.delete(tablePos, tablePos + table.nodeSize - 1))
        return true
      }
      const removeIdx = new Set<number>()
      for (let i = removeFrom; i < Math.min(rect.bottom, children.length); i++) removeIdx.add(i)
      const newChildren = children.filter((_, i) => !removeIdx.has(i))
      const newTable = state.schema.nodes[TABLE].create(table.attrs, newChildren)
      if (dispatch) {
        const newRowIdx = Math.max(0, Math.min(removeFrom, newTable.childCount - 1))
        const offsetInContent = cellOffsetInNewTableContent(newTable, newRowIdx, Math.min(rect.left, newTable.child(0).childCount - 1))
        dispatchReplaceWithCursor(state, dispatch, tablePos, table.nodeSize, newTable, offsetInContent)
      }
      return true
    }
    const $from = resolveAnchor(state, anchorPos)
    const info = findTableWrapper($from)
    if (!info) return false
    const { table, pos: tablePos } = info
    const rowIdx = rowIndexForSelection($from, table, tablePos)
    if (rowIdx < 0 || table.child(rowIdx).type.name !== BODY_ROW) return false
    const children = tableChildren(table)
    children.splice(rowIdx, 1)
    const newTable = state.schema.nodes[TABLE].create(table.attrs, children)
    if (dispatch) {
      const newRowIdx = Math.max(0, Math.min(rowIdx, newTable.childCount - 1))
      const offsetInContent = cellOffsetInNewTableContent(newTable, newRowIdx, 0)
      dispatchReplaceWithCursor(state, dispatch, tablePos, table.nodeSize, newTable, offsetInContent)
    }
    return true
  }
}

export function cmdDeleteTable(_schema: Schema, anchorPos?: number): ShortcutCommand {
  return (state, dispatch) => {
    const $from = resolveAnchor(state, anchorPos)
    const info = findTableWrapper($from)
    if (!info) return false
    if (dispatch) dispatch(state.tr.delete(info.pos, info.pos + info.table.nodeSize - 1))
    return true
  }
}

export function cmdAddColumnAfter(schema: Schema, anchorPos?: number): ShortcutCommand {
  return (state, dispatch) => {
    const sel = state.selection
    if (anchorPos != null && sel instanceof CellSelection) {
      const rect = rectOfCellSelection(sel)
      const table = sel.$anchorCell.node(-1)
      const tableStart = sel.$anchorCell.start(-1)
      const tablePos = tableStart - 1
      const colIdx = rect.right
      const children: PMNode[] = []
      table.forEach((row) => {
        const cells = tableChildren(row)
        cells.splice(colIdx, 0, createCell(schema, row.type.name))
        children.push(row.type.create(row.attrs, cells))
      })
      const newTable = schema.nodes[TABLE].create(table.attrs, children)
      if (dispatch) {
        const offsetInContent = cellOffsetInNewTableContent(newTable, Math.max(rect.top, 1), colIdx)
        dispatchReplaceWithCursor(state, dispatch, tablePos, table.nodeSize, newTable, offsetInContent)
      }
      return true
    }
    const $from = resolveAnchor(state, anchorPos)
    const info = findTableWrapper($from)
    if (!info) return false
    const { table, pos: tablePos } = info
    const colIdx = findColIndex($from)
    if (colIdx < 0) return false
    const children: PMNode[] = []
    table.forEach((row) => {
      const cells: PMNode[] = []
      row.forEach((cell, _offset, i) => { cells.push(cell); if (i === colIdx) cells.push(createCell(schema, row.type.name)) })
      children.push(row.type.create(row.attrs, cells))
    })
    const newTable = schema.nodes[TABLE].create(table.attrs, children)
    if (dispatch) {
      const rowIdx = rowIndexForSelection($from, table, tablePos)
      const cursorRow = rowIdx === 0 ? 0 : Math.max(1, rowIdx)
      const offsetInContent = cellOffsetInNewTableContent(newTable, cursorRow, colIdx + 1)
      dispatchReplaceWithCursor(state, dispatch, tablePos, table.nodeSize, newTable, offsetInContent)
    }
    return true
  }
}

export function cmdAddColumnBefore(schema: Schema, anchorPos?: number): ShortcutCommand {
  return (state, dispatch) => {
    const sel = state.selection
    if (anchorPos != null && sel instanceof CellSelection) {
      const rect = rectOfCellSelection(sel)
      const table = sel.$anchorCell.node(-1)
      const tableStart = sel.$anchorCell.start(-1)
      const tablePos = tableStart - 1
      const colIdx = rect.left
      const children: PMNode[] = []
      table.forEach((row) => {
        const cells = tableChildren(row)
        cells.splice(colIdx, 0, createCell(schema, row.type.name))
        children.push(row.type.create(row.attrs, cells))
      })
      const newTable = schema.nodes[TABLE].create(table.attrs, children)
      if (dispatch) {
        const offsetInContent = cellOffsetInNewTableContent(newTable, Math.max(rect.top, 1), colIdx)
        dispatchReplaceWithCursor(state, dispatch, tablePos, table.nodeSize, newTable, offsetInContent)
      }
      return true
    }
    const $from = resolveAnchor(state, anchorPos)
    const info = findTableWrapper($from)
    if (!info) return false
    const { table, pos: tablePos } = info
    const colIdx = findColIndex($from)
    if (colIdx < 0) return false
    const children: PMNode[] = []
    table.forEach((row) => {
      const cells: PMNode[] = []
      row.forEach((cell, _offset, i) => { if (i === colIdx) cells.push(createCell(schema, row.type.name)); cells.push(cell) })
      children.push(row.type.create(row.attrs, cells))
    })
    const newTable = schema.nodes[TABLE].create(table.attrs, children)
    if (dispatch) {
      const rowIdx = rowIndexForSelection($from, table, tablePos)
      const cursorRow = rowIdx === 0 ? 0 : Math.max(1, rowIdx)
      const offsetInContent = cellOffsetInNewTableContent(newTable, cursorRow, colIdx)
      dispatchReplaceWithCursor(state, dispatch, tablePos, table.nodeSize, newTable, offsetInContent)
    }
    return true
  }
}

export function cmdDeleteColumn(schema: Schema, anchorPos?: number): ShortcutCommand {
  return (state, dispatch) => {
    const sel = state.selection
    if (anchorPos != null && sel instanceof CellSelection) {
      const rect = rectOfCellSelection(sel)
      const table = sel.$anchorCell.node(-1)
      const tableStart = sel.$anchorCell.start(-1)
      const tablePos = tableStart - 1
      const numCols = table.child(0).childCount
      const removeFrom = rect.left
      const removeTo = Math.min(rect.right, numCols)
      const removedCols = removeTo - removeFrom
      if (removedCols <= 0) return false
      if (numCols - removedCols < 1) {
        if (dispatch) dispatch(state.tr.delete(tablePos, tablePos + table.nodeSize - 1))
        return true
      }
      const removeIdx = new Set<number>()
      for (let i = removeFrom; i < removeTo; i++) removeIdx.add(i)
      const children: PMNode[] = []
      table.forEach((row) => {
        const cells = tableChildren(row).filter((_, i) => !removeIdx.has(i))
        children.push(row.type.create(row.attrs, cells))
      })
      const newTable = state.schema.nodes[TABLE].create(table.attrs, children)
      if (dispatch) {
        const offsetInContent = cellOffsetInNewTableContent(newTable, Math.max(rect.top, 1), removeFrom)
        dispatchReplaceWithCursor(state, dispatch, tablePos, table.nodeSize, newTable, offsetInContent)
      }
      return true
    }
    const $from = resolveAnchor(state, anchorPos)
    const info = findTableWrapper($from)
    if (!info) return false
    const { table, pos: tablePos } = info
    const colIdx = findColIndex($from)
    if (colIdx < 0) return false
    if (countCells(table.child(0)) <= 1) {
      if (dispatch) dispatch(state.tr.delete(tablePos, tablePos + table.nodeSize - 1))
      return true
    }
    const children: PMNode[] = []
    table.forEach((row) => {
      const cells: PMNode[] = []
      row.forEach((cell, _offset, i) => { if (i !== colIdx) cells.push(cell) })
      children.push(row.type.create(row.attrs, cells))
    })
    const newTable = schema.nodes[TABLE].create(table.attrs, children)
    if (dispatch) {
      const rowIdx = rowIndexForSelection($from, table, tablePos)
      const offsetInContent = cellOffsetInNewTableContent(newTable, Math.max(1, rowIdx), colIdx)
      dispatchReplaceWithCursor(state, dispatch, tablePos, table.nodeSize, newTable, offsetInContent)
    }
    return true
  }
}

const FORBIDDEN_TABLE_ANCESTORS = new Set([
  TABLE,
  "code_block",
  "math_block",
  "frontmatter",
  "html_block",
  "math_inline",
  "footnote_reference",
  "footnote_label",
])

/** 判定当前选区上下文是否允许插入新表格(禁止嵌套表与代码/公式/frontmatter/脚注等隔离块)。 */
export function canInsertTable(state: EditorState): boolean {
  const { $from, $to, empty } = state.selection
  for (let d = $from.depth; d > 0; d--) {
    if (FORBIDDEN_TABLE_ANCESTORS.has($from.node(d).type.name)) return false
  }
  if (!empty) {
    for (let d = $to.depth; d > 0; d--) {
      if (FORBIDDEN_TABLE_ANCESTORS.has($to.node(d).type.name)) return false
    }
  }
  return true
}

/**
 * 插入 rows × cols 表格(rows 含首行表头,最小 1×1),插入后光标落到新表首行首列 cell。
 */
export function insertTable(schema: Schema, rows: number, cols: number): ShortcutCommand {
  return (state, dispatch) => {
    if (!canInsertTable(state)) return false
    if (!dispatch) return true

    const safeRows = clampTableRows(rows)
    const safeCols = clampTableCols(cols)

    const headerCells = Array.from({ length: safeCols }, () =>
      schema.nodes[HEADER_CELL].create(null, schema.nodes.paragraph.create()))
    const tableRows: PMNode[] = [schema.nodes[HEADER_ROW].create(null, headerCells)]
    for (let r = 1; r < safeRows; r++) {
      tableRows.push(createEmptyBodyRow(schema, safeCols))
    }
    const table = schema.nodes[TABLE].create(null, tableRows)

    let tr = state.tr.replaceSelectionWith(table)
    let tablePos = -1
    tr.doc.descendants((node, pos) => {
      if (node === table) {
        tablePos = pos
        return false
      }
      return true
    })
    if (tablePos < 0) return false

    const afterTablePos = tablePos + table.nodeSize
    if (afterTablePos === tr.doc.content.size) {
      tr = tr.insert(afterTablePos, schema.nodes.paragraph.create())
    }

    tr = tr.setSelection(TextSelection.create(tr.doc, tablePos + 4))
    tr = tr.scrollIntoView()
    dispatch(tr)
    return true
  }
}

export function insertTable2x2(schema: Schema): ShortcutCommand {
  return insertTable(schema, 2, 2)
}
