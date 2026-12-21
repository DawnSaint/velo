// 行级 diff 工具 —— 基于 Myers 算法 + 字符级 inline diff。
//
// 用于版本历史对比视图:把旧版本(快照)与新版本(当前内容)按行对齐,
// 标记新增 / 删除 / 不变行。不依赖第三方库,纯函数实现。
//
// 算法演进:
// - v0.7.10:朴素 LCS(O(m*n) DP 表),大文档内存占用高
// - v0.7.14:Myers diff 算法 + 字符级 inline diff,快照按 D 分配 + 前后缀预裁剪

// ========== 类型定义 ==========

export interface DiffLine {
  type: 'added' | 'removed' | 'unchanged'
  text: string
  /** 行号(added/unchanged 用新版本行号;removed 用旧版本行号) */
  oldLineNumber: number
  newLineNumber: number
  /**
   * 字符级 inline diff 片段(仅当行为 added/removed 且与对应行有部分相似时填充)。
   * unchanged 行始终为 null。
   * - removed 行的 inlineDiff 只含 'removed' + 'unchanged' 片段
   * - added 行的 inlineDiff 只含 'added' + 'unchanged' 片段
   * 消费方按需使用:有则渲染字符级高亮,无则整行着色。
   */
  inlineDiff?: InlineDiffSegment[] | null
  /**
   * 「修改」配对标记:该 removed 行与紧随其后的 added 行是同一修改对。
   * 需要单行合并渲染的视图(如源码 diff,VSCode inline diff 风格)可跳过本行,
   * 改由 added 行的 mergedInlineDiff 渲染。仅存在于配对修改中的 removed 行。
   */
  mergedIntoNext?: boolean
  /**
   * 完整的字符级 diff 片段(unchanged/removed/added 按顺序混合),
   * 仅存在于「修改」配对中的 added 行。供单行合并渲染使用:
   * unchanged = 正常文本,added = 深绿底,removed = 深红底(同 VSCode inline diff)。
   */
  mergedInlineDiff?: InlineDiffSegment[] | null
}

/** 字符级 diff 片段 */
export interface InlineDiffSegment {
  type: 'added' | 'removed' | 'unchanged'
  text: string
}

/**
 * 判断 DiffLine 是否为「纯字符删除」的配对修改行
 * (mergedInlineDiff 中只有 removed 片段、没有 added 片段,如 `\$\$` → `$$`)。
 * 单行合并渲染的视图(源码 diff)据此把整行按删除语义渲染为浅红,而非浅绿。
 */
export function isPureCharRemoval(line: DiffLine): boolean {
  return (
    line.type === 'added'
    && !!line.mergedInlineDiff
    && !line.mergedInlineDiff.some(s => s.type === 'added')
  )
}

// ========== Myers diff 算法 ==========
//
// 基于 Eugene W. Myers 1986 年论文 "An O(ND) Difference Algorithm and Its Variations"。
// 核心思想:在 edit graph 上找最短路径,D = edit distance。
// 时间复杂度 O((m+n)·D)——D 是编辑距离,不是文档长度:改动集中时极快,
// 全文均匀改动时 D 接近 m+n,退化到接近 O(n²)。
//
// 空间:回溯需要保留每步的 V 数组,共 D+1 份。第 d 步只需覆盖对角线
// k ∈ [-d, d](2d+1 个槽),所以快照内存是 O(D²) 而非 O(D·(m+n))。
// 5000 行 / 10% 改动(D≈1000)时约 4MB,朴素实现按 2(m+n)+1 全量分配要 80MB。
// 真正的 O(m+n) 线性空间要改成分治 + middle snake 回溯(不保留快照),
// 实现复杂度和边界风险都高,当前未做(见 ROADMAP #diff-algo)。
//
// edit graph:横轴 x ∈ [0, m](旧版本 a),纵轴 y ∈ [0, n](新版本 b)。
// - 对角线移动(equal):a[x] === b[y],不消耗 D
// - 向右(delete):x+1,消耗 1 D
// - 向下(insert):y+1,消耗 1 D
// k = x - y(对角线编号);向右 k+1,向下 k-1。
// V[k] = 对角线 k 上前向搜索能到达的最远 x 坐标。

type EditOp = 'equal' | 'delete' | 'insert'

/**
 * 分配第 d 步的 V 快照。
 * 覆盖 k ∈ [-d-1, d+1]:比实际需要的 [-d, d] 左右各多留 1 个零值槽,
 * 让回溯计算 k±1 时不越界(越界处旧实现读到的也是 0,语义保持一致)。
 */
function makeSnapshot(d: number): Int32Array {
  return new Int32Array(2 * d + 3)
}

/**
 * 用 Myers 算法计算两个字符串数组的编辑序列。
 * 返回 EditOp[],长度 = m + n - 2*LCS_length。
 * 除行级 diff 外,也供 Block Tree Diff(block key 序列比对)复用。
 */
export function myersDiff(a: string[], b: string[]): EditOp[] {
  const m = a.length
  const n = b.length

  if (m === 0) return b.map(() => 'insert' as EditOp)
  if (n === 0) return a.map(() => 'delete' as EditOp)

  // 公共前后缀预裁剪:只对中段跑搜索。
  // 真实写作文档通常是局部改动,首尾大段完全相同——裁掉后 m、n、D 一起下降,
  // 是零风险的纯优化(公共前后缀在任意最短编辑序列里都可直接取 equal)。
  const limit = Math.min(m, n)
  let prefix = 0
  while (prefix < limit && a[prefix] === b[prefix]) prefix++

  // 后缀不与前缀重叠:limit - prefix 封顶避免「两段完全相同」时重复计入
  let suffix = 0
  while (suffix < limit - prefix && a[m - 1 - suffix] === b[n - 1 - suffix]) suffix++

  const untrimmed = prefix === 0 && suffix === 0
  const midOps = myersSearch(
    untrimmed ? a : a.slice(prefix, m - suffix),
    untrimmed ? b : b.slice(prefix, n - suffix),
  )

  if (untrimmed) return midOps

  const ops: EditOp[] = new Array(prefix + midOps.length + suffix)
  let i = 0
  for (let p = 0; p < prefix; p++) ops[i++] = 'equal'
  for (let p = 0; p < midOps.length; p++) ops[i++] = midOps[p]
  for (let s = 0; s < suffix; s++) ops[i++] = 'equal'
  return ops
}

/** Myers 搜索本体(已由调用方裁掉公共前后缀)。 */
function myersSearch(a: string[], b: string[]): EditOp[] {
  const m = a.length
  const n = b.length

  if (m === 0) return b.map(() => 'insert' as EditOp)
  if (n === 0) return a.map(() => 'delete' as EditOp)

  const snapshots: Int32Array[] = []

  // D=0: 从 (0,0) 沿 k=0 对角线前进
  const v0 = makeSnapshot(0)
  let x0 = 0
  let y0 = 0
  while (x0 < m && y0 < n && a[x0] === b[y0]) {
    x0++
    y0++
  }
  v0[1] = x0 // k=0,槽位 0 + offset(1)
  snapshots.push(v0)

  // D=0 就到终点了(两段完全相同)
  if (x0 >= m && y0 >= n) {
    const ops: EditOp[] = []
    for (let i = 0; i < x0; i++) ops.push('equal')
    return ops
  }

  let v = v0
  let finalD = -1
  const maxD = m + n

  for (let d = 1; d <= maxD; d++) {
    const nextV = makeSnapshot(d)
    // v 是第 d-1 步的快照,其槽位偏移为 (d-1)+1 = d;nextV 为 d+1
    const offset = d
    const nextOffset = d + 1

    for (let k = -d; k <= d; k += 2) {
      let x: number
      if (k === -d || (k !== d && v[k - 1 + offset] < v[k + 1 + offset])) {
        // 从 k+1 过来 = 向下走(insert):x 不变
        x = v[k + 1 + offset]
      }
      else {
        // 从 k-1 过来 = 向右走(delete):x+1
        x = v[k - 1 + offset] + 1
      }
      let y = x - k
      // 沿对角线前进(相等的行)
      while (x < m && y < n && a[x] === b[y]) {
        x++
        y++
      }
      nextV[k + nextOffset] = x
      if (x >= m && y >= n) {
        finalD = d
        break
      }
    }

    snapshots.push(nextV)
    if (finalD !== -1) break
    v = nextV
  }

  // 回溯:从终点 (m,n) 逐 D 步回到 (0,0)
  // 关键:每个 D 步先沿对角线回溯 equal,再回溯 delete/insert
  const ops: EditOp[] = []
  let x = m
  let y = n

  for (let d = finalD; d > 0; d--) {
    const prevV = snapshots[d - 1]
    const offset = d // 第 d-1 步快照的槽位偏移
    const k = x - y

    let prevK: number
    let op: EditOp

    if (k === -d || (k !== d && prevV[k - 1 + offset] < prevV[k + 1 + offset])) {
      prevK = k + 1
      op = 'insert'
    }
    else {
      prevK = k - 1
      op = 'delete'
    }

    // D-1 步时对角线 prevK 上的最远点
    const targetX = prevV[prevK + offset]
    const targetY = targetX - prevK

    // 1. 先沿对角线回溯 equal(从当前点到 D 步操作之后的点)
    //    delete 之后的点 = (targetX+1, targetY)
    //    insert 之后的点 = (targetX, targetY+1)
    if (op === 'delete') {
      while (x > targetX + 1 && y > targetY && x > 0 && y > 0 && a[x - 1] === b[y - 1]) {
        ops.push('equal')
        x--
        y--
      }
      // 2. 回溯 delete
      ops.push('delete')
      x--
    }
    else {
      while (x > targetX && y > targetY + 1 && x > 0 && y > 0 && a[x - 1] === b[y - 1]) {
        ops.push('equal')
        x--
        y--
      }
      // 2. 回溯 insert
      ops.push('insert')
      y--
    }
  }

  // D=0 剩余的对角线(equal)
  while (x > 0 && y > 0) {
    ops.push('equal')
    x--
    y--
  }

  ops.reverse()
  return ops
}

// ========== 字符级 inline diff ==========

/**
 * 计算两个文本的字符级 diff。
 * 用于行级 diff 中「修改」场景的细化:把一行删旧+加新细化为字符级增删。
 * maxLength:超过该长度降级为整段标记(防极端性能问题)。
 * 行级调用走默认 500;Block Tree Diff 对整 block(如表格)可调高。
 */
export function diffChars(oldText: string, newText: string, maxLength = 500): InlineDiffSegment[] {
  if (oldText === newText) {
    return [{ type: 'unchanged', text: oldText }]
  }
  if (!oldText) return [{ type: 'added', text: newText }]
  if (!newText) return [{ type: 'removed', text: oldText }]

  // 超长文本降级为整段标记,避免极端情况下的性能问题
  if (oldText.length > maxLength || newText.length > maxLength) {
    return [
      { type: 'removed', text: oldText },
      { type: 'added', text: newText },
    ]
  }

  const oldChars = Array.from(oldText)
  const newChars = Array.from(newText)
  const ops = myersDiff(oldChars, newChars)

  // EditOp[] → InlineDiffSegment[],合并相邻同类型
  const result: InlineDiffSegment[] = []
  let oi = 0 // oldChars 指针
  let ni = 0 // newChars 指针

  for (const op of ops) {
    if (op === 'equal') {
      const ch = oldChars[oi]
      const last = result[result.length - 1]
      if (last && last.type === 'unchanged') {
        last.text += ch
      }
      else {
        result.push({ type: 'unchanged', text: ch })
      }
      oi++
      ni++
    }
    else if (op === 'delete') {
      const ch = oldChars[oi]
      const last = result[result.length - 1]
      if (last && last.type === 'removed') {
        last.text += ch
      }
      else {
        result.push({ type: 'removed', text: ch })
      }
      oi++
    }
    else {
      const ch = newChars[ni]
      const last = result[result.length - 1]
      if (last && last.type === 'added') {
        last.text += ch
      }
      else {
        result.push({ type: 'added', text: ch })
      }
      ni++
    }
  }

  return result
}

// ========== Hunk 级语义 ==========

/**
 * Hunk:连续的 added/removed 行块,用于导航和统计。
 */
export interface DiffHunk {
  /** hunk 在 DiffLine[] 中的起始索引 */
  startIndex: number
  /** hunk 在 DiffLine[] 中的结束索引(不含) */
  endIndex: number
  /** hunk 内 added 行数 */
  addedCount: number
  /** hunk 内 removed 行数 */
  removedCount: number
}

/**
 * 从 DiffLine[] 提取 hunk 列表。
 * 连续的 added/removed 行(中间不含 unchanged 行)合并为一个 hunk。
 */
export function extractHunks(lines: DiffLine[]): DiffHunk[] {
  const hunks: DiffHunk[] = []
  let i = 0
  while (i < lines.length) {
    if (lines[i].type === 'unchanged') {
      i++
      continue
    }
    const start = i
    let added = 0
    let removed = 0
    while (i < lines.length && lines[i].type !== 'unchanged') {
      if (lines[i].type === 'added') added++
      else removed++
      i++
    }
    hunks.push({
      startIndex: start,
      endIndex: i,
      addedCount: added,
      removedCount: removed,
    })
  }
  return hunks
}

// ========== Hunk 内不等长行配对（相似度最大单调对齐）==========

/** 基于 bigram Dice 系数估算两行文本相似度（0..1），O(|a|+|b|)。 */
function lineSimilarity(a: string, b: string): number {
  if (a === b) return 1
  if (a.length < 2 || b.length < 2) return 0
  const bigramsA = new Map<string, number>()
  for (let i = 0; i < a.length - 1; i++) {
    const bg = a.slice(i, i + 2)
    bigramsA.set(bg, (bigramsA.get(bg) ?? 0) + 1)
  }
  let overlap = 0
  for (let i = 0; i < b.length - 1; i++) {
    const bg = b.slice(i, i + 2)
    const count = bigramsA.get(bg)
    if (count && count > 0) {
      overlap++
      bigramsA.set(bg, count - 1)
    }
  }
  return (2 * overlap) / (a.length - 1 + b.length - 1)
}

type HunkAction =
  | { kind: 'pair'; di: number; ii: number }
  | { kind: 'delete'; di: number }
  | { kind: 'insert'; ii: number }

const MAX_HUNK_ALIGN_CELLS = 4000

/**
 * 为同一 hunk 内的 delete / insert 行序列计算单调配对方案。
 * - 等长或超大 hunk 走原有按序逐对配对；
 * - 不等长（如外部格式化导致整表微改 + 中间删/增 1 行）用 DP 最大化相似度之和，
 *   让真正被删/增的那一行单独呈现，避免后续所有行错位配对成乱码 diff。
 */
function alignHunkActions(deletedTexts: string[], insertedTexts: string[]): HunkAction[] {
  const D = deletedTexts.length
  const I = insertedTexts.length
  if (D === I || D * I > MAX_HUNK_ALIGN_CELLS) {
    const actions: HunkAction[] = []
    const pairCount = Math.min(D, I)
    for (let idx = 0; idx < pairCount; idx++) actions.push({ kind: 'pair', di: idx, ii: idx })
    for (let idx = pairCount; idx < D; idx++) actions.push({ kind: 'delete', di: idx })
    for (let idx = pairCount; idx < I; idx++) actions.push({ kind: 'insert', ii: idx })
    return actions
  }

  // pairBonus > min(D, I) 严格保证选满 min(D, I) 对，同时在所有合法单调配对中取总相似度最大者。
  const pairBonus = Math.min(D, I) + 1
  const cols = I + 1
  const dp = new Float64Array((D + 1) * cols)
  // 0 = pair, 1 = delete, 2 = insert
  const choice = new Uint8Array((D + 1) * cols)

  for (let i = 1; i <= D; i++) choice[i * cols] = 1
  for (let j = 1; j <= I; j++) choice[j] = 2

  for (let i = 1; i <= D; i++) {
    const rowOff = i * cols
    const prevRowOff = (i - 1) * cols
    for (let j = 1; j <= I; j++) {
      const scorePair = dp[prevRowOff + (j - 1)] + pairBonus + lineSimilarity(deletedTexts[i - 1], insertedTexts[j - 1])
      const scoreDel = dp[prevRowOff + j]
      const scoreIns = dp[rowOff + (j - 1)]
      // 平局时优先跳过尾部多余行（与等长按序配对保持一致），仅当相似度严格更优时才错位配对。
      if (scoreDel >= scorePair && scoreDel >= scoreIns) {
        dp[rowOff + j] = scoreDel
        choice[rowOff + j] = 1
      }
      else if (scoreIns >= scorePair) {
        dp[rowOff + j] = scoreIns
        choice[rowOff + j] = 2
      }
      else {
        dp[rowOff + j] = scorePair
        choice[rowOff + j] = 0
      }
    }
  }

  const actions: HunkAction[] = []
  let i = D
  let j = I
  while (i > 0 || j > 0) {
    const c = choice[i * cols + j]
    if (c === 0) {
      actions.push({ kind: 'pair', di: i - 1, ii: j - 1 })
      i--
      j--
    }
    else if (c === 1) {
      actions.push({ kind: 'delete', di: i - 1 })
      i--
    }
    else {
      actions.push({ kind: 'insert', ii: j - 1 })
      j--
    }
  }
  actions.reverse()
  return actions
}

// ========== 主函数 ==========

/**
 * 计算两段文本的行级 diff。
 * oldText = 快照内容(旧),newText = 当前内容(新)。
 * 返回 DiffLine 数组,保持文档顺序:不变行和删除行来自旧版本,
 * 不变行和新增行来自新版本。
 */
export function diffLines(oldText: string, newText: string): DiffLine[] {
  const oldLines = oldText ? oldText.split('\n') : []
  const newLines = newText ? newText.split('\n') : []

  const ops = myersDiff(oldLines, newLines)

  // EditOp[] → DiffLine[]
  const result: DiffLine[] = []
  let oldLineNum = 1
  let newLineNum = 1
  let opIdx = 0

  while (opIdx < ops.length) {
    const op = ops[opIdx]
    if (op === 'equal') {
      while (opIdx < ops.length && ops[opIdx] === 'equal') {
        result.push({
          type: 'unchanged',
          text: oldLines[oldLineNum - 1],
          oldLineNumber: oldLineNum,
          newLineNumber: newLineNum,
        })
        oldLineNum++
        newLineNum++
        opIdx++
      }
    }
    else if (op === 'delete') {
      // 收集连续 delete + 后续可能配对的 insert(=「修改」)
      const deletedTexts: string[] = []
      const deletedOldNums: number[] = []
      while (opIdx < ops.length && ops[opIdx] === 'delete') {
        deletedTexts.push(oldLines[oldLineNum - 1])
        deletedOldNums.push(oldLineNum)
        oldLineNum++
        opIdx++
      }
      const insertedTexts: string[] = []
      const insertedNewNums: number[] = []
      while (opIdx < ops.length && ops[opIdx] === 'insert') {
        insertedTexts.push(newLines[newLineNum - 1])
        insertedNewNums.push(newLineNum)
        newLineNum++
        opIdx++
      }

      // 有配对的 insert → 修改场景:单调对齐后逐对做字符级 inline diff
      if (insertedTexts.length > 0) {
        const actions = alignHunkActions(deletedTexts, insertedTexts)
        let curOldNum = deletedOldNums[0]
        let curNewNum = insertedNewNums[0]

        for (const action of actions) {
          if (action.kind === 'pair') {
            const { di, ii } = action
            const segs = diffChars(deletedTexts[di], insertedTexts[ii])
            result.push({
              type: 'removed',
              text: deletedTexts[di],
              oldLineNumber: deletedOldNums[di],
              newLineNumber: insertedNewNums[ii],
              inlineDiff: segs.filter(s => s.type !== 'added'),
              mergedIntoNext: true,
            })
            result.push({
              type: 'added',
              text: insertedTexts[ii],
              oldLineNumber: deletedOldNums[di],
              newLineNumber: insertedNewNums[ii],
              inlineDiff: segs.filter(s => s.type !== 'removed'),
              mergedInlineDiff: segs,
            })
            curOldNum = deletedOldNums[di] + 1
            curNewNum = insertedNewNums[ii] + 1
          }
          else if (action.kind === 'delete') {
            const { di } = action
            result.push({
              type: 'removed',
              text: deletedTexts[di],
              oldLineNumber: deletedOldNums[di],
              newLineNumber: curNewNum,
            })
            curOldNum = deletedOldNums[di] + 1
          }
          else {
            const { ii } = action
            result.push({
              type: 'added',
              text: insertedTexts[ii],
              oldLineNumber: curOldNum,
              newLineNumber: insertedNewNums[ii],
            })
            curNewNum = insertedNewNums[ii] + 1
          }
        }
      }
      else {
        // 纯删除(无配对 insert):整行着色
        const refNewNum = newLineNum
        for (let idx = 0; idx < deletedTexts.length; idx++) {
          result.push({
            type: 'removed',
            text: deletedTexts[idx],
            oldLineNumber: deletedOldNums[idx],
            newLineNumber: refNewNum,
          })
        }
      }
    }
    else if (op === 'insert') {
      // 纯 insert(前面没有配对的 delete)
      while (opIdx < ops.length && ops[opIdx] === 'insert') {
        result.push({
          type: 'added',
          text: newLines[newLineNum - 1],
          oldLineNumber: oldLineNum,
          newLineNumber: newLineNum,
        })
        newLineNum++
        opIdx++
      }
    }
  }

  return result
}
