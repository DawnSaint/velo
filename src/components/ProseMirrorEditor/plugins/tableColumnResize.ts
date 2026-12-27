// 表格列宽拖拽与双击重置插件 —— 取代 prosemirror-tables 的 columnResizing 与
// 残留的 tableResizeCursor，与 AutoWidthTableView 共享单一列宽真相源。
//
// 行为契约:
//   - 命中区: 单元格左/右边缘 HANDLE_WIDTH(6px)内显示列宽高亮线与 col-resize 光标，
//     支持最后一列右边缘拖拽(独立列宽 / Notion 风格)。
//   - 拖拽缩窄保护: mousedown 时通过 AutoWidthTableView.measureColumnMinWidth 实测
//     该列不拆词最小宽度(min-content)，拖拽下限取 max(MIN_COL_PX, min(startWidth, minContent))，
//     避免把超长无空格英文/代码胶囊在字符间强行断行，同时允许长文列自由缩窄。
//   - 零 DOM 竞态: 拖拽预览直接调用 AutoWidthTableView.previewColumnWidth 更新
//     <col> 与 table.style.width，mouseup 后仅写目标列 colwidth attr，其余列不动。
//   - 逃生口: 双击列边框重置该列为自动列宽；右键菜单可调 cmdResetTableColumnWidths
//     重置整表列宽；拖拽中按 Escape 取消本次拖拽。

import { Plugin, PluginKey } from 'prosemirror-state'
import type { Command, EditorState, Transaction } from 'prosemirror-state'
import { Decoration, DecorationSet } from 'prosemirror-view'
import type { EditorView } from 'prosemirror-view'
import type { Node as PMNode } from 'prosemirror-model'
import { TableMap } from 'prosemirror-tables'
import {
  AutoWidthTableView,
  MIN_COL_PX,
  getTableViewForDom,
} from '../editor/tableAutoWidth'
import {
  BODY_CELL,
  HEADER_CELL,
  findTableWrapper,
  resolveAnchor,
} from '../editor/shortcuts/commands/table/tableHelpers'

/** 列边框命中热区半宽(px)。 */
const HANDLE_WIDTH = 6

interface DraggingState {
  startX: number
  startWidth: number
  minWidth: number
  colIndex: number
  tableDom: HTMLTableElement
}

interface TableColumnResizeState {
  /** 当前命中的单元格 doc pos(open token 前的 gap)，无命中 = -1。 */
  activeHandle: number
  /** 当前拖拽态，未拖拽 = null。 */
  dragging: DraggingState | null
}

interface ResizeMeta {
  setHandle?: number
  setDragging?: DraggingState | null
}

export const tableColumnResizePluginKey = new PluginKey<TableColumnResizeState>(
  'tableColumnResizing',
)

function isTableCellNode(node: PMNode | null | undefined): boolean {
  return !!node && (node.type.name === BODY_CELL || node.type.name === HEADER_CELL)
}

function pointsAtCell(doc: PMNode, pos: number): boolean {
  if (pos < 0 || pos >= doc.content.size) return false
  const $pos = doc.resolve(pos)
  return isTableCellNode($pos.nodeAfter)
}

/** 沿 DOM 向上查找当前节点所在的 <td>/<th>(不越出 view.dom)。 */
function findDomCell(view: EditorView, target: EventTarget | null): HTMLTableCellElement | null {
  let cur: Node | null = target instanceof Node ? target : null
  while (cur && cur !== view.dom) {
    if (cur instanceof HTMLTableCellElement) return cur
    cur = cur.parentNode
  }
  return null
}

/** 沿 DOM 向上查找当前单元格所在的 <table>(不越出 view.dom)。 */
function findDomTable(view: EditorView, el: HTMLElement | null): HTMLTableElement | null {
  let cur: HTMLElement | null = el
  while (cur && cur !== view.dom) {
    if (cur instanceof HTMLTableElement) return cur
    cur = cur.parentElement
  }
  return null
}

interface HandleHit {
  cellPos: number
  colIndex: number
  tablePos: number
  tableDom: HTMLTableElement
}

/** 根据鼠标坐标与 DOM 单元格精确解析命中的列边框(含最后一列右边缘)。 */
function resolveHandleAtEvent(view: EditorView, event: MouseEvent): HandleHit | null {
  const cellDom = findDomCell(view, event.target)
  if (!cellDom) return null
  const tableDom = findDomTable(view, cellDom)
  if (!tableDom) return null

  const rect = cellDom.getBoundingClientRect()
  let side: 'left' | 'right' | null = null
  if (rect.right - event.clientX <= HANDLE_WIDTH && event.clientX <= rect.right + HANDLE_WIDTH) {
    side = 'right'
  } else if (event.clientX - rect.left <= HANDLE_WIDTH && event.clientX >= rect.left - HANDLE_WIDTH) {
    side = 'left'
  }
  if (!side) return null

  let innerPos: number
  try {
    innerPos = view.posAtDOM(cellDom, 0)
  } catch {
    return null
  }
  const $pos = view.state.doc.resolve(innerPos)
  let cellDepth = -1
  for (let d = $pos.depth; d > 0; d--) {
    if (isTableCellNode($pos.node(d))) {
      cellDepth = d
      break
    }
  }
  if (cellDepth < 2) return null

  const tableDepth = cellDepth - 2
  const table = $pos.node(tableDepth)
  if (table.type.name !== 'table') return null
  const tableStart = $pos.start(tableDepth)
  const tablePos = tableStart - 1
  const cellPos = $pos.before(cellDepth)
  const map = TableMap.get(table)
  const cellRect = map.findCell(cellPos - tableStart)

  if (side === 'right') {
    return {
      cellPos,
      colIndex: cellRect.right - 1,
      tablePos,
      tableDom,
    }
  }

  // 左侧边框:第 0 列左外框不可拖拽;其余列映射到紧邻左侧一列的右边框。
  if (cellRect.left === 0) return null
  const prevCol = cellRect.left - 1
  const prevCellRel = map.map[cellRect.top * map.width + prevCol]
  return {
    cellPos: tableStart + prevCellRel,
    colIndex: prevCol,
    tablePos,
    tableDom,
  }
}

/** 根据 cellPos 解析其所在列 index、表格节点与起始位置。 */
function resolveCellColumn(
  doc: PMNode,
  cellPos: number,
): { table: PMNode; tableStart: number; colIndex: number; map: TableMap } | null {
  if (!pointsAtCell(doc, cellPos)) return null
  const $cell = doc.resolve(cellPos)
  const table = $cell.node(-1)
  if (!table || table.type.name !== 'table') return null
  const tableStart = $cell.start(-1)
  const map = TableMap.get(table)
  const cellNode = $cell.nodeAfter
  if (!cellNode) return null
  const colIndex = map.colCount(cellPos - tableStart) + (Number(cellNode.attrs.colspan) || 1) - 1
  return { table, tableStart, colIndex, map }
}

/** 将某列宽度写入(width > 0)或清除(width == null)该列所有单元格的 colwidth attr。 */
function writeColumnWidth(
  state: EditorState,
  cellPos: number,
  width: number | null,
): Transaction | null {
  const info = resolveCellColumn(state.doc, cellPos)
  if (!info) return null
  const { table, tableStart, colIndex, map } = info
  const tr = state.tr

  for (let row = 0; row < map.height; row++) {
    const mapIndex = row * map.width + colIndex
    if (row > 0 && map.map[mapIndex] === map.map[mapIndex - map.width]) continue
    const relPos = map.map[mapIndex]
    const cell = table.nodeAt(relPos)
    if (!cell) continue
    const attrs = cell.attrs
    const colspan = Math.max(1, Number(attrs.colspan) || 1)
    const index = colspan === 1 ? 0 : colIndex - map.colCount(relPos)
    const existing = Array.isArray(attrs.colwidth) ? (attrs.colwidth as number[]) : null

    if (width == null) {
      if (!existing || !existing[index]) continue
      const next = existing.slice()
      next[index] = 0
      const allZero = next.every((v) => !v)
      tr.setNodeMarkup(tableStart + relPos, null, {
        ...attrs,
        colwidth: allZero ? null : next,
      })
    } else {
      const target = Math.max(MIN_COL_PX, Math.round(width))
      if (existing && existing[index] === target) continue
      const next = existing ? existing.slice() : new Array<number>(colspan).fill(0)
      next[index] = target
      tr.setNodeMarkup(tableStart + relPos, null, {
        ...attrs,
        colwidth: next,
      })
    }
  }

  return tr.docChanged ? tr : null
}

/** 构造列边框蓝线装饰。 */
function buildHandleDecorations(state: EditorState, cellPos: number, isDragging: boolean): DecorationSet {
  const info = resolveCellColumn(state.doc, cellPos)
  if (!info) return DecorationSet.empty
  const { table, tableStart, colIndex, map } = info
  const decorations: Decoration[] = []

  for (let row = 0; row < map.height; row++) {
    const index = colIndex + row * map.width
    const isRightEdge = colIndex === map.width - 1 || map.map[index] !== map.map[index + 1]
    const isTopOfSpan = row === 0 || map.map[index] !== map.map[index - map.width]
    if (!isRightEdge || !isTopOfSpan) continue
    const relPos = map.map[index]
    const cell = table.nodeAt(relPos)
    if (!cell) continue
    const endPos = tableStart + relPos + cell.nodeSize - 1
    const dom = document.createElement('div')
    dom.className = 'column-resize-handle'
    if (isDragging) {
      decorations.push(
        Decoration.node(tableStart + relPos, tableStart + relPos + cell.nodeSize, {
          class: 'column-resize-dragging',
        }),
      )
    }
    decorations.push(Decoration.widget(endPos, dom))
  }

  return DecorationSet.create(state.doc, decorations)
}

/**
 * 清除当前表格(或 anchorPos 所在表格)所有列的手动宽度,恢复自动列宽。
 * 不改动文本与对齐,增量序列化零字节 diff。
 */
export function cmdResetTableColumnWidths(anchorPos?: number): Command {
  return (state, dispatch) => {
    const $from = resolveAnchor(state, anchorPos)
    const wrapper = findTableWrapper($from)
    if (!wrapper) return false
    const { table, pos: tablePos } = wrapper
    const tableStart = tablePos + 1
    const tr = state.tr

    table.descendants((node, relPos) => {
      if (isTableCellNode(node) && Array.isArray(node.attrs.colwidth) && node.attrs.colwidth.some((w: number) => w > 0)) {
        tr.setNodeMarkup(tableStart + relPos, null, {
          ...node.attrs,
          colwidth: null,
        })
        return false
      }
      return true
    })

    if (!tr.docChanged) return false
    if (dispatch) dispatch(tr)
    return true
  }
}

export function createTableColumnResizePlugin(): Plugin<TableColumnResizeState> {
  return new Plugin<TableColumnResizeState>({
    key: tableColumnResizePluginKey,

    state: {
      init(): TableColumnResizeState {
        return { activeHandle: -1, dragging: null }
      },
      apply(tr, prev): TableColumnResizeState {
        const meta = tr.getMeta(tableColumnResizePluginKey) as ResizeMeta | undefined
        if (meta && meta.setHandle !== undefined) {
          return { activeHandle: meta.setHandle, dragging: null }
        }
        if (meta && meta.setDragging !== undefined) {
          return { activeHandle: prev.activeHandle, dragging: meta.setDragging }
        }
        if (prev.activeHandle > -1 && tr.docChanged) {
          const mapped = tr.mapping.map(prev.activeHandle, -1)
          const valid = pointsAtCell(tr.doc, mapped) ? mapped : -1
          return {
            activeHandle: valid,
            dragging: valid > -1 ? prev.dragging : null,
          }
        }
        return prev
      },
    },

    props: {
      nodeViews: {
        table(node, view) {
          return new AutoWidthTableView(node, view)
        },
      },

      attributes(state): Record<string, string> {
        const ps = tableColumnResizePluginKey.getState(state)
        return ps && (ps.activeHandle > -1 || ps.dragging) ? { class: 'resize-cursor' } : {}
      },

      decorations(state) {
        const ps = tableColumnResizePluginKey.getState(state)
        if (ps && ps.activeHandle > -1) {
          return buildHandleDecorations(state, ps.activeHandle, ps.dragging != null)
        }
        return DecorationSet.empty
      },

      handleDOMEvents: {
        mousemove(view, event) {
          if (!view.editable) return false
          const ps = tableColumnResizePluginKey.getState(view.state)
          if (!ps || ps.dragging) return false
          const hit = resolveHandleAtEvent(view, event)
          const nextHandle = hit ? hit.cellPos : -1
          if (nextHandle !== ps.activeHandle) {
            view.dispatch(
              view.state.tr.setMeta(tableColumnResizePluginKey, {
                setHandle: nextHandle,
              } satisfies ResizeMeta),
            )
          }
          return false
        },

        mouseleave(view) {
          if (!view.editable) return false
          const ps = tableColumnResizePluginKey.getState(view.state)
          if (ps && ps.activeHandle > -1 && !ps.dragging) {
            view.dispatch(
              view.state.tr.setMeta(tableColumnResizePluginKey, {
                setHandle: -1,
              } satisfies ResizeMeta),
            )
          }
          return false
        },

        dblclick(view, event) {
          if (!view.editable) return false
          const hit = resolveHandleAtEvent(view, event)
          if (!hit) return false
          const tr = writeColumnWidth(view.state, hit.cellPos, null)
          if (tr) view.dispatch(tr)
          event.preventDefault()
          return true
        },

        mousedown(view, event) {
          if (!view.editable || event.button !== 0) return false
          const ps = tableColumnResizePluginKey.getState(view.state)
          if (!ps || ps.dragging) return false

          const hit = resolveHandleAtEvent(view, event)
          if (!hit) return false

          const win = view.dom.ownerDocument.defaultView ?? window
          const body = view.dom.ownerDocument.body
          const tableView = getTableViewForDom(hit.tableDom)
          const startWidth = tableView
            ? tableView.getColumnWidth(hit.colIndex)
            : Math.max(MIN_COL_PX, Math.round(hit.tableDom.querySelector('tr')?.cells[hit.colIndex]?.offsetWidth || MIN_COL_PX))
          const measuredMin = tableView
            ? tableView.measureColumnMinWidth(hit.colIndex)
            : MIN_COL_PX
          // 若某列已因极端长串低于实测 minContent,允许往宽拖不瞬间暴跳,往窄拖则卡在当前宽不继续拆词。
          const minWidth = Math.max(MIN_COL_PX, Math.min(startWidth, measuredMin))

          const dragInfo: DraggingState = {
            startX: event.clientX,
            startWidth,
            minWidth,
            colIndex: hit.colIndex,
            tableDom: hit.tableDom,
          }

          tableView?.beginResizePreview()

          if (ps.activeHandle !== hit.cellPos) {
            view.dispatch(
              view.state.tr.setMeta(tableColumnResizePluginKey, {
                setHandle: hit.cellPos,
              } satisfies ResizeMeta),
            )
          }
          view.dispatch(
            view.state.tr.setMeta(tableColumnResizePluginKey, {
              setDragging: dragInfo,
            } satisfies ResizeMeta),
          )

          const prevCursor = body.style.cursor
          const prevUserSelect = body.style.userSelect
          body.style.cursor = 'col-resize'
          body.style.userSelect = 'none'

          let latestWidth = startWidth
          let moved = false

          const cleanup = () => {
            win.removeEventListener('mousemove', onMove)
            win.removeEventListener('mouseup', onUp)
            win.removeEventListener('keydown', onKeyDown)
            body.style.cursor = prevCursor
            body.style.userSelect = prevUserSelect
          }

          const endDrag = (commit: boolean) => {
            cleanup()
            const cur = tableColumnResizePluginKey.getState(view.state)
            if (commit && moved && cur && cur.activeHandle > -1) {
              tableView?.endResizePreview()
              const tr = writeColumnWidth(view.state, cur.activeHandle, latestWidth)
              if (tr) view.dispatch(tr)
            } else {
              tableView?.cancelPreview()
            }
            if (!view.isDestroyed) {
              view.dispatch(
                view.state.tr.setMeta(tableColumnResizePluginKey, {
                  setDragging: null,
                } satisfies ResizeMeta),
              )
            }
          }

          const onMove = (moveEvent: MouseEvent) => {
            if (moveEvent.isTrusted && moveEvent.buttons === 0) {
              endDrag(true)
              return
            }
            const delta = moveEvent.clientX - dragInfo.startX
            if (Math.abs(delta) >= 1) moved = true
            latestWidth = Math.max(dragInfo.minWidth, Math.round(dragInfo.startWidth + delta))
            tableView?.previewColumnWidth(dragInfo.colIndex, latestWidth)
          }

          const onUp = () => {
            endDrag(true)
          }

          const onKeyDown = (keyEvent: KeyboardEvent) => {
            if (keyEvent.key === 'Escape') {
              keyEvent.preventDefault()
              endDrag(false)
            }
          }

          win.addEventListener('mousemove', onMove)
          win.addEventListener('mouseup', onUp)
          win.addEventListener('keydown', onKeyDown)
          event.preventDefault()
          return true
        },
      },
    },
  })
}
