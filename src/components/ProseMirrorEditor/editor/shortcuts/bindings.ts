// 快捷键注册集中入口 —— EditorInner.vue 一行 `import './editor/shortcuts'` 触发。
//
// 新加快捷键 = 在这里加 1 行 registerShortcut(...)（并同步到 src/utils/shortcuts.ts）
// 不需要碰 EditorInner.vue,也不需要碰 registry.ts(除非改 API)。

import { registerShortcut } from './registry'
import { toggleMarkWithWrap, clearInlineFormat } from './commands/markCommands'
import { setHeading, setParagraph, promoteHeading, demoteHeading } from './commands/blockCommands'
import { wrapInBulletList, wrapInOrderedList, wrapInBlockquote, wrapInCodeBlock } from './commands/listCommands'
import { cmdFormatCJKDocument } from './commands/cjkCommands'
import {
  canInsertTable,
  insertTable2x2,
  cmdAddRowAfter,
  cmdAddRowBefore,
  cmdDeleteRow,
  cmdDeleteColumn,
  cmdMoveRow,
  cmdMoveColumn,
} from './commands/tableCommands'
import { triggerTableSizePicker } from '../tableEditor'
import { triggerLinkEdit, triggerImageInsert } from './commands/linkCommands'
import { schema } from '../schema'

// ============================================================
//  文本 mark(选区 toggle / 空选区插包裹符 + setStoredMark)
// ============================================================

registerShortcut({
  id: 'format.bold',
  key: 'Mod-b',
  command: toggleMarkWithWrap(schema.marks.strong, '**'),
  label: '加粗',
  group: 'text',
})

registerShortcut({
  id: 'format.italic',
  key: 'Mod-i',
  command: toggleMarkWithWrap(schema.marks.emphasis, '*'),
  label: '斜体',
  group: 'text',
})

registerShortcut({
  id: 'format.strike',
  key: 'Mod-Shift-x',
  command: toggleMarkWithWrap(schema.marks.strike_through, '~~'),
  label: '删除线',
  group: 'text',
})

registerShortcut({
  id: 'format.highlight',
  key: 'Mod-Alt-h',
  command: toggleMarkWithWrap(schema.marks.highlight, '=='),
  label: '高亮',
  group: 'text',
})

registerShortcut({
  id: 'format.underline',
  key: 'Mod-u',
  command: toggleMarkWithWrap(schema.marks.underline, '<u>', '</u>', { skipSyntaxAutoFormat: true }),
  label: '下划线',
  group: 'text',
})

registerShortcut({
  id: 'format.superscript',
  key: 'Mod-Alt-.',
  command: toggleMarkWithWrap(schema.marks.superscript, '^'),
  label: '上标',
  group: 'text',
})

registerShortcut({
  id: 'format.subscript',
  key: 'Mod-Alt-,',
  command: toggleMarkWithWrap(schema.marks.subscript, '~'),
  label: '下标',
  group: 'text',
})

registerShortcut({
  id: 'format.clear',
  key: 'Mod-\\',
  command: clearInlineFormat,
  label: '清除格式',
  group: 'text',
})

registerShortcut({
  id: 'format.link',
  key: 'Mod-k',
  command: triggerLinkEdit,
  label: '链接',
  group: 'text',
})

registerShortcut({
  id: 'format.image',
  key: 'Mod-Shift-i',
  command: triggerImageInsert,
  label: '插入图片',
  group: 'text',
})

// ============================================================
//  块级(标题 / 段落)
// ============================================================

registerShortcut({
  id: 'block.paragraph',
  key: 'Mod-0',
  command: setParagraph(schema),
  label: '段落',
  group: 'block',
})

for (const level of [1, 2, 3, 4, 5, 6] as const) {
  registerShortcut({
    id: `block.heading${level}`,
    key: `Mod-${level}`,
    command: setHeading(schema, level),
    label: `标题 ${level}`,
    group: 'block',
  })
}

// ============================================================
//  列表 / 引用 / 代码块
// ============================================================

registerShortcut({
  id: 'block.orderedList',
  key: 'Mod-Shift-7',
  command: wrapInOrderedList(schema),
  label: '有序列表',
  group: 'block',
})

registerShortcut({
  id: 'block.bulletList',
  key: 'Mod-Shift-8',
  command: wrapInBulletList(schema),
  label: '无序列表',
  group: 'block',
})

registerShortcut({
  id: 'block.blockquote',
  key: 'Mod-Shift->',
  command: wrapInBlockquote(schema),
  label: '引用',
  group: 'block',
})

registerShortcut({
  id: 'block.codeBlock',
  key: 'Mod-Shift-c',
  command: wrapInCodeBlock(schema),
  label: '代码块',
  group: 'block',
})

// ============================================================
//  表格
// ============================================================

registerShortcut({
  id: 'table.insert',
  key: 'Mod-t',
  command: (state, dispatch, view) => {
    if (!canInsertTable(state)) return false
    if (view && !view.editable) return false
    if (!dispatch) return true
    if (view && triggerTableSizePicker(view)) return true
    return insertTable2x2(schema)(state, dispatch, view)
  },
  label: '插入表格',
  group: 'table',
})

// —— 表格操作快捷键(仅在表格内生效) ——
registerShortcut({
  id: 'table.addRowAfter',
  key: 'Mod-Enter',
  command: cmdAddRowAfter(schema),
  label: '表格:下方插入行',
  group: 'table',
  tableAction: 'add-row-after',
})
registerShortcut({
  id: 'table.addRowBefore',
  key: 'Mod-Shift-Enter',
  command: cmdAddRowBefore(schema),
  label: '表格:上方插入行',
  group: 'table',
  tableAction: 'add-row-before',
})
registerShortcut({
  id: 'table.deleteRow',
  key: 'Mod-Backspace',
  command: cmdDeleteRow(schema),
  label: '表格:删除当前行',
  group: 'table',
  tableAction: 'delete-row',
})
registerShortcut({
  id: 'table.deleteColumn',
  key: 'Mod-Shift-Backspace',
  command: cmdDeleteColumn(schema),
  label: '表格:删除当前列',
  group: 'table',
  tableAction: 'delete-column',
})

// —— 表格行/列移动快捷键 ——
// 主键为 Alt-Arrow（菜单展示更简洁），附加默认键 Mod-Shift-Arrow。
registerShortcut({
  id: 'table.moveRowUp',
  key: 'Alt-ArrowUp',
  extraKeys: ['Mod-Shift-ArrowUp'],
  command: cmdMoveRow(-1),
  label: '表格:上移行',
  group: 'table',
  tableAction: 'move-row-up',
})
registerShortcut({
  id: 'table.moveRowDown',
  key: 'Alt-ArrowDown',
  extraKeys: ['Mod-Shift-ArrowDown'],
  command: cmdMoveRow(1),
  label: '表格:下移行',
  group: 'table',
  tableAction: 'move-row-down',
})
registerShortcut({
  id: 'table.moveColumnLeft',
  key: 'Alt-ArrowLeft',
  extraKeys: ['Mod-Shift-ArrowLeft'],
  command: cmdMoveColumn(-1),
  label: '表格:左移列',
  group: 'table',
  tableAction: 'move-column-left',
})
registerShortcut({
  id: 'table.moveColumnRight',
  key: 'Alt-ArrowRight',
  extraKeys: ['Mod-Shift-ArrowRight'],
  command: cmdMoveColumn(1),
  label: '表格:右移列',
  group: 'table',
  tableAction: 'move-column-right',
})

// ============================================================
//  标题级别升降
// ============================================================

registerShortcut({
  id: 'block.promoteHeading',
  key: 'Mod-=',
  command: promoteHeading(schema),
  label: '提升标题级别',
  group: 'block',
})

registerShortcut({
  id: 'block.demoteHeading',
  key: 'Mod--',
  command: demoteHeading(schema),
  label: '降低标题级别',
  group: 'block',
})

// ============================================================
//  排版格式化
// ============================================================

registerShortcut({
  id: 'format.cjk',
  key: 'Mod-Shift-l',
  command: cmdFormatCJKDocument(schema),
  label: '格式化排版',
  group: 'text',
})
