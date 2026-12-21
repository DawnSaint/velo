import { afterEach, describe, expect, it, vi } from 'vitest'
import { EditorState, TextSelection } from 'prosemirror-state'
import { EditorView } from 'prosemirror-view'
import { columnResizing, tableEditing } from 'prosemirror-tables'
import { schema } from '../../editor/schema'
import { fromMarkdown } from '../../editor/markdownIO'
import { AutoWidthTableView } from '../../editor/tableAutoWidth'
import { createTableInsertHandlePlugin } from '../tableInsertHandle'
import { customCaretPlugin } from '../customCaret'
import {
  cmdAddColumnAfter,
  cmdAddRowAfter,
  cmdDeleteColumn,
  cmdDeleteRow,
} from '../../editor/shortcuts/commands/tableCommands'

function makeRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect
}

/** 为表格 DOM 注入可控几何布局，模拟真实浏览器中的多行多列坐标。 */
function mockTableGeometry(
  host: HTMLElement,
  table: HTMLTableElement,
  colWidths: number[],
  rowHeights: number[],
  origin = { left: 100, top: 80 },
) {
  const totalW = colWidths.reduce((a, b) => a + b, 0)
  const totalH = rowHeights.reduce((a, b) => a + b, 0)
  vi.spyOn(host, 'getBoundingClientRect').mockReturnValue(makeRect(0, 0, 1200, 800))
  const wrapper = table.parentElement
  if (wrapper && wrapper !== host) {
    vi.spyOn(wrapper, 'getBoundingClientRect').mockReturnValue(makeRect(origin.left, origin.top, Math.max(totalW, 600), totalH))
  }
  vi.spyOn(table, 'getBoundingClientRect').mockReturnValue(makeRect(origin.left, origin.top, totalW, totalH))

  const rows = Array.from(table.querySelectorAll('tr'))
  let y = origin.top
  rows.forEach((tr, rIdx) => {
    const rh = rowHeights[rIdx] ?? 40
    vi.spyOn(tr, 'getBoundingClientRect').mockReturnValue(makeRect(origin.left, y, totalW, rh))
    let x = origin.left
    Array.from(tr.cells).forEach((cell, cIdx) => {
      const cw = colWidths[cIdx] ?? 100
      vi.spyOn(cell, 'getBoundingClientRect').mockReturnValue(makeRect(x, y, cw, rh))
      x += cw
    })
    y += rh
  })
}

const cleanups: Array<() => void> = []

function mountTable(md: string, withCustomCaret = false) {
  const host = document.createElement('div')
  host.style.overflow = 'auto'
  const editorMount = document.createElement('div')
  host.appendChild(editorMount)
  document.body.appendChild(host)

  const onInsert = vi.fn()
  const plugins = [
    columnResizing({ defaultCellMinWidth: 48, View: AutoWidthTableView }),
    tableEditing(),
    createTableInsertHandlePlugin({ onInsert }),
  ]
  if (withCustomCaret) plugins.push(customCaretPlugin)

  const state = EditorState.create({
    schema,
    doc: fromMarkdown(md, schema),
    plugins,
  })
  const view = new EditorView(editorMount, { state })
  const cleanup = () => {
    view.destroy()
    host.remove()
  }
  cleanups.push(cleanup)
  return { host, editorMount, view, onInsert }
}

afterEach(() => {
  while (cleanups.length) cleanups.pop()?.()
  vi.restoreAllMocks()
})

const SAMPLE_TABLE = [
  '| A | B | C | D |',
  '| - | - | - | - |',
  '| 1 | 2 | 3 | 4 |',
  '| 5 | 6 | 7 | 8 |',
].join('\n')

function visibleEls(host: HTMLElement, selector: string): HTMLElement[] {
  return Array.from(host.querySelectorAll<HTMLElement>(selector)).filter(el => el.style.display !== 'none')
}

describe('tableInsertHandle', () => {
  it('hover 某单元格时仅显示该行该列的短胶囊拾取条与共线插入圆点（贴近表格 8px）', () => {
    const { host, view } = mountTable(SAMPLE_TABLE)
    const table = view.dom.querySelector('table')!
    mockTableGeometry(host, table, [120, 140, 160, 180], [40, 80, 40])

    const targetCell = table.querySelectorAll('tr')[1].cells[2] // row 1, col 2
    targetCell.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 400, clientY: 140 }))

    const rowHandles = visibleEls(host, '.velo-t-pick-handle-row')
    const colHandles = visibleEls(host, '.velo-t-pick-handle-col')
    expect(rowHandles).toHaveLength(1)
    expect(rowHandles[0].dataset.row).toBe('1')
    expect(colHandles).toHaveLength(1)
    expect(colHandles[0].dataset.col).toBe('2')

    // 胶囊长度只是短段，不覆盖整行（80px）或整列（160px）
    expect(Number.parseFloat(rowHandles[0].style.height)).toBeLessThanOrEqual(20)
    expect(Number.parseFloat(colHandles[0].style.width)).toBeLessThanOrEqual(28)

    // 轨道中心线贴近表格边缘 8px（left = 100 - 8 = 92, top = 80 - 8 = 72）
    const rowHandleCenterX = Number.parseFloat(rowHandles[0].style.left) + Number.parseFloat(rowHandles[0].style.width) / 2
    const colHandleCenterY = Number.parseFloat(colHandles[0].style.top) + Number.parseFloat(colHandles[0].style.height) / 2
    expect(rowHandleCenterX).toBe(92)
    expect(colHandleCenterY).toBe(72)

    // 仅显示当前行上下 2 个点 + 当前列左右 2 个点，且与胶囊共线
    const visibleDots = visibleEls(host, '.velo-t-insert-dot')
    expect(visibleDots).toHaveLength(4)
    const rowDots = visibleDots.filter(d => Math.abs((Number.parseFloat(d.style.left) + 7) - rowHandleCenterX) <= 1)
    const colDots = visibleDots.filter(d => Math.abs((Number.parseFloat(d.style.top) + 7) - colHandleCenterY) <= 1)
    expect(rowDots).toHaveLength(2)
    expect(colDots).toHaveLength(2)
  })

  it('在相邻单元格间切换时复用同一胶囊/圆点节点并挂载 .velo-t-sliding 平滑滑动动效', () => {
    const { host, view } = mountTable(SAMPLE_TABLE)
    const table = view.dom.querySelector('table')!
    mockTableGeometry(host, table, [100, 100, 100, 100], [40, 40, 40])

    const dotsRoot = host.querySelector<HTMLElement>('.velo-t-insert-dots')
    const cell1 = table.querySelectorAll('tr')[1].cells[1]
    const cell2 = table.querySelectorAll('tr')[1].cells[2]

    // 初次进入表格不启用滑动动效（避免从 (0,0) 飞入）
    cell1.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }))
    const rootAfterEnter = host.querySelector<HTMLElement>('.velo-t-insert-dots')!
    expect(dotsRoot).toBeNull()
    expect(rootAfterEnter.classList.contains('velo-t-sliding')).toBe(false)
    const colHandleBefore = visibleEls(host, '.velo-t-pick-handle-col')[0]

    // 移动到相邻单元格：复用同一 DOM 节点并挂上 .velo-t-sliding
    cell2.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }))
    expect(rootAfterEnter.classList.contains('velo-t-sliding')).toBe(true)
    const colHandleAfter = visibleEls(host, '.velo-t-pick-handle-col')[0]
    expect(colHandleAfter).toBe(colHandleBefore)
    expect(colHandleAfter.dataset.col).toBe('2')

    // 布局变化（列宽锁定）时撤销 .velo-t-sliding，避免橡皮筋拖影
    table.dispatchEvent(new CustomEvent('velo:table-layout-change', { bubbles: true }))
    expect(rootAfterEnter.classList.contains('velo-t-sliding')).toBe(false)
  })

  it('光标 focus 进入 AutoWidthTableView（.tableWrapper 包裹）表格单元时无需 mousemove 即显示当前行列浮层', () => {
    const { host, view } = mountTable(SAMPLE_TABLE)
    const table = view.dom.querySelector('table')!
    mockTableGeometry(host, table, [100, 100, 100, 100], [40, 40, 40])

    let cellTextPos = -1
    view.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === '8') cellTextPos = pos
    })
    expect(cellTextPos).toBeGreaterThan(0)
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, cellTextPos)))

    expect(visibleEls(host, '.velo-t-pick-handle-row').map(el => el.dataset.row)).toEqual(['2'])
    expect(visibleEls(host, '.velo-t-pick-handle-col').map(el => el.dataset.col)).toEqual(['3'])
    expect(visibleEls(host, '.velo-t-insert-dot')).toHaveLength(4)
  })

  it('插入/删除行或列及收到 velo:table-layout-change 后立即同步浮层坐标', () => {
    const { host, view } = mountTable(SAMPLE_TABLE)
    let table = view.dom.querySelector('table')!
    mockTableGeometry(host, table, [100, 100, 100, 100], [40, 40, 40])

    let pos2 = -1
    view.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === '2') pos2 = pos
    })
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos2)))
    expect(visibleEls(host, '.velo-t-pick-handle-row').map(el => el.dataset.row)).toEqual(['1'])

    // 1) 插入一行：浮层立即跟随到新增行（row 2）
    cmdAddRowAfter(schema)(view.state, view.dispatch, view)
    table = view.dom.querySelector('table')!
    mockTableGeometry(host, table, [100, 100, 100, 100], [40, 40, 40, 40])
    table.dispatchEvent(new CustomEvent('velo:table-layout-change', { bubbles: true }))
    expect(visibleEls(host, '.velo-t-pick-handle-row').map(el => el.dataset.row)).toEqual(['2'])

    // 2) 删除当前行：行句柄立即更新且不残留越界句柄
    cmdDeleteRow(schema)(view.state, view.dispatch, view)
    table = view.dom.querySelector('table')!
    expect(table.querySelectorAll('tr')).toHaveLength(3)
    expect(visibleEls(host, '.velo-t-pick-handle-row')).toHaveLength(1)

    // 3) 删除一列后模拟 AutoWidthTableView rAF 锁定新列宽 → 列胶囊横坐标立即重对齐
    cmdDeleteColumn(schema)(view.state, view.dispatch, view)
    table = view.dom.querySelector('table')!
    expect(table.querySelector('tr')!.cells).toHaveLength(3)
    mockTableGeometry(host, table, [200, 200, 200], [40, 40, 40])
    table.dispatchEvent(new CustomEvent('velo:table-layout-change', { bubbles: true }))

    const colHandles = visibleEls(host, '.velo-t-pick-handle-col')
    expect(colHandles).toHaveLength(1)
    const activeCol = Number(colHandles[0].dataset.col)
    const expectedCenterX = 100 + activeCol * 200 + 100
    const actualCenterX = Number.parseFloat(colHandles[0].style.left) + Number.parseFloat(colHandles[0].style.width) / 2
    expect(Math.abs(actualCenterX - expectedCenterX)).toBeLessThanOrEqual(1)
  })

  it('插入新列后收到 velo:table-layout-change 时自绘光标同步跳到新列左侧（不滞留旧坐标）', () => {
    const { host, editorMount, view } = mountTable(SAMPLE_TABLE, true)
    let table = view.dom.querySelector('table')!
    mockTableGeometry(host, table, [100, 100, 100, 100], [40, 40, 40])
    vi.spyOn(editorMount, 'getBoundingClientRect').mockReturnValue(makeRect(0, 0, 1200, 800))
    vi.spyOn(view, 'hasFocus').mockReturnValue(true)

    // Mock Canvas fontBoxHeight 度量（jsdom 默认无真实字形度量）
    const origGetContext = HTMLCanvasElement.prototype.getContext
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement, id: string) {
      if (id === '2d') {
        return {
          font: '',
          measureText: () => ({ fontBoundingBoxAscent: 12, fontBoundingBoxDescent: 4 }),
        } as unknown as CanvasRenderingContext2D
      }
      return origGetContext.call(this, id as never)
    })

    // 选中第 1 行第 1 列（"2"）并插入新列
    let pos2 = -1
    view.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === '2') pos2 = pos
    })
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos2)))
    cmdAddColumnAfter(schema)(view.state, view.dispatch, view)

    table = view.dom.querySelector('table')!
    // 模拟 rAF 锁定前光标坐标落在旧位置（380px），锁定后新列左缘移至 312px
    let mockCaretLeft = 380
    vi.spyOn(view, 'coordsAtPos').mockImplementation(() => ({
      left: mockCaretLeft,
      right: mockCaretLeft,
      top: 120,
      bottom: 136,
    }))
    // 模拟行高/字号样式让 resolveCaret 命中 as-is（H=16 === F=16）
    const origGetCS = window.getComputedStyle
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element) => {
      const base = origGetCS.call(window, el)
      return new Proxy(base, {
        get(target, prop) {
          if (prop === 'lineHeight') return '24px'
          if (prop === 'fontSize') return '16px'
          if (prop === 'fontFamily') return 'sans-serif'
          const val = Reflect.get(target, prop)
          return typeof val === 'function' ? val.bind(target) : val
        },
      })
    })

    // 首次同步停在旧坐标 380px
    table.dispatchEvent(new CustomEvent('velo:table-layout-change', { bubbles: true }))
    const fakeCaret = editorMount.querySelector<HTMLElement>('.velo-fake-caret')!
    expect(fakeCaret.style.display).toBe('block')
    expect(fakeCaret.style.left).toBe('380px')

    // AutoWidthTableView 锁定新列宽后派发事件 → 自绘光标立即更新到 312px（无需点击单元格）
    mockCaretLeft = 312
    table.dispatchEvent(new CustomEvent('velo:table-layout-change', { bubbles: true }))
    expect(fakeCaret.style.left).toBe('312px')
  })
})
