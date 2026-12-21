// 表格列宽自适应纯函数单元测试。
//
// 覆盖:
//   - computeColumnWidths:
//     * 一律输出 px(拖拽跟手的前提)
//     * 常规表(保护底宽之和 < 容器预算):铺满容器、短列不均分、长文列吸收余量
//     * 宽表(保护底宽之和 >= 容器预算,如 15 列员工表):短/中列完整保持单行宽度、
//       不再被压成单字竖排,长文列封顶于 MAX_AUTO_COL_PX 后自然折行,总宽超出容器交由
//       .tableWrapper 横向滚动
//     * 零跳变性质:当固有宽度之和恰等于容器预算时,锁定写回的 px 与实测偏差 <= 1px
//     * px 手动优先、有手动列时自动列保持基准宽度(mouseup 不压扁其它列)
//     * 极端宽度 / 非法值不塌列、不可见容器返回 null
//   - columnWidthBudget:扣掉折叠边框 1px,避免常规表格常驻横向滚动条
//   - readManualWidths:0 / null 视为未设置、colspan 展开
//
// DOM 测量、rAF 锁定与拖拽预览属于 AutoWidthTableView / CSS,jsdom 无真实布局,
// 不在这里测。

import { describe, expect, it } from 'vitest'
import { schema } from '../editor/schema'
import {
  MAX_AUTO_COL_PX,
  columnWidthBudget,
  computeColumnWidths,
  readManualWidths,
} from '../editor/tableAutoWidth'

const mkCell = (text: string, attrs: Record<string, unknown> = {}) =>
  schema.nodes.table_header.create(attrs, schema.nodes.paragraph.create(null, schema.text(text)))

const mkTable = (cells: ReturnType<typeof mkCell>[]) =>
  schema.nodes.table.create(null, [schema.nodes.table_header_row.create(null, cells)])

// 截图样例1:三列常规表(# / crate / 改动),总宽 888。
const NATURAL = [100, 210, 578]
// 截图样例2:四列常规表(# / 坎 / 事实 / 现有产物是否踩中),总宽 930。
const NATURAL4 = [55, 105, 590, 180]
// 15 列宽表样例(ID / 姓名 / 部门 / 职位 / 邮箱 / 电话 / 入职日期 / 薪资 / ...),单行固有总宽 1286。
const WIDE_15_COLS = [52, 56, 70, 100, 195, 120, 110, 60, 56, 56, 56, 115, 70, 85, 85]

const planOf = (manual: (number | null)[], available = 888, natural = NATURAL) => {
  const plan = computeColumnWidths({ natural, manual, available })
  expect(plan).not.toBeNull()
  if (!plan) throw new Error('computeColumnWidths returned null')
  return plan
}

describe('computeColumnWidths', () => {
  it('常规表无手动列 → 全部 px 且总和精确等于可用宽度,短列不再均分', () => {
    const plan = planOf([null, null, null], 888)
    expect(plan.widths.every((w) => w.endsWith('px'))).toBe(true)
    const px = plan.widths.map((w) => Number.parseFloat(w))
    expect(px.reduce((a, b) => a + b, 0)).toBe(888)
    expect(plan.totalPx).toBe(888)
    expect(px[0]).toBeLessThan(888 * 0.15)
    expect(px[2]).toBeGreaterThan(888 * 0.55)
  })

  it('绝不与拖拽预览的 px 混用百分比(否则第一次拖拽不跟手)', () => {
    for (const manual of [
      [null, null, null],
      [null, 200, null],
      [200, 300, 300],
    ] as (number | null)[][]) {
      const plan = planOf(manual, 888)
      expect(plan.widths.some((w) => w.includes('%'))).toBe(false)
      expect(plan.widths.every((w) => w.endsWith('px'))).toBe(true)
    }
  })

  it('拿不到容器宽度 / 空表格时返回 null,调用方保持 auto 态', () => {
    expect(computeColumnWidths({ natural: NATURAL, manual: [], available: 0 })).toBeNull()
    expect(computeColumnWidths({ natural: [], manual: [], available: 800 })).toBeNull()
  })

  it('非法 / 0 / 负实测值自动兜底到最小列宽,退回均分铺满容器', () => {
    const plan = computeColumnWidths({ natural: [0, -1, Number.NaN], manual: [], available: 900 })
    expect(plan).not.toBeNull()
    expect(plan!.widths).toEqual(['300px', '300px', '300px'])
    expect(plan!.totalPx).toBe(900)
  })

  it('锁定写回的 px 与固有宽度总和匹配时偏差不超过 1px(零跳变)', () => {
    const available = NATURAL.reduce((a, b) => a + b, 0)
    const plan = planOf([null, null, null], available)
    const lockedPx = plan.widths.map((w) => Number.parseFloat(w))
    NATURAL.forEach((w, i) => {
      expect(Math.abs(lockedPx[i] - w)).toBeLessThanOrEqual(1)
    })
    expect(plan.totalPx).toBe(available)
  })

  it('15 列宽表 → 各列保留单行固有宽度不被挤成竖排,总宽超出容器交由横向滚动', () => {
    const available = 880
    const plan = planOf([], available, WIDE_15_COLS)
    const px = plan.widths.map((w) => Number.parseFloat(w))
    expect(px).toEqual(WIDE_15_COLS)
    expect(plan.totalPx).toBe(WIDE_15_COLS.reduce((a, b) => a + b, 0))
    expect(plan.totalPx).toBeGreaterThan(available)
  })

  it('宽表含超长备注列 → 短列保持单行宽,超长列封顶于 MAX_AUTO_COL_PX 避免撑出数千像素', () => {
    const natural = [...WIDE_15_COLS.slice(0, 14), 1600]
    const plan = planOf([], 880, natural)
    const px = plan.widths.map((w) => Number.parseFloat(w))
    expect(px.slice(0, 14)).toEqual(WIDE_15_COLS.slice(0, 14))
    expect(px[14]).toBe(MAX_AUTO_COL_PX)
    expect(plan.totalPx).toBe(WIDE_15_COLS.slice(0, 14).reduce((a, b) => a + b, 0) + MAX_AUTO_COL_PX)
  })

  it('少列表格含长段落 → 短列单行不折行,长段落列吸收全部容器余量且不出横向滚动条', () => {
    const plan = planOf([], 880, [42, 170, 1200])
    const px = plan.widths.map((w) => Number.parseFloat(w))
    expect(px).toEqual([48, 170, 662])
    expect(plan.totalPx).toBe(880)
  })

  it('4 列全长文表在 880px 容器内 → 均等折行铺满容器,不出无意义的微溢出滚动条', () => {
    const plan = planOf([], 880, [400, 400, 400, 400])
    const px = plan.widths.map((w) => Number.parseFloat(w))
    expect(px).toEqual([220, 220, 220, 220])
    expect(plan.totalPx).toBe(880)
  })

  it('窄表内容总宽小于容器 → 按固有宽度比例铺满容器且无滚动条', () => {
    const plan = planOf([], 880, [40, 60, 100])
    const px = plan.widths.map((w) => Number.parseFloat(w))
    expect(plan.totalPx).toBe(880)
    expect(px[0]).toBeLessThan(px[1])
    expect(px[1]).toBeLessThan(px[2])
  })

  it('极窄容器下的单列表不无故溢出容器', () => {
    const plan = planOf([], 180, [400])
    expect(plan.widths).toEqual(['180px'])
    expect(plan.totalPx).toBe(180)
  })

  it('小数宽度向上取整,避免锁定态差半像素导致短文本折行', () => {
    const wide = [55.2, 56.4, 70.1, 100.3, 195.6, 120.2, 110.4, 60.5, 56.1, 56.2, 56.3, 115.4]
    const plan = planOf([], 700, wide)
    const px = plan.widths.map((w) => Number.parseFloat(w))
    wide.forEach((w, i) => {
      expect(px[i]).toBeGreaterThanOrEqual(w)
    })
  })

  it('多列微余量分配走最大余数法,总和精确等于容器预算(不会因批量舍入多出几像素)', () => {
    const natural = Array.from({ length: 10 }, () => 200)
    // 10 * 48 = 480 < 486, comfortCap = 486? no, comfortCap = 220, floors = [200*10]=2000 >= 486.
    // 用 10 列、available = 520、maxAutoColPx = 48 构造总需求 > extra 的舍入边界。
    const plan = computeColumnWidths({
      natural,
      manual: [],
      available: 486,
      maxAutoColPx: 48,
    })
    expect(plan).not.toBeNull()
    expect(plan!.totalPx).toBe(486)
    expect(plan!.widths.every((w) => Number.parseFloat(w) >= 48)).toBe(true)
  })

  it('有手动列 → 手动值原样保留,自动列保持基准宽度(不按剩余空间重分配)', () => {
    const plan = planOf([null, 200, null], 800)
    expect(plan.widths[1]).toBe('200px')
    // 基准 = 无手动列时对同一 available 的锁定宽度,不能因为手动列出现就被挤压。
    const baseline = planOf([null, null, null], 800)
    expect(plan.widths[0]).toBe(baseline.widths[0])
    expect(plan.widths[2]).toBe(baseline.widths[2])
    expect(plan.totalPx).toBe(plan.widths.reduce((s, w) => s + Number.parseFloat(w), 0))
  })

  it('mouseup 回归:只写被拖列的 colwidth 时,其它列不被压成 48px 竖排', () => {
    const available = NATURAL4.reduce((a, b) => a + b, 0)
    // updateColumnWidth 只给被拖列写 colwidth,其余列是 0 → readManualWidths 得 null
    const manual: (number | null)[] = [null, 730, null, null]
    const before = computeColumnWidths({ natural: NATURAL4, manual: [], available })
    const after = computeColumnWidths({ natural: NATURAL4, manual, available })
    expect(before).not.toBeNull()
    expect(after).not.toBeNull()
    if (!before || !after) throw new Error('computeColumnWidths returned null')
    expect(after.widths[1]).toBe('730px')
    // 自动列仍是拖拽前的宽度,预览 → mouseup 零跳变。
    for (const i of [0, 2, 3]) {
      expect(after.widths[i]).toBe(before.widths[i])
      expect(Number.parseFloat(after.widths[i])).toBeGreaterThan(48)
    }
    // 总宽超出容器,交给 .tableWrapper 横向滚动,而不是压缩其它列。
    expect(after.totalPx).toBeGreaterThan(available)
    expect(after.totalPx).toBe(after.widths.reduce((s, w) => s + Number.parseFloat(w), 0))
  })

  it('宽表拖拽单列后,其余列保持各自固有宽不变', () => {
    const manual: (number | null)[] = Array(15).fill(null)
    manual[4] = 280
    const before = planOf([], 880, WIDE_15_COLS)
    const after = planOf(manual, 880, WIDE_15_COLS)
    expect(after.widths[4]).toBe('280px')
    for (let i = 0; i < 15; i++) {
      if (i !== 4) expect(after.widths[i]).toBe(before.widths[i])
    }
  })

  it('连续多次拖拽同一表不会累积缩放(自动列基准恒定)', () => {
    const available = 930
    const first = computeColumnWidths({ natural: NATURAL4, manual: [null, 730, null, null], available })
    const second = computeColumnWidths({ natural: NATURAL4, manual: [null, 730, 300, null], available })
    expect(first).not.toBeNull()
    expect(second).not.toBeNull()
    if (!first || !second) throw new Error('computeColumnWidths returned null')
    expect(second.widths[0]).toBe(first.widths[0])
    expect(second.widths[3]).toBe(first.widths[3])
    expect(second.widths[1]).toBe('730px')
    expect(second.widths[2]).toBe('300px')
  })

  it('手动宽度总和超过可用宽度时,自动列不塌成 0 且总宽可横向滚动', () => {
    const plan = planOf([null, 900, null], 800)
    const px = plan.widths.map((w) => Number.parseFloat(w))
    expect(px[0]).toBeGreaterThanOrEqual(48)
    expect(px[2]).toBeGreaterThanOrEqual(48)
    // 自动列仍保持基准宽度,不是被压到 MIN_COL_PX。
    expect(px[2]).toBeGreaterThan(48)
    expect(plan.totalPx).toBe(px.reduce((a, b) => a + b, 0))
    expect(plan.totalPx).toBeGreaterThan(800)
  })

  it('所有列都被手动设置时不产生 NaN,也不篡改用户设定', () => {
    const plan = planOf([200, 300, 300], 800)
    expect(plan.widths).toEqual(['200px', '300px', '300px'])
    expect(plan.totalPx).toBe(800)
  })

  it('manual 数组比列数短时缺失列按未设置处理', () => {
    const plan = planOf([120], 888)
    expect(plan.widths).toHaveLength(3)
    expect(plan.widths[0]).toBe('120px')
    expect(plan.widths.every((w) => Number.isFinite(Number.parseFloat(w)))).toBe(true)
  })
})

describe('columnWidthBudget', () => {
  it('容器 930 → 列宽之和 929:折叠边框占 1px,表格正好铺满不留滚动条', () => {
    const containerWidth = 930
    const budget = columnWidthBudget(containerWidth)
    expect(budget).toBe(929)
    const plan = computeColumnWidths({
      natural: NATURAL4,
      manual: [],
      available: budget,
    })
    expect(plan?.totalPx).toBe(budget)
    // 表格边框盒 = 列宽之和 + 1px 外框 = 容器宽度。
    expect(plan!.totalPx + 1).toBe(containerWidth)
  })

  it('容器宽度 <= 边框宽度时预算非正,调用方保持 auto 态', () => {
    expect(
      computeColumnWidths({
        natural: NATURAL4,
        manual: [],
        available: columnWidthBudget(1),
      }),
    ).toBeNull()
  })
})

describe('readManualWidths', () => {
  it('0 / null 视为未设置', () => {
    const t = mkTable([
      mkCell('a', { colwidth: [120, 0] }),
      mkCell('b'),
      mkCell('c', { colwidth: [0] }),
    ])
    expect(readManualWidths(t)).toEqual([120, null, null])
  })

  it('按 colspan 展开成多列', () => {
    const t = mkTable([mkCell('a', { colspan: 2, colwidth: [100, 80] }), mkCell('b')])
    expect(readManualWidths(t)).toEqual([100, 80, null])
  })
})
