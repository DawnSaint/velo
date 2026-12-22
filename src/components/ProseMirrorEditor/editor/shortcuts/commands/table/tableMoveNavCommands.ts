import type { Node as PMNode } from "prosemirror-model"
import type { ShortcutCommand } from "../../registry"
import { CellSelection, goToNextCell, isInTable } from "prosemirror-tables"
import { TextSelection } from "prosemirror-state"
import {
  TABLE,
  cellOffsetInNewTableContent,
  columnsOfCellSelection,
  createEmptyBodyRow,
  dispatchReplaceKeepingCellSelection,
  dispatchReplaceWithCursor,
  findColIndex,
  findTableWrapper,
  getMoveRect,
  isInTableCell,
  rowIndexForSelection,
  tableChildren,
} from "./tableHelpers"

export type Alignment = "left" | "center" | "right"

// 列级对齐。若 anchorPos 存在且为 CellSelection → 把矩形覆盖到的所有列一起对齐;
// 否则把 anchor(或其所在 $from)的列对齐。
export function setCellAlignment(alignment: Alignment, anchorPos?: number): ShortcutCommand {
  return (state, dispatch) => {
    const $from = anchorPos != null ? state.doc.resolve(anchorPos) : state.selection.$from
    const info = findTableWrapper($from)
    if (!info) return false
    const { table, pos: tablePos } = info

    let targetCols: number[]
    const sel = state.selection
    if (anchorPos != null && sel instanceof CellSelection) {
      targetCols = columnsOfCellSelection(sel)
    } else {
      const colIdx = findColIndex($from)
      if (colIdx < 0) return false
      targetCols = [colIdx]
    }
    if (targetCols.length === 0) return false

    const children: PMNode[] = []
    table.forEach((row) => {
      const cells: PMNode[] = []
      row.forEach((cell, _offset, i) => {
        cells.push(
          targetCols.includes(i)
            ? cell.type.create({ ...cell.attrs, alignment }, cell.content)
            : cell,
        )
      })
      children.push(row.type.create(row.attrs, cells))
    })
    const newTable = state.schema.nodes[TABLE].create(table.attrs, children)
    if (dispatch) {
      const rowIdx = rowIndexForSelection($from, table, tablePos)
      const offsetCol = targetCols[0]
      const offsetInContent = cellOffsetInNewTableContent(newTable, Math.max(0, rowIdx), offsetCol)
      dispatchReplaceWithCursor(state, dispatch, tablePos, table.nodeSize, newTable, offsetInContent)
    }
    return true
  }
}

// 移动行:direction = -1 上移, +1 下移。
export function cmdMoveRow(direction: number): ShortcutCommand {
  return (state, dispatch) => {
    const wasCellSel = state.selection instanceof CellSelection
    const moveInfo = getMoveRect(state)
    if (!moveInfo) return false
    const { rect, table, tablePos } = moveInfo
    const top = rect.top, bottom = rect.bottom
    if (top < 1) return false
    const children = tableChildren(table)
    if (direction === -1) {
      if (top - 1 < 1) return false
      const [neighbor] = children.splice(top - 1, 1)
      children.splice(bottom - 1, 0, neighbor)
    } else {
      if (bottom >= children.length) return false
      const [neighbor] = children.splice(bottom, 1)
      children.splice(top, 0, neighbor)
    }
    const newTable = state.schema.nodes[TABLE].create(table.attrs, children)
    if (dispatch) {
      const newTop = top + direction
      if (wasCellSel) {
        dispatchReplaceKeepingCellSelection(state, dispatch, tablePos, table.nodeSize, newTable, newTop, bottom + direction, rect.left, rect.right)
      } else {
        const offsetInContent = cellOffsetInNewTableContent(newTable, newTop, rect.left)
        dispatchReplaceWithCursor(state, dispatch, tablePos, table.nodeSize, newTable, offsetInContent)
      }
    }
    return true
  }
}

// 移动列:direction = -1 左移, +1 右移。
export function cmdMoveColumn(direction: number): ShortcutCommand {
  return (state, dispatch) => {
    const wasCellSel = state.selection instanceof CellSelection
    const moveInfo = getMoveRect(state)
    if (!moveInfo) return false
    const { rect, table, tablePos } = moveInfo
    const left = rect.left, right = rect.right
    const numCols = right - left
    if (left < 0 || numCols < 1) return false
    const maxCol = table.child(0).childCount
    if (direction === -1) {
      if (left < 1) return false
    } else {
      if (right >= maxCol) return false
    }

    const newChildren: PMNode[] = []
    table.forEach((row) => {
      const cells = tableChildren(row)
      const swapped = swapColumns(cells, left, right, direction)
      if (!swapped) return false as never
      newChildren.push(row.type.create(row.attrs, swapped))
    })
    const newTable = state.schema.nodes[TABLE].create(table.attrs, newChildren)
    if (dispatch) {
      const newLeft = left + direction
      if (wasCellSel) {
        dispatchReplaceKeepingCellSelection(state, dispatch, tablePos, table.nodeSize, newTable, rect.top, rect.bottom, newLeft, right + direction)
      } else {
        const offsetInContent = cellOffsetInNewTableContent(newTable, rect.top, newLeft)
        dispatchReplaceWithCursor(state, dispatch, tablePos, table.nodeSize, newTable, offsetInContent)
      }
    }
    return true
  }
}

function swapColumns(cells: PMNode[], left: number, right: number, direction: number): PMNode[] | false {
  if (right - left === 1) {
    const a = direction === -1 ? left - 1 : left
    const b = direction === -1 ? left : right
    if (a < 0 || b >= cells.length) return false
    const tmp = cells[a]; cells[a] = cells[b]; cells[b] = tmp
    return cells
  }
  if (direction === -1) {
    const [neighbor] = cells.splice(left - 1, 1)
    cells.splice(right - 1, 0, neighbor)
  } else {
    const [neighbor] = cells.splice(right, 1)
    cells.splice(left, 0, neighbor)
  }
  return cells
}

// 表格内 Enter:光标在 cell 内(TextSelection.empty)时,跳到下一行同列 cell;末行追加空 body 行再跳转。
export function cmdTableCellEnter(): ShortcutCommand {
  return (state, dispatch) => {
    const sel = state.selection
    if (!(sel instanceof TextSelection) || !sel.empty) return false
    const { $from } = sel
    if (!isInTableCell($from)) return false

    const info = findTableWrapper($from)
    if (!info) return false
    const { table, pos: tablePos } = info
    const rowIdx = rowIndexForSelection($from, table, tablePos)
    const colIdx = findColIndex($from)
    if (rowIdx < 0 || colIdx < 0) return false

    if (rowIdx + 1 < table.childCount) {
      if (dispatch) {
        const offsetInContent = cellOffsetInNewTableContent(table, rowIdx + 1, colIdx)
        const cursorAbs = tablePos + offsetInContent + 1
        const clamped = Math.max(1, Math.min(Math.trunc(cursorAbs), state.doc.content.size - 1))
        dispatch(state.tr.setSelection(TextSelection.near(state.doc.resolve(clamped))).scrollIntoView())
      }
      return true
    }

    if (!dispatch) return true
    const numCols = table.child(rowIdx).childCount
    const newRow = createEmptyBodyRow(state.schema, numCols)
    const children = tableChildren(table)
    children.push(newRow)
    const newTable = state.schema.nodes[TABLE].create(table.attrs, children)
    const newRowIdx = table.childCount
    const offsetInContent = cellOffsetInNewTableContent(newTable, newRowIdx, colIdx)
    dispatchReplaceWithCursor(state, dispatch, tablePos, table.nodeSize, newTable, offsetInContent)
    return true
  }
}

// 表格内 Shift+Enter:插入 hardbreak(<br>)实现 cell 内换行。
export function cmdTableCellHardBreak(): ShortcutCommand {
  return (state, dispatch) => {
    const sel = state.selection
    if (!(sel instanceof TextSelection)) return false
    if (!isInTableCell(sel.$from)) return false

    const hardBreakType = state.schema.nodes.hardbreak
    if (!hardBreakType) return false

    if (dispatch) {
      dispatch(state.tr.replaceSelectionWith(hardBreakType.create()).scrollIntoView())
    }
    return true
  }
}

// 表格内 Tab(direction=1)/Shift+Tab(direction=-1):在 cell 间导航。
export function cmdTableTab(direction: 1 | -1): ShortcutCommand {
  return (state, dispatch) => {
    if (!isInTable(state)) return false
    if (goToNextCell(direction)(state, dispatch)) return true

    if (direction === -1) {
      return true
    }

    if (!dispatch) return true
    const $from = state.selection.$from
    const info = findTableWrapper($from)
    if (!info) return false
    const { table, pos: tablePos } = info
    const rowIdx = rowIndexForSelection($from, table, tablePos)
    const colIdx = findColIndex($from)
    if (rowIdx < 0 || colIdx < 0) return false

    const numCols = table.child(rowIdx).childCount
    const newRow = createEmptyBodyRow(state.schema, numCols)
    const children = tableChildren(table)
    children.push(newRow)
    const newTable = state.schema.nodes[TABLE].create(table.attrs, children)
    const newRowIdx = table.childCount
    const offsetInContent = cellOffsetInNewTableContent(newTable, newRowIdx, colIdx)
    dispatchReplaceWithCursor(state, dispatch, tablePos, table.nodeSize, newTable, offsetInContent)
    return true
  }
}
