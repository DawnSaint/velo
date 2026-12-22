import { TextSelection, type Command } from 'prosemirror-state'
import { keymap } from 'prosemirror-keymap'
import { liftEmptyBlock, splitBlock } from 'prosemirror-commands'
import { liftListItem, sinkListItem } from 'prosemirror-schema-list'
import { triggerNextMathBlockAutoEdit } from '../nodes/MathNodeViews'
import { cmdTableTab } from './shortcuts/commands/tableCommands'

export function headingToParagraph(state: any, dispatch?: any): boolean {
  const { $from } = state.selection
  const node = $from.node()
  if (
    node.type.name === 'heading'
    && state.selection.empty
    && $from.parentOffset === 0
  ) {
    if (dispatch) {
      const paragraphType = state.schema.nodes.paragraph
      dispatch(
        state.tr.setBlockType(
          $from.before(),
          $from.after(),
          paragraphType,
        ),
      )
    }
    return true
  }
  return false
}

// baseKeymap 的 joinBackward 在「空段落 + 前一个兄弟是列表」时会把空段落合并进列表末尾 list_item。
export function emptyParaBeforeListBackspace(state: any, dispatch?: any): boolean {
  const { selection } = state
  if (!selection.empty) return false
  const $from = selection.$from
  if ($from.parentOffset !== 0) return false
  if ($from.parent.type.name !== 'paragraph') return false
  if ($from.parent.content.size > 0) return false

  const parentDepth = $from.depth - 1
  if (parentDepth < 0) return false
  const paraIndex = $from.index(parentDepth)
  if (paraIndex === 0) return false

  const parent = $from.node(parentDepth)
  const prevSibling = parent.child(paraIndex - 1)
  if (prevSibling.type.name !== 'bullet_list' && prevSibling.type.name !== 'ordered_list') {
    return false
  }

  if (dispatch) {
    const tr = state.tr
    const paraStart = $from.before($from.depth)
    const paraEnd = paraStart + $from.parent.nodeSize
    tr.delete(paraStart, paraEnd)
    const $pos = tr.doc.resolve(Math.min(paraStart, tr.doc.content.size))
    tr.setSelection(TextSelection.near($pos, -1))
    dispatch(tr)
  }
  return true
}

const CODE_LIKE = new Set(['code_block', 'math_inline', 'math_block'])

// code_block 内 Mod-a 只选 block 范围,而不是整个 doc。
export const selectInsideCodeBlock: Command = (state, dispatch) => {
  const { $from } = state.selection
  if ($from.parent.type.name !== 'code_block') return false
  const blockStart = $from.start()
  const blockEnd = $from.end()
  if (blockStart === blockEnd) {
    if (dispatch) {
      dispatch(state.tr.setSelection(TextSelection.create(state.doc, blockStart)))
    }
    return true
  }
  if (dispatch) {
    dispatch(state.tr.setSelection(TextSelection.create(state.doc, blockStart, blockEnd)))
  }
  return true
}

export const tabIndent = keymap({
  Tab: (state, dispatch) => {
    const { $from } = state.selection

    if (cmdTableTab(1)(state, dispatch)) return true

    const isInListItem = (() => {
      for (let d = $from.depth; d > 0; d--) {
        if ($from.node(d).type.name === 'list_item') return true
      }
      return false
    })()
    if (isInListItem) {
      if (sinkListItem(state.schema.nodes.list_item)(state, dispatch)) return true
      if (dispatch) dispatch(state.tr.insertText('    '))
      return true
    }

    for (let d = $from.depth; d > 0; d--) {
      const name = $from.node(d).type.name
      if (CODE_LIKE.has(name)) {
        if (dispatch) dispatch(state.tr.insertText('    '))
        return true
      }
    }

    const node = $from.node()
    if (node.type.name === 'paragraph' || node.type.name === 'heading') {
      if (dispatch) dispatch(state.tr.insertText('    '))
      return true
    }
    return false
  },
  'Shift-Tab': (state, dispatch) => {
    if (cmdTableTab(-1)(state, dispatch)) return true

    const { $from } = state.selection
    const isInListItem = (() => {
      for (let d = $from.depth; d > 0; d--) {
        if ($from.node(d).type.name === 'list_item') return true
      }
      return false
    })()
    if (isInListItem) {
      return liftListItem(state.schema.nodes.list_item)(state, dispatch)
    }
    // 返回 true 阻止 Shift-Tab 把焦点移出 contentEditable。
    return true
  },
})

export function codeBlockEnter(state: any, dispatch?: any): boolean {
  const { $head } = state.selection
  if ($head.parent.type.name !== 'code_block') return false
  if (dispatch) dispatch(state.tr.insertText('\n'))
  return true
}

// math_block 末尾 $$ 之后按 Enter 跳出块;中间按 Enter 只插换行。
export function mathBlockEnter(state: any, dispatch?: any): boolean {
  const { $head } = state.selection
  if ($head.parent.type.name !== 'math_block') return false
  if ($head.parentOffset === $head.parent.content.size) {
    const end = $head.after()
    const paragraphType = state.schema.nodes.paragraph
    const tr = state.tr.replaceWith(end, end, paragraphType.create())
    tr.setSelection(TextSelection.near(tr.doc.resolve(end), 1))
    if (dispatch) dispatch(tr.scrollIntoView())
    return true
  }
  if (dispatch) dispatch(state.tr.insertText('\n'))
  return true
}

export function codeBlockExit(state: any, dispatch?: any): boolean {
  const { $head } = state.selection
  if ($head.parent.type.name !== 'code_block') return false
  const end = $head.after()
  const paragraphType = state.schema.nodes.paragraph
  const tr = state.tr.replaceWith(end, end, paragraphType.create())
  tr.setSelection(TextSelection.near(tr.doc.resolve(end), 1))
  if (dispatch) dispatch(tr.scrollIntoView())
  return true
}

export function shiftEnterExitBlock(state: any, dispatch?: any): boolean {
  const { $head } = state.selection
  let blockDepth = -1
  for (let d = $head.depth; d > 0; d--) {
    const name = $head.node(d).type.name
    if (name === 'blockquote' || name === 'alert') {
      blockDepth = d
      break
    }
  }
  if (blockDepth < 0) return false
  if ($head.parent.content.size === 0) return liftEmptyBlock(state, dispatch)
  const end = $head.after(blockDepth)
  const paragraphType = state.schema.nodes.paragraph
  const tr = state.tr.replaceWith(end, end, paragraphType.create())
  tr.setSelection(TextSelection.near(tr.doc.resolve(end), 1))
  if (dispatch) dispatch(tr.scrollIntoView())
  return true
}

export function shiftEnterListItem(state: any, dispatch?: any): boolean {
  const { selection } = state
  if (!selection.empty) return false
  const { $from } = selection
  let listItemDepth = -1
  for (let d = $from.depth; d > 0; d--) {
    if ($from.node(d).type.name === 'list_item') {
      listItemDepth = d
      break
    }
  }
  if (listItemDepth < 0) return false
  const directChild = $from.node(listItemDepth + 1)
  if (!directChild || directChild.type.name !== 'paragraph') return false
  return splitBlock(state, dispatch)
}

export function dollarEnterCmd(state: any, dispatch?: any): boolean {
  const { $from } = state.selection
  const lineStart = $from.start()
  const before = state.doc.textBetween(lineStart, $from.pos, '\n', '\n')
  if (before !== '$$') return false
  const mathBlockType = state.schema.nodes.math_block
  if (!mathBlockType) return false
  const newMathBlock = mathBlockType.create(null, state.schema.text('$$\n\n$$'))
  triggerNextMathBlockAutoEdit(newMathBlock)
  const tr = state.tr
  const afterContent = state.doc.textBetween($from.pos, $from.after(), '\n', '\n')
  if (afterContent.length === 0) {
    tr.replaceWith($from.before(), $from.after(), newMathBlock)
  } else {
    tr.delete(lineStart, $from.pos)
    tr.insert($from.before(), newMathBlock)
  }
  tr.setSelection(TextSelection.create(tr.doc, $from.before() + 4))
  if (dispatch) dispatch(tr)
  return true
}

export const dollarEnterToMathBlock = keymap({
  Enter: dollarEnterCmd,
})

// list_item 内嵌套 block(blockquote / alert)的 Enter 守卫:避免 liftListItem 误把整个 list_item 提升。
export function splitInListItemNestedBlock(state: any, dispatch?: any): boolean {
  const { selection } = state
  if (!selection.empty) return false
  const { $from } = selection

  let listItemDepth = -1
  for (let d = $from.depth; d > 0; d--) {
    if ($from.node(d).type.name === 'list_item') {
      listItemDepth = d
      break
    }
  }
  if (listItemDepth < 0) return false

  const directChild = $from.node(listItemDepth + 1)
  if (directChild && directChild.type.name === 'paragraph') return false

  if ($from.parent.content.size === 0) return liftEmptyBlock(state, dispatch)
  return splitBlock(state, dispatch)
}
