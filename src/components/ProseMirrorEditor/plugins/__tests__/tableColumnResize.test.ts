// 表格列宽拖拽与重置插件单元测试。
// 覆盖:
//   - hover 右边框(含最后一列)显示列宽手柄与 resize-cursor,第 0 列左外框不触发
//   - 方案 A 独立列宽拖拽:往宽拖与往窄拖(含最后一列)实时更新 <col> 与显式 table.style.width
//   - 不拆词保护:缩窄时钳在实测 min-content 下限,不在无空格英文/代码胶囊字符间断行
//   - 按 Escape 取消拖拽恢复原宽度,不改动文档
//   - 双击列边框重置单列 colwidth;cmdResetTableColumnWidths 重置整表 colwidth

import { afterEach, describe, expect, it, vi } from 'vitest'
import { EditorState } from 'prosemirror-state'
import { EditorView } from 'prosemirror-view'
import { tableEditing } from 'prosemirror-tables'
import { schema } from '../../editor/schema'
import { fromMarkdown } from '../../editor/markdownIO'
import {
  COLLAPSED_BORDER_PX,
  getTableViewForDom,
  readManualWidths,
} from '../../editor/tableAutoWidth'
import {
  cmdResetTableColumnWidths,
  createTableColumnResizePlugin,
  tableColumnResizePluginKey,
} from '../tableColumnResize'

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

const cleanups: Array<() => void> = []

function mountTable(
  md: string,
  opts: {
    containerWidth?: number
    naturalWidths?: number[]
    minContentWidths?: number[]
  } = {},
) {
  const containerWidth = opts.containerWidth ?? 760
  const naturalWidths = opts.naturalWidths ?? [215, 1200]
  const minContentWidths = opts.minContentWidths ?? [215, 160]

  const host = document.createElement('div')
  document.body.appendChild(host)

  const state = EditorState.create({
    doc: fromMarkdown(md, schema),
    plugins: [createTableColumnResizePlugin(), tableEditing()],
  })
  const view = new EditorView(host, { state })
  const table = view.dom.querySelector('table') as HTMLTableElement
  const wrapper = table.parentElement as HTMLDivElement
  const tableView = getTableViewForDom(table)!

  Object.defineProperty(wrapper, 'clientWidth', {
    configurable: true,
    value: containerWidth,
  })

  // 按 table.dataset.veloWidths 动态返回单行宽 / 不拆词最小宽 / 当前锁定宽
  const rows = Array.from(table.querySelectorAll('tr'))
  const colgroup = table.querySelector('colgroup')!
  const mockCellRects = () => {
    for (const tr of rows) {
      let x = 100
      Array.from(tr.cells).forEach((cell, cIdx) => {
        vi.spyOn(cell, 'getBoundingClientRect').mockImplementation(() => {
          const mode = table.dataset.veloWidths
          if (mode === 'measuring') {
            return makeRect(x, 80, naturalWidths[cIdx] ?? 100, 32)
          }
          if (mode === 'measuring-min') {
            return makeRect(x, 80, minContentWidths[cIdx] ?? 48, 32)
          }
          const colEl = colgroup.children[cIdx] as HTMLTableColElement | undefined
          const curW = Number.parseFloat(colEl?.style.width || '') || tableView.getColumnWidth(cIdx)
          // 动态累计前序单元格宽度,保证 left/right 命中坐标随拖拽实时更新
          let left = 100
          for (let k = 0; k < cIdx; k++) {
            const prevCol = colgroup.children[k] as HTMLTableColElement | undefined
            left += Number.parseFloat(prevCol?.style.width || '') || tableView.getColumnWidth(k)
          }
          return makeRect(left, 80, curW, 32)
        })
        x += naturalWidths[cIdx] ?? 100
      })
    }
  }
  mockCellRects()

  // 同步执行首测与锁定
  tableView.enterMeasuring()
  const nat = tableView.readColumnWidths(true)
  tableView.enterMeasuringMin()
  const minW = tableView.readColumnWidths(false)
  tableView.applyWidths(nat, minW)

  cleanups.push(() => {
    view.destroy()
    host.remove()
  })

  return { view, table, wrapper, tableView }
}

function getTableNode(view: EditorView) {
  let found: ReturnType<typeof fromMarkdown>['firstChild'] = null
  view.state.doc.descendants((node) => {
    if (node.type.name === 'table') {
      found = node
      return false
    }
    return true
  })
  return found!
}

afterEach(() => {
  while (cleanups.length) cleanups.pop()?.()
  vi.restoreAllMocks()
})

describe('tableColumnResize plugin', () => {
  it('锁定态写入显式 table.style.width(总宽 + 1px)激活真 fixed 布局', () => {
    const { table } = mountTable('| 入参 | 后端处理逻辑 |\n| --- | --- |\n| undergroundCableLen | 长段中文说明 |')
    const cols = Array.from(table.querySelectorAll('colgroup > col')) as HTMLTableColElement[]
    const sum = cols.reduce((acc, c) => acc + Number.parseFloat(c.style.width), 0)
    expect(table.dataset.veloWidths).toBe('locked')
    expect(sum).toBe(759) // 760 - 1px 折叠边框
    expect(table.style.width).toBe(`${sum + COLLAPSED_BORDER_PX}px`)
  })

  it('hover 最后一列右边缘触发手柄与光标,hover 第 0 列左外框不触发', () => {
    const { view, table } = mountTable('| A | B |\n| --- | --- |\n| 1 | 2 |')
    const cells = Array.from(table.querySelector('tr')!.cells)
    const firstRect = cells[0].getBoundingClientRect()
    const lastRect = cells[1].getBoundingClientRect()

    // 第 0 列最左外框不命中
    cells[0].dispatchEvent(new MouseEvent('mousemove', { clientX: firstRect.left + 2, clientY: 90, bubbles: true }))
    expect(tableColumnResizePluginKey.getState(view.state)?.activeHandle).toBe(-1)
    expect(view.dom.classList.contains('resize-cursor')).toBe(false)

    // 最后一列右边缘命中
    cells[1].dispatchEvent(new MouseEvent('mousemove', { clientX: lastRect.right - 2, clientY: 90, bubbles: true }))
    expect(tableColumnResizePluginKey.getState(view.state)?.activeHandle).toBeGreaterThan(-1)
    expect(view.dom.classList.contains('resize-cursor')).toBe(true)
    expect(table.querySelector('.column-resize-handle')).not.toBeNull()
  })

  it('方案 A 独立列宽:可拖窄最后一列,仅目标列与表总宽同步缩小,左列纹丝不动', () => {
    const { view, table, tableView } = mountTable(
      '| 入参 | 后端处理逻辑 |\n| --- | --- |\n| undergroundCableLen | 长段中文处理逻辑 |',
      { containerWidth: 760, naturalWidths: [215, 1200], minContentWidths: [215, 160] },
    )
    const cells = Array.from(table.querySelector('tr')!.cells)
    const col0Before = tableView.getColumnWidth(0)
    const col1Before = tableView.getColumnWidth(1)
    const lastRect = cells[1].getBoundingClientRect()

    // 拖最后一列右边框向左缩 200px
    cells[1].dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: lastRect.right - 2, clientY: 90, bubbles: true }))
    window.dispatchEvent(new MouseEvent('mousemove', { buttons: 1, clientX: lastRect.right - 202, clientY: 90 }))

    const cols = Array.from(table.querySelectorAll('colgroup > col')) as HTMLTableColElement[]
    expect(Number.parseFloat(cols[0].style.width)).toBe(col0Before)
    expect(Number.parseFloat(cols[1].style.width)).toBe(col1Before - 200)
    expect(table.style.width).toBe(`${col0Before + (col1Before - 200) + COLLAPSED_BORDER_PX}px`)

    window.dispatchEvent(new MouseEvent('mouseup', { clientX: lastRect.right - 202, clientY: 90 }))
    expect(readManualWidths(getTableNode(view))).toEqual([null, col1Before - 200])
  })

  it('不拆词保护:往窄拖目标列时停在该列 min-content 下限,不强行拆断长单词', () => {
    const { view, table } = mountTable(
      '| 入参 | 说明 |\n| --- | --- |\n| undergroundCableLen | 普通说明 |',
      { containerWidth: 760, naturalWidths: [280, 300], minContentWidths: [215, 64] },
    )
    const cells = Array.from(table.querySelector('tr')!.cells)
    const rect0 = cells[0].getBoundingClientRect()

    // 尝试将第 0 列大幅向左拖 300px(远小于 min-content 215px,实测含 +1px 缓冲为 216px)
    cells[0].dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: rect0.right - 2, clientY: 90, bubbles: true }))
    window.dispatchEvent(new MouseEvent('mousemove', { buttons: 1, clientX: rect0.right - 302, clientY: 90 }))
    window.dispatchEvent(new MouseEvent('mouseup', { clientX: rect0.right - 302, clientY: 90 }))

    const manual = readManualWidths(getTableNode(view))
    expect(manual[0]).toBeGreaterThanOrEqual(215)
    expect(manual[0]).toBeLessThanOrEqual(216)
  })

  it('拖拽中按 Escape 取消本次拖拽,恢复原列宽且不写入 colwidth', () => {
    const { view, table, tableView } = mountTable(
      '| A | B |\n| --- | --- |\n| 1 | 2 |',
      { containerWidth: 760, naturalWidths: [200, 400], minContentWidths: [60, 60] },
    )
    const cells = Array.from(table.querySelector('tr')!.cells)
    const col0Before = tableView.getColumnWidth(0)
    const rect0 = cells[0].getBoundingClientRect()

    cells[0].dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: rect0.right - 2, clientY: 90, bubbles: true }))
    window.dispatchEvent(new MouseEvent('mousemove', { buttons: 1, clientX: rect0.right + 120, clientY: 90 }))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))

    const cols = Array.from(table.querySelectorAll('colgroup > col')) as HTMLTableColElement[]
    expect(Number.parseFloat(cols[0].style.width)).toBe(col0Before)
    expect(readManualWidths(getTableNode(view))).toEqual([null, null])
  })

  it('双击列边框清除该列手动宽度;cmdResetTableColumnWidths 清除整表手动宽度', () => {
    const { view, table } = mountTable(
      '| A | B |\n| --- | --- |\n| 1 | 2 |',
      { containerWidth: 760, naturalWidths: [200, 400], minContentWidths: [60, 60] },
    )
    const cells = Array.from(table.querySelector('tr')!.cells)
    const rect0 = cells[0].getBoundingClientRect()
    const rect1 = cells[1].getBoundingClientRect()

    // 先手动拖两列
    cells[0].dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: rect0.right - 2, clientY: 90, bubbles: true }))
    window.dispatchEvent(new MouseEvent('mousemove', { buttons: 1, clientX: rect0.right + 50, clientY: 90 }))
    window.dispatchEvent(new MouseEvent('mouseup', { clientX: rect0.right + 50, clientY: 90 }))

    const rect1After = table.querySelector('tr')!.cells[1].getBoundingClientRect()
    table.querySelector('tr')!.cells[1].dispatchEvent(
      new MouseEvent('mousedown', { button: 0, clientX: rect1After.right - 2, clientY: 90, bubbles: true }),
    )
    window.dispatchEvent(new MouseEvent('mousemove', { buttons: 1, clientX: rect1After.right - 60, clientY: 90 }))
    window.dispatchEvent(new MouseEvent('mouseup', { clientX: rect1After.right - 60, clientY: 90 }))
    expect(readManualWidths(getTableNode(view)).every((w) => w != null)).toBe(true)

    // 双击第 0 列边框 → 仅重置第 0 列
    const rect0Now = table.querySelector('tr')!.cells[0].getBoundingClientRect()
    table.querySelector('tr')!.cells[0].dispatchEvent(
      new MouseEvent('dblclick', { clientX: rect0Now.right - 2, clientY: 90, bubbles: true }),
    )
    const afterDbl = readManualWidths(getTableNode(view))
    expect(afterDbl[0]).toBeNull()
    expect(afterDbl[1]).not.toBeNull()

    // 右键重置整表列宽 → 清除全部手动列宽
    const firstCellPos = view.posAtDOM(table.querySelector('tr')!.cells[0], 0)
    expect(cmdResetTableColumnWidths(firstCellPos)(view.state, view.dispatch)).toBe(true)
    expect(readManualWidths(getTableNode(view))).toEqual([null, null])
    // 再次调用无变更 → 返回 false
    expect(cmdResetTableColumnWidths(firstCellPos)(view.state, view.dispatch)).toBe(false)
    void rect1
  })

  it('超宽表横向滚动后向左拖窄最后一列:实测不重置 scrollLeft,拖拽期挂载宽度哨兵防回钳,松手后移除', () => {
    // 8 列宽表,单行总宽 > 760 容器,初始自然溢出需要横向滚动
    const { view, table, wrapper, tableView } = mountTable(
      '| C1 | C2 | C3 | C4 | C5 | C6 | C7 | C8 |\n| --- | --- | --- | --- | --- | --- | --- | --- |\n| 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 |',
      {
        containerWidth: 760,
        naturalWidths: [200, 200, 200, 200, 200, 200, 200, 300],
        minContentWidths: [80, 80, 80, 80, 80, 80, 80, 100],
      },
    )
    const totalBefore = Number.parseFloat(table.style.width)
    expect(totalBefore).toBeGreaterThan(760)

    // 模拟已横向滚到最右侧:scrollLeft = totalBefore - 760
    const initialScrollLeft = totalBefore - 760
    wrapper.scrollLeft = initialScrollLeft

    // 模拟真实 Chromium 行为:measuring-min 触发布局时表格宽度瞬时塌缩,浏览器把 scrollLeft 钳回 0
    const origRead = tableView.readColumnWidths.bind(tableView)
    vi.spyOn(tableView, 'readColumnWidths').mockImplementation((updateFontScale) => {
      if (table.dataset.veloWidths === 'measuring-min') {
        wrapper.scrollLeft = 0
      }
      return origRead(updateFontScale)
    })

    const lastCell = table.querySelector('tr')!.cells[7]
    const lastWidthBefore = tableView.getColumnWidth(7)
    const lastRect = lastCell.getBoundingClientRect()

    // mousedown 触发实测后必须同步还原 scrollLeft,并挂载托底宽度哨兵
    lastCell.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: lastRect.right - 2, clientY: 90, bubbles: true }))
    expect(wrapper.scrollLeft).toBe(initialScrollLeft)
    const spacer = wrapper.querySelector('[data-velo-resize-spacer="true"]') as HTMLDivElement | null
    expect(spacer).not.toBeNull()
    expect(Number.parseFloat(spacer!.style.width)).toBe(Math.ceil(initialScrollLeft + 760))

    // 向左拖窄 100px:表格变窄,但哨兵托住 scrollWidth 使 scrollLeft 保持不变、框线紧贴鼠标
    window.dispatchEvent(new MouseEvent('mousemove', { buttons: 1, clientX: lastRect.right - 102, clientY: 90 }))
    expect(Number.parseFloat(table.style.width)).toBe(totalBefore - 100)
    expect(wrapper.scrollLeft).toBe(initialScrollLeft)

    // 再调整到左移 80px 并松手提交:哨兵立即卸载,目标列落盘为新宽度
    window.dispatchEvent(new MouseEvent('mousemove', { buttons: 1, clientX: lastRect.right - 82, clientY: 90 }))
    window.dispatchEvent(new MouseEvent('mouseup', { clientX: lastRect.right - 82, clientY: 90 }))

    expect(wrapper.querySelector('[data-velo-resize-spacer="true"]')).toBeNull()
    expect(readManualWidths(getTableNode(view))[7]).toBe(lastWidthBefore - 80)
  })
})
