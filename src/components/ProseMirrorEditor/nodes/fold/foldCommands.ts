import { TextSelection } from 'prosemirror-state'
import type { EditorState, Transaction } from 'prosemirror-state'
import { Fragment, Slice } from 'prosemirror-model'
import type { Node as PMNode } from 'prosemirror-model'
import type { EditorView } from 'prosemirror-view'
import { schema } from '../../editor/schema'
import { computeFoldRange, foldKey, isFoldable } from './foldState'

/** 折叠区段最后一个 textblock 的末尾 inline 位置。 */
export function endOfRangeInsertPos(doc: PMNode, range: [number, number]): number {
  let best = -1
  doc.nodesBetween(range[0], range[1], (node, p) => {
    if (node.isTextblock) {
      const end = p + node.nodeSize - 1
      if (end > best) best = end
    }
  })
  return best > range[0] ? best : range[1] - 1
}

/** 检测光标紧贴折叠态 fold_placeholder 之后，命中返回折叠点与区段。 */
export function placeholderAfterCursor(
  state: EditorState,
): { contentStart: number, range: [number, number] } | null {
  const sel = state.selection
  if (!sel.empty) return null
  const $from = state.doc.resolve(sel.from)
  const before = $from.nodeBefore
  if (!before || before.type.name !== 'fold_placeholder') return null
  const $ph = state.doc.resolve(sel.from - 1)
  for (let depth = $ph.depth; depth > 0; depth--) {
    const ancestor = $ph.node(depth)
    if (isFoldable(ancestor)) {
      const contentStart = $ph.start(depth)
      const s = foldKey.getState(state)
      if (!s || !s.collapsedSet.has(contentStart)) return null
      const range = computeFoldRange(ancestor, contentStart, state.doc)
      if (!range || range[1] <= range[0]) return null
      return { contentStart, range }
    }
  }
  return null
}

function stripFoldPlaceholdersFromFragment(fragment: Fragment): Fragment {
  let changed = false
  const children: PMNode[] = []
  fragment.forEach((child) => {
    if (child.type.name === 'fold_placeholder') {
      changed = true
      return
    }
    if (child.childCount > 0) {
      const nextContent = stripFoldPlaceholdersFromFragment(child.content)
      if (nextContent !== child.content) {
        changed = true
        children.push(child.copy(nextContent))
        return
      }
    }
    children.push(child)
  })
  return changed ? Fragment.fromArray(children) : fragment
}

export function stripFoldPlaceholders(slice: Slice): Slice {
  const next = stripFoldPlaceholdersFromFragment(slice.content)
  return next === slice.content ? slice : new Slice(next, slice.openStart, slice.openEnd)
}

interface FoldSelectionRange {
  copyFrom: number
  copyTo: number
  deleteFrom: number
  deleteTo: number
  toRemove: number[]
}

/** 计算选区覆盖 fold_placeholder 时的扩展范围，供删除 / 复制 / 剪切共用。 */
function computeFoldSelectionRange(state: EditorState): FoldSelectionRange | null {
  const s = foldKey.getState(state)
  if (!s || s.collapsedSet.size === 0) return null
  const sel = state.selection
  if (sel.empty) return null

  const doc = state.doc
  let deleteFrom = sel.from
  let deleteTo = sel.to
  let copyFrom = sel.from
  let copyTo = sel.to
  const toRemove: number[] = []
  let firstPhPos = -1
  let firstPhRangeStart = -1

  doc.nodesBetween(sel.from, sel.to, (node, nodePos) => {
    if (node.type.name !== 'fold_placeholder') return
    const $pos = doc.resolve(nodePos)
    for (let depth = $pos.depth; depth > 0; depth--) {
      const ancestor = $pos.node(depth)
      if (isFoldable(ancestor)) {
        const contentStart = $pos.start(depth)
        const range = computeFoldRange(ancestor, contentStart, doc)
        if (range) {
          if (firstPhPos < 0) {
            firstPhPos = nodePos
            firstPhRangeStart = range[0]
          }
          const headerStart = contentStart - 1
          const coversHeader = sel.from < nodePos
          const blockEnd = (coversHeader && ancestor.type.name === 'list_item')
            ? range[1] + 1
            : range[1]
          if (coversHeader) {
            if (headerStart < deleteFrom) deleteFrom = headerStart
            if (headerStart < copyFrom) copyFrom = headerStart
          }
          if (blockEnd > deleteTo) deleteTo = blockEnd
          if (blockEnd > copyTo) copyTo = blockEnd
          if (!toRemove.includes(contentStart)) toRemove.push(contentStart)
        }
        break
      }
    }
  })

  if (toRemove.length === 0) return null

  if (firstPhPos >= 0 && sel.from >= firstPhPos && copyFrom === sel.from && sel.from < firstPhRangeStart) {
    copyFrom = firstPhRangeStart
  }

  return { copyFrom, copyTo, deleteFrom, deleteTo, toRemove }
}

/** 拦截覆盖 fold_placeholder 的 copy / cut 事件，连同折叠内容写入剪贴板。 */
export function handleFoldClipboard(
  view: EditorView,
  event: ClipboardEvent,
  isCut: boolean,
): boolean {
  if (isCut && !view.editable) return false
  if (!event.clipboardData) return false
  const range = computeFoldSelectionRange(view.state)
  if (!range) return false

  const slice = view.state.doc.slice(range.copyFrom, range.copyTo)
  const { dom, text } = view.serializeForClipboard(slice)
  event.preventDefault()
  event.clipboardData.clearData()
  event.clipboardData.setData('text/html', dom.innerHTML)
  event.clipboardData.setData('text/plain', text)

  if (isCut) {
    view.dispatch(
      view.state.tr
        .delete(range.deleteFrom, range.deleteTo)
        .setMeta(foldKey, { remove: range.toRemove })
        .setMeta('uiEvent', 'cut')
        .scrollIntoView(),
    )
  }
  return true
}

/** 搜索命中折叠区段时幂等展开，返回 true 表示本次确实展开过。 */
export function ensureFoldExpandedAt(view: EditorView, pos: number): boolean {
  if (view.isDestroyed) return false
  const $pos = view.state.doc.resolve(pos)
  for (let depth = $pos.depth; depth > 0; depth--) {
    const node = $pos.node(depth)
    if (!isFoldable(node)) continue
    const start = $pos.start(depth)
    const s = foldKey.getState(view.state)
    if (!s || !s.collapsedSet.has(start)) return false
    view.dispatch(view.state.tr.setMeta(foldKey, { toggle: start }))
    return true
  }
  return false
}

export function foldDeleteCommand(
  state: EditorState,
  dispatch?: (tr: Transaction) => void,
): boolean {
  const range = computeFoldSelectionRange(state)
  if (!range) return false

  if (dispatch) {
    dispatch(state.tr.delete(range.deleteFrom, range.deleteTo).setMeta(foldKey, { remove: range.toRemove }))
  }
  return true
}

export function foldEnterCommand(
  state: EditorState,
  dispatch?: (tr: Transaction) => void,
): boolean {
  const info = placeholderAfterCursor(state)
  if (!info) return false
  if (!dispatch) return true
  const endPos = endOfRangeInsertPos(state.doc, info.range)
  const tr = state.tr
  tr.setMeta(foldKey, { toggle: info.contentStart })
  const insertPos = endPos + 1
  const para = schema.nodes.paragraph.create()
  tr.insert(insertPos, para)
  tr.setSelection(TextSelection.create(tr.doc, insertPos + 1))
  dispatch(tr)
  return true
}
