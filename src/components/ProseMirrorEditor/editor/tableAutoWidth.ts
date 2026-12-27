// 表格列宽自适应与单一视图控制 —— view-only 的「双态实测 → 同帧锁定」。
//
// 背景:GFM 没有列宽语义,markdownIO 建表时 cell 的 colwidth 全为 null。
// 本模块不碰 doc 的文本内容,负责两件事:
//   1) 未锁定态保持 table-layout: auto(首个可见态即内容自适应,无均分闪跳);
//   2) 在 rAF(paint 之前)里同步完成「单行固有宽(measuring) + 不拆词最小宽
//      (measuring-min)」两步实测,按三段式弹性模型算出 px 列宽并显式写入
//      <colgroup> 与 table.style.width(总宽 + 1px 折叠边框),同一回调内切到
//      locked(真正的 definite-width table-layout: fixed)。
//
// 三段式弹性算法(区分「可读底线」与「舒适宽」):
//   - 真·宽表(可读底线之和 > 容器预算,如 10~15 列数据表):各列取舒适宽(短列
//     单行完整保护、长文列封顶于 comfortCap 折行),总宽超出容器走 .tableWrapper
//     横向滚动,不挤成单字竖排;
//   - 可挤压适配表(可读底线之和 <= 预算 < 舒适宽之和,如 4 列对比表):保底每列
//     可读底线与合理长度的不可断词宽度,余量按次线性权重(sqrt)精确铺满容器,
//     消除「差几十像素就出横向滚动条」的悬崖溢出;
//   - 宽松表(舒适宽之和 <= 预算,含极窄短表):先让长文列按次线性权重展开,
//     全表展开后仍有余量再按固有宽度比例铺满容器(不留横向滚动条)。
//
// 拖拽与渲染单一控制权:
//   - 不继承 prosemirror-tables 的 TableView,彻底切断其 updateColumnsOnResize
//     覆写 inline width / table.style.minWidth 引发的 DOM 竞态;
//   - 锁定态由本类显式维护 table.style.width = totalPx + 1px,激活浏览器真正的
//     fixed 表格布局(不再依赖 width: max-content 的伪 fixed 布局);
//   - 有手动 colwidth 时遵循独立列宽(Notion 风格):只改变手动列宽度,自动列保持
//     无手动列时的基准宽,整表总宽随手动列同步增减。

import type { Node as PMNode } from 'prosemirror-model'
import type { EditorView, NodeView, ViewMutationRecord } from 'prosemirror-view'

/** <table> 上的布局态标记。 */
const LAYOUT_AUTO = 'auto'
const LAYOUT_MEASURING = 'measuring'
const LAYOUT_MEASURING_MIN = 'measuring-min'
const LAYOUT_LOCKED = 'locked'

/** 绝对最小列宽(px),用于空列兜底与拖拽最小保护下限。 */
export const MIN_COL_PX = 48

/**
 * 16px 默认字号下的单列可读底线(px):
 * - 约 6 个汉字宽,避免多列表格被挤成单字竖排;
 * - 固有宽度 <= 本底线的短列天然 100% 完整单行保护;
 * - 长文列在「挤一挤放得下」的场景下允许向本底线弹性收缩,不再死守 comfortCap。
 */
export const MIN_READABLE_COL_PX = 120

/**
 * 16px 默认字号下的单列舒适保护上限(px):
 * - 宽表溢出时,短/中列(<= 220px)完整单行展示,长文列在此封顶折行;
 * - 宽松表下作为长文列吸收余量的起点。
 */
export const MAX_AUTO_COL_PX = 220

/** 自动布局阶段对不可断词(如驼峰标识符)的保护上限倍率(相对 maxAutoColPx)。 */
const WORD_PROTECT_RATIO = 1.25

/** 基准字号(px):字号调大时按比例放宽可读底线与舒适上限。 */
const BASE_FONT_SIZE_PX = 16

/**
 * border-collapse: collapse 下 <table> 的边框盒总宽 = colgroup 列宽之和 + 1px 外框。
 * 把容器宽度折算成列宽预算时扣掉这 1px,写入 table.style.width 时再加回这 1px,
 * 使初始铺满容器的表格边框盒恰等于 .tableWrapper clientWidth,不出常驻横向滚动条。
 */
export const COLLAPSED_BORDER_PX = 1

/** .tableWrapper clientWidth → 可分配给 <colgroup> 的 px 预算。 */
export function columnWidthBudget(containerWidth: number): number {
  return containerWidth - COLLAPSED_BORDER_PX
}

export interface WidthPlan {
  /** 每列整数 px 数值。 */
  px: number[]
  /** 逐个写入 <col style="width"> 的 px 字符串。 */
  widths: string[]
  /** 所有列宽之和(不含外层 1px 折叠边框)。 */
  totalPx: number
}

/**
 * 读首行 cell 的 colwidth,按 colspan 展开。
 * colwidth 数组里的 0 是 prosemirror-tables 的「未设置」占位,与 null 同样处理。
 */
export function readManualWidths(node: PMNode): (number | null)[] {
  const first = node.firstChild
  if (!first) return []
  const out: (number | null)[] = []
  first.forEach((cell) => {
    const colspan = Math.max(1, Number(cell.attrs.colspan) || 1)
    const colwidth = cell.attrs.colwidth as number[] | null
    for (let j = 0; j < colspan; j++) {
      const w = colwidth?.[j]
      out.push(w != null && w > 0 ? w : null)
    }
  })
  return out
}

/** 判断表格是否存在任意手动设置的列宽。 */
export function hasManualColumnWidths(node: PMNode): boolean {
  return readManualWidths(node).some((w) => w != null)
}

/** 最大余数法取整:保证整数结果总和精确等于 targetSum。 */
function roundToExactSum(exact: number[], targetSum: number): number[] {
  const px = exact.map((v) => Math.floor(v))
  const rem = targetSum - px.reduce((a, b) => a + b, 0)
  if (rem <= 0) return px
  const order = exact
    .map((v, i) => ({ i, frac: v - px[i], val: v }))
    .sort((a, b) => b.frac - a.frac || b.val - a.val)
  for (let k = 0; k < rem && k < order.length; k++) {
    px[order[k].i] += 1
  }
  return px
}

/**
 * 带上限的次线性(sqrt)加权水填充分配:
 * 将 extra 分给 demands[i] > 0 的列,单列增量不超过 demands[i],避免超长段吞掉全部空间。
 * 调用方保证 sum(demands) >= extra。
 */
function distributeSublinearWithCap(demands: number[], extra: number): number[] {
  const n = demands.length
  const alloc = new Array<number>(n).fill(0)
  if (extra <= 0) return alloc

  const active = new Set<number>()
  for (let i = 0; i < n; i++) {
    if (demands[i] > 0) active.add(i)
  }

  let remaining = extra
  while (remaining > 1e-6 && active.size > 0) {
    let weightSum = 0
    for (const i of active) {
      weightSum += Math.sqrt(demands[i] - alloc[i])
    }
    if (weightSum <= 0) break

    let cappedAny = false
    const pending: Array<{ i: number; share: number; cap: number }> = []
    for (const i of active) {
      const cap = demands[i] - alloc[i]
      const share = (remaining * Math.sqrt(cap)) / weightSum
      if (share >= cap - 1e-6) {
        alloc[i] = demands[i]
        remaining -= cap
        active.delete(i)
        cappedAny = true
      } else {
        pending.push({ i, share, cap })
      }
    }

    if (!cappedAny) {
      for (const { i, share } of pending) {
        alloc[i] += share
      }
      remaining = 0
    }
  }

  return alloc
}

/** 计算无手动列时的自动基准列宽(px)。 */
function computeAutoBaseline(
  natural: number[],
  minContent: number[] | undefined,
  budget: number,
  maxAutoColPx: number,
  minReadableColPx: number,
): number[] {
  const clean = natural.map((w) =>
    Number.isFinite(w) && w > 0 ? Math.max(MIN_COL_PX, Math.ceil(w)) : MIN_COL_PX,
  )
  const comfortCap = Math.max(MIN_COL_PX, Math.min(Math.round(maxAutoColPx), budget))
  const readableCap = Math.max(MIN_COL_PX, Math.min(Math.round(minReadableColPx), comfortCap))
  const wordProtectCap = Math.max(
    comfortCap,
    Math.min(budget, Math.round(maxAutoColPx * WORD_PROTECT_RATIO)),
  )

  const wordFloors = clean.map((w, i) => {
    const rawMin = minContent?.[i]
    if (rawMin == null || !Number.isFinite(rawMin) || rawMin <= 0) return MIN_COL_PX
    return Math.min(w, Math.max(MIN_COL_PX, Math.ceil(rawMin)), wordProtectCap)
  })

  const minReadable = clean.map((w, i) => Math.min(w, Math.max(readableCap, wordFloors[i])))
  const ideal = clean.map((w, i) => Math.min(w, Math.max(comfortCap, wordFloors[i])))

  const minReadableSum = minReadable.reduce((a, b) => a + b, 0)
  // 1) 真·宽表:压到可读底线仍超出容器,不强行压成单字竖排,改用舒适宽 + 横向滚动。
  if (minReadableSum > budget) {
    return ideal
  }

  const idealSum = ideal.reduce((a, b) => a + b, 0)
  // 2) 可挤压适配表:可读底线之和 <= 预算 < 舒适宽之和,按次线性权重贴合容器,零横向滚动条。
  if (idealSum > budget) {
    const extra = budget - minReadableSum
    const demands = clean.map((w, i) => Math.max(0, w - minReadable[i]))
    const totalDemand = demands.reduce((a, b) => a + b, 0)
    const exact =
      totalDemand >= extra && totalDemand > 0
        ? (() => {
            const alloc = distributeSublinearWithCap(demands, extra)
            return minReadable.map((base, i) => base + alloc[i])
          })()
        : minReadable.map((base) => base + (extra * base) / Math.max(1, minReadableSum))
    return roundToExactSum(exact, budget)
  }

  // 3) 宽松表:先让超限长文列吸收余量,若全表已展开仍有余量(含极窄短表)则按固有宽度比例铺满容器。
  const extra = budget - idealSum
  const demands = clean.map((w, i) => Math.max(0, w - ideal[i]))
  const totalDemand = demands.reduce((a, b) => a + b, 0)

  let exact: number[]
  if (totalDemand >= extra && totalDemand > 0) {
    const alloc = distributeSublinearWithCap(demands, extra)
    exact = ideal.map((base, i) => base + alloc[i])
  } else {
    const leftover = extra - totalDemand
    const cleanSum = clean.reduce((a, b) => a + b, 0)
    exact = clean.map((w) => w + (leftover * w) / Math.max(1, cleanSum))
  }

  return roundToExactSum(exact, budget)
}

/**
 * 生成列宽方案,一律输出 px。
 *
 * 有手动列时遵循独立列宽模型(方案 A):手动列取用户指定 px,自动列保持无手动列时的基准宽,
 * 总宽随手动列同步增减,避免拖拽一列时其它列连带跳动或被压扁。
 *
 * available <= 0(容器隐藏 / 未挂载)时返回 null,调用方保持 auto 态不锁定。
 */
export function computeColumnWidths(params: {
  natural: number[]
  minContent?: number[]
  manual: (number | null)[]
  available: number
  maxAutoColPx?: number
  minReadableColPx?: number
}): WidthPlan | null {
  const {
    natural,
    minContent,
    available,
    maxAutoColPx = MAX_AUTO_COL_PX,
    minReadableColPx = MIN_READABLE_COL_PX,
  } = params
  const n = natural.length
  const budget = Math.floor(available)
  if (n === 0 || budget <= 0) return null
  const manual = Array.from({ length: n }, (_, i) => params.manual[i] ?? null)
  const baseline = computeAutoBaseline(
    natural,
    minContent,
    budget,
    maxAutoColPx,
    minReadableColPx,
  )
  const px = baseline.map((base, i) => {
    const w = manual[i]
    return w != null ? Math.max(MIN_COL_PX, Math.round(w)) : base
  })
  const totalPx = px.reduce((a, b) => a + b, 0)
  return { px, widths: px.map((w) => `${w}px`), totalPx }
}

/** 结构签名:行数 + 列数(colspan 展开)。打字改文本不会变 → 不触发重测。 */
function tableShape(node: PMNode): string {
  return `${node.childCount}:${readManualWidths(node).length}`
}

// ============================================================
//  同帧批处理 + DOM ↔ View 弱映射
// ============================================================

const pending = new Map<AutoWidthTableView, boolean>()
const activeViews = new Set<AutoWidthTableView>()
const domToView = new WeakMap<HTMLTableElement, AutoWidthTableView>()
let rafHandle = 0
let envWatched = false

/** 通过 <table> DOM 反查对应的 AutoWidthTableView(供列宽拖拽插件单一数据源复用)。 */
export function getTableViewForDom(table: HTMLTableElement | null): AutoWidthTableView | null {
  return table ? (domToView.get(table) ?? null) : null
}

function scheduleMeasure(view: AutoWidthTableView, remeasure: boolean): void {
  pending.set(view, (pending.get(view) ?? false) || remeasure)
  if (rafHandle) return
  const win = view.ownerWindow
  rafHandle =
    typeof win.requestAnimationFrame === 'function'
      ? win.requestAnimationFrame(flush)
      : win.setTimeout(flush, 16)
}

function flush(): void {
  rafHandle = 0
  const batch = Array.from(pending.entries())
  pending.clear()
  const prevScrollLefts = new Map<AutoWidthTableView, number>()
  const measuredNatural = new Map<AutoWidthTableView, number[] | null>()
  const measuredMin = new Map<AutoWidthTableView, number[] | null>()

  // 测量态会瞬时改变 table 宽度并触发同步 layout,可能被浏览器钳回 scrollLeft;
  // 先记录并在锁定恢复宽度后还原,避免宽表在重测后跳回最左侧。
  for (const [view, remeasure] of batch) {
    if (remeasure) prevScrollLefts.set(view, view.dom.scrollLeft)
  }

  // 阶段 1:统一测单行固有宽度(max-content)
  for (const [view, remeasure] of batch) if (remeasure) view.enterMeasuring()
  for (const [view, remeasure] of batch) {
    if (remeasure) measuredNatural.set(view, view.readColumnWidths(true))
  }

  // 阶段 2:统一测不拆词最小宽度(min-content)
  for (const [view, remeasure] of batch) {
    if (remeasure && measuredNatural.get(view)) view.enterMeasuringMin()
  }
  for (const [view, remeasure] of batch) {
    if (remeasure && measuredNatural.get(view)) {
      measuredMin.set(view, view.readColumnWidths(false))
    }
  }

  // 阶段 3:统一写回 px 列宽与确定总宽并切 locked,随后还原横向滚动位置
  for (const [view, remeasure] of batch) {
    view.applyWidths(
      remeasure ? (measuredNatural.get(view) ?? null) : null,
      remeasure ? (measuredMin.get(view) ?? null) : null,
    )
    const savedScrollLeft = prevScrollLefts.get(view)
    if (savedScrollLeft && savedScrollLeft > 0 && view.dom.scrollLeft !== savedScrollLeft) {
      view.dom.scrollLeft = savedScrollLeft
    }
  }
}

/** Web 字体晚到或编辑器字号变化都会改变固有列宽,统一对存活表格重测一次。 */
function watchEnvironment(win: Window): void {
  if (envWatched) return
  envWatched = true
  const remeasureAll = () => {
    for (const view of activeViews) scheduleMeasure(view, true)
  }
  const fonts = win.document.fonts
  if (fonts?.ready) {
    void fonts.ready.then(remeasureAll)
  }
  win.addEventListener('velo:font-size-change', remeasureAll)
}

/**
 * 表格自定义 NodeView —— 独占管理 .tableWrapper / <table> / <colgroup> / <tbody>。
 * 不继承 prosemirror-tables 的 TableView,避免 updateColumnsOnResize 覆写 DOM。
 */
export class AutoWidthTableView implements NodeView {
  readonly dom: HTMLDivElement
  readonly table: HTMLTableElement
  readonly colgroup: HTMLTableColElement
  readonly contentDOM: HTMLTableSectionElement
  readonly ownerWindow: Window
  node: PMNode

  private natural: number[] | null = null
  private minContent: number[] | null = null
  private resolvedPx: number[] = []
  private maxAutoColPx = MAX_AUTO_COL_PX
  private minReadableColPx = MIN_READABLE_COL_PX
  private locked = false
  private lastShape: string
  private lastAvailable = 0
  private dragStartScrollLeft = 0
  private dragPreviewActive = false
  private scrollSpacer: HTMLDivElement | null = null
  private observer: ResizeObserver | null = null
  private disposed = false

  constructor(node: PMNode, view: EditorView) {
    this.node = node
    this.ownerWindow = view.dom.ownerDocument.defaultView ?? window
    const doc = view.dom.ownerDocument

    this.dom = doc.createElement('div')
    this.dom.className = 'tableWrapper'
    this.table = this.dom.appendChild(doc.createElement('table'))
    this.colgroup = this.table.appendChild(doc.createElement('colgroup')) as HTMLTableColElement
    this.contentDOM = this.table.appendChild(doc.createElement('tbody'))

    this.table.dataset.veloWidths = LAYOUT_AUTO
    this.syncColCount(readManualWidths(node).length)
    this.lastShape = tableShape(node)

    domToView.set(this.table, this)
    activeViews.add(this)
    watchEnvironment(this.ownerWindow)
    this.observeWrapper()
    // 构造时 tbody 还是空的;rAF 时 PM 已渲染完子节点,且赶在首次 paint 之前。
    scheduleMeasure(this, true)
  }

  update(node: PMNode): boolean {
    if (node.type !== this.node.type) return false
    this.node = node
    const shapeChanged = tableShape(node) !== this.lastShape
    this.lastShape = tableShape(node)
    this.syncColCount(readManualWidths(node).length)
    if (shapeChanged || !this.locked) {
      scheduleMeasure(this, true)
    } else {
      this.applyWidths(null, null)
    }
    return true
  }

  ignoreMutation(record: ViewMutationRecord): boolean {
    if (record.type === 'attributes') {
      return record.target === this.table || this.colgroup.contains(record.target)
    }
    if (record.type === 'childList') {
      return record.target === this.colgroup || record.target === this.dom
    }
    return false
  }

  /** 确保 <colgroup> 内的 <col> 数量与列数一致。 */
  private syncColCount(colCount: number): void {
    const doc = this.table.ownerDocument
    while (this.colgroup.children.length < colCount) {
      this.colgroup.appendChild(doc.createElement('col'))
    }
    while (this.colgroup.children.length > colCount) {
      this.colgroup.lastElementChild?.remove()
    }
  }

  /** 清空列宽与表宽并切到单行固有宽度测量态。 */
  enterMeasuring(): void {
    this.table.dataset.veloWidths = LAYOUT_MEASURING
    this.table.style.width = ''
    this.table.style.minWidth = ''
    for (const col of Array.from(this.colgroup.children)) {
      ;(col as HTMLTableColElement).style.width = ''
    }
  }

  /** 清空列宽与表宽并切到不拆词最小宽度测量态。 */
  enterMeasuringMin(): void {
    this.table.dataset.veloWidths = LAYOUT_MEASURING_MIN
    this.table.style.width = ''
    this.table.style.minWidth = ''
    for (const col of Array.from(this.colgroup.children)) {
      ;(col as HTMLTableColElement).style.width = ''
    }
  }

  /** 读首行各列实测宽度。视口外 / colspan 不规则时返回 null。 */
  readColumnWidths(updateFontScale: boolean): number[] | null {
    const colCount = this.colgroup.children.length
    const row = this.table.querySelector('tr')
    if (!row || colCount === 0 || row.cells.length !== colCount) return null
    // +1px 缓冲吸收 auto → fixed 与 Windows 125%/150% DPI 下的子像素舍入差异。
    const widths = Array.from(row.cells, (cell) => {
      const w = cell.getBoundingClientRect().width
      return w > 0 ? Math.ceil(w) + 1 : 0
    })
    if (!widths.some((w) => w > 0)) return null
    if (updateFontScale) {
      const fontSize = Number.parseFloat(this.ownerWindow.getComputedStyle(this.table).fontSize)
      if (Number.isFinite(fontSize) && fontSize > BASE_FONT_SIZE_PX) {
        const scale = fontSize / BASE_FONT_SIZE_PX
        this.maxAutoColPx = Math.round(MAX_AUTO_COL_PX * scale)
        this.minReadableColPx = Math.round(MIN_READABLE_COL_PX * scale)
      } else {
        this.maxAutoColPx = MAX_AUTO_COL_PX
        this.minReadableColPx = MIN_READABLE_COL_PX
      }
    }
    return widths
  }

  /** 将给定像素列宽一次性写入 <colgroup> 与 <table> 显式总宽,并通知浮层同步。 */
  private renderLockedWidths(px: number[]): void {
    this.syncColCount(px.length)
    const cols = Array.from(this.colgroup.children) as HTMLTableColElement[]
    let totalPx = 0
    for (let i = 0; i < px.length; i++) {
      const w = Math.max(MIN_COL_PX, Math.round(px[i]))
      totalPx += w
      const cssW = `${w}px`
      if (cols[i].style.width !== cssW) cols[i].style.width = cssW
    }
    // 显式写入 definite px 总宽(含 1px 折叠边框),激活 Chromium 真正的 fixed 表格布局。
    this.table.style.width = `${totalPx + COLLAPSED_BORDER_PX}px`
    this.table.style.minWidth = ''
    this.table.dataset.veloWidths = LAYOUT_LOCKED
    this.table.dispatchEvent(new CustomEvent('velo:table-layout-change', { bubbles: true }))
  }

  /** 写回 colgroup + 切 locked。首次必须与测量在同一个 rAF 回调里。 */
  applyWidths(natural: number[] | null, minContent: number[] | null): void {
    if (this.disposed) return
    if (natural) this.natural = natural
    if (minContent) this.minContent = minContent
    const colCount = readManualWidths(this.node).length
    this.syncColCount(colCount)
    if (!this.natural || colCount === 0 || colCount !== this.natural.length) {
      this.fallbackToAuto()
      return
    }
    const containerWidth = this.dom.clientWidth
    const plan = computeColumnWidths({
      natural: this.natural,
      minContent: this.minContent ?? undefined,
      manual: readManualWidths(this.node),
      available: columnWidthBudget(containerWidth),
      maxAutoColPx: this.maxAutoColPx,
      minReadableColPx: this.minReadableColPx,
    })
    if (!plan) {
      this.fallbackToAuto()
      return
    }
    this.resolvedPx = plan.px
    this.locked = true
    this.lastAvailable = containerWidth
    this.renderLockedWidths(plan.px)
  }

  /** 获取某列当前的生效像素宽度(供拖拽起始值使用)。 */
  getColumnWidth(colIndex: number): number {
    if (this.locked && colIndex >= 0 && colIndex < this.resolvedPx.length) {
      return this.resolvedPx[colIndex]
    }
    const row = this.table.querySelector('tr')
    const cell = row?.cells[colIndex]
    if (cell) {
      const w = cell.getBoundingClientRect().width || cell.offsetWidth
      if (w > 0) return Math.round(w)
    }
    return MIN_COL_PX
  }

  /**
   * 同步实测某列当前「不在单词/代码胶囊字符间断行」的最小自然宽度(min-content)。
   * 仅在拖拽 mousedown 时调用一次,同帧内测完立即恢复原宽度,零视觉闪烁。
   */
  measureColumnMinWidth(colIndex: number): number {
    const colCount = this.colgroup.children.length
    if (colIndex < 0 || colIndex >= colCount) return MIN_COL_PX

    // 切到 measuring-min 并读取 getBoundingClientRect 会触发同步 layout,
    // 浏览器可能将超宽表容器的 scrollLeft 钳回 0;恢复原宽后必须立即还原 scrollLeft。
    const prevScrollLeft = this.dom.scrollLeft
    const prevMode = this.table.dataset.veloWidths ?? LAYOUT_AUTO
    const prevTableWidth = this.table.style.width
    const prevTableMinWidth = this.table.style.minWidth
    const cols = Array.from(this.colgroup.children) as HTMLTableColElement[]
    const prevColWidths = cols.map((c) => c.style.width)

    this.enterMeasuringMin()
    const measured = this.readColumnWidths(false)

    // 同步恢复原布局态与横向滚动位置,避免触发额外绘制帧或回滚到最左端
    this.table.dataset.veloWidths = prevMode
    this.table.style.width = prevTableWidth
    this.table.style.minWidth = prevTableMinWidth
    cols.forEach((c, i) => {
      c.style.width = prevColWidths[i]
    })
    if (prevScrollLeft > 0 && this.dom.scrollLeft !== prevScrollLeft) {
      this.dom.scrollLeft = prevScrollLeft
    }

    const w = measured?.[colIndex] ?? this.minContent?.[colIndex] ?? MIN_COL_PX
    return Math.max(MIN_COL_PX, Math.ceil(w))
  }

  /**
   * 进入列宽拖拽预览:当宽表容器处于横向滚动状态(scrollLeft > 0)时,挂载一个零占位
   * 绝对定位宽度哨兵托住 scrollWidth >= startScrollLeft + clientWidth,防止向左拖窄
   * 表格时浏览器回钳 scrollLeft 导致框线相对视口静止、与鼠标错位。
   */
  beginResizePreview(): void {
    if (this.disposed) return
    this.endResizePreview()
    this.dragPreviewActive = true
    this.dragStartScrollLeft = this.dom.scrollLeft
    if (this.dragStartScrollLeft > 0) {
      const neededWidth = Math.ceil(this.dragStartScrollLeft + this.dom.clientWidth)
      const spacer = this.dom.ownerDocument.createElement('div')
      spacer.dataset.veloResizeSpacer = 'true'
      spacer.style.position = 'absolute'
      spacer.style.top = '0'
      spacer.style.left = '0'
      spacer.style.width = `${neededWidth}px`
      spacer.style.height = '1px'
      spacer.style.pointerEvents = 'none'
      spacer.style.visibility = 'hidden'
      this.dom.appendChild(spacer)
      this.scrollSpacer = spacer
    }
  }

  /** 拖拽预览:仅临时修改目标列 px 并同步更新表格总宽,其余列纹丝不动。 */
  previewColumnWidth(colIndex: number, widthPx: number): void {
    if (this.disposed) return
    const colCount = readManualWidths(this.node).length
    if (colIndex < 0 || colIndex >= colCount) return

    const base =
      this.resolvedPx.length === colCount
        ? this.resolvedPx.slice()
        : Array.from({ length: colCount }, (_, i) => this.getColumnWidth(i))
    base[colIndex] = Math.max(MIN_COL_PX, Math.round(widthPx))

    this.renderLockedWidths(base)

    if (this.dragPreviewActive && this.dragStartScrollLeft > 0 && this.dom.scrollLeft !== this.dragStartScrollLeft) {
      this.dom.scrollLeft = this.dragStartScrollLeft
    }
  }

  /** 结束列宽拖拽预览并移除临时滚动哨兵。 */
  endResizePreview(): void {
    this.dragPreviewActive = false
    this.dragStartScrollLeft = 0
    if (this.scrollSpacer) {
      this.scrollSpacer.remove()
      this.scrollSpacer = null
    }
  }

  /** 取消拖拽预览,清除临时滚动缓冲并恢复到当前文档状态对应的列宽。 */
  cancelPreview(): void {
    if (this.disposed) return
    this.endResizePreview()
    if (this.locked && this.resolvedPx.length > 0) {
      this.renderLockedWidths(this.resolvedPx)
    } else {
      this.applyWidths(null, null)
    }
  }

  private fallbackToAuto(): void {
    this.natural = null
    this.minContent = null
    this.resolvedPx = []
    this.locked = false
    this.table.dataset.veloWidths = LAYOUT_AUTO
    this.table.style.width = ''
    this.table.style.minWidth = ''
    for (const col of Array.from(this.colgroup.children)) {
      ;(col as HTMLTableColElement).style.width = ''
    }
  }

  private observeWrapper(): void {
    if (typeof ResizeObserver === 'undefined') return
    this.observer = new ResizeObserver(() => {
      const available = this.dom.clientWidth
      if (available <= 0) return
      // 视口外(content-visibility: auto)跳过首测的表格滚入视口后补测一次。
      if (!this.locked && !this.natural) {
        scheduleMeasure(this, true)
        return
      }
      if (Math.abs(available - this.lastAvailable) < 1) return
      // 容器宽度变化时同步按缓存固有宽重算自动列宽,无需重测 DOM。
      this.applyWidths(null, null)
    })
    this.observer.observe(this.dom)
  }

  destroy(): void {
    this.disposed = true
    this.endResizePreview()
    this.observer?.disconnect()
    this.observer = null
    domToView.delete(this.table)
    activeViews.delete(this)
    pending.delete(this)
  }
}
