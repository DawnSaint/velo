// 表格操作命令 —— splice + replaceWith 整体表替换 + 光标定位补丁。
// 按职责拆分为 ./table/{tableHelpers,tableRowColCommands,tableMoveNavCommands}，此处统一重导出保持公开接口不变。
//
// 关键约束:
//   - replaceWith 的 `to` 必须 = `tablePos + oldTableSize`,不能用 `tablePos + oldTableSize - 1`。
//   - 光标定位在 replaceWith 之后的新 doc 上解析，避免 setSelection 校验 doc 引用同一性失败。

export {
  cmdAddRowAfter,
  cmdAddRowBefore,
  cmdDeleteRow,
  cmdDeleteTable,
  cmdAddColumnAfter,
  cmdAddColumnBefore,
  cmdDeleteColumn,
  canInsertTable,
  insertTable,
  insertTable2x2,
} from "./table/tableRowColCommands"

export {
  type Alignment,
  setCellAlignment,
  cmdMoveRow,
  cmdMoveColumn,
  cmdTableCellEnter,
  cmdTableCellHardBreak,
  cmdTableTab,
} from "./table/tableMoveNavCommands"

export { cmdResetTableColumnWidths } from "../../../plugins/tableColumnResize"
