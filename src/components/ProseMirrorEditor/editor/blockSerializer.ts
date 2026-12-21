// 块级增量序列化：把「每次编辑全文档 toMarkdown」降为「脏块重序列化 + 净块缓存拼回」。
//
// 判净钥匙是 PM 结构共享：transaction 后未受影响的顶层块 newDoc.child(i) 与缓存
// 里的 node 引用相等，无需 hash / 指纹。块数变化（增删）或缓存缺失一律全量兜底 ——
// 增量永远是优化，不是正确性依赖。
//
// 正确性不变式（__tests__/blockSerializer.test.ts 守护，字节级）：
//   toMarkdownIncremental(doc).md === toMarkdown(doc)
// 文档级后处理（尾部空段补偿 / 空文档特例）复用 markdownIO.finalizeMarkdown，
// 不在块级另写一份公式。

import type { Node as PMNode, Schema } from 'prosemirror-model'
import {
  finalizeMarkdown,
  fromMarkdownAsyncWithBaseline,
  fromMarkdownWithBaseline,
  serializeTableRow,
  toMarkdown,
  type RawDocBaseline,
} from './markdownIO'

interface BlockEntry {
  node: PMNode
  /** 单块序列化串，已 trim 尾部换行 */
  md: string
}

export interface BlockCache {
  entries: BlockEntry[]
}

export interface IncrementalResult {
  md: string
  cache: BlockCache
  /** 是否走了增量路径（false = 全量重建） */
  hit: boolean
}

function serializeBlock(doc: PMNode, block: PMNode): string {
  // 单块 doc 走完整 toMarkdown（含 \u0001 还原与文档级收尾），再 trim 尾换行。
  // 这样块串与「该块在全文档 stringify 中的输出」字节一致，由不变式测试覆盖。
  const single = doc.type.schema.topNodeType.create(null, [block])
  return toMarkdown(single).replace(/\n+$/, '')
}

function rebuild(doc: PMNode): IncrementalResult {
  const entries: BlockEntry[] = []
  const parts: string[] = []
  doc.forEach(block => {
    const md = serializeBlock(doc, block)
    parts.push(md)
    entries.push({ node: block, md })
  })
  return { md: finalizeMarkdown(doc, parts.join('\n\n')), cache: { entries }, hit: false }
}

export function toMarkdownIncremental(doc: PMNode, cache?: BlockCache): IncrementalResult {
  if (!cache || cache.entries.length !== doc.childCount) return rebuild(doc)

  // 保守邻块失效：块边界语义（html 块 / 懒延续行 / setext）可能依赖相邻块，
  // 脏块前后各连带一块重算。单块序列化 0.02–0.06ms，代价可忽略。
  const invalidated = new Set<number>()
  for (let i = 0; i < doc.childCount; i++) {
    if (doc.child(i) === cache.entries[i].node) continue
    invalidated.add(i)
    if (i > 0) invalidated.add(i - 1)
    if (i + 1 < doc.childCount) invalidated.add(i + 1)
  }

  const entries: BlockEntry[] = []
  const parts: string[] = []
  for (let i = 0; i < doc.childCount; i++) {
    const block = doc.child(i)
    const md = invalidated.has(i) ? serializeBlock(doc, block) : cache.entries[i].md
    parts.push(md)
    entries.push({ node: block, md })
  }
  return { md: finalizeMarkdown(doc, parts.join('\n\n')), cache: { entries }, hit: true }
}

// ---- per-doc 缓存槽 + 原文切片基线 ----
// 按 docId 隔离（多标签各自内容 / undo 互不影响）；Map 插入序做 LRU。
const caches = new Map<string, BlockCache>()
const MAX_CACHED_DOCS = 8

interface IndexedRawBaseline extends RawDocBaseline {
  nodeIndexMap: Map<PMNode, number[]>
}

const rawBaselines = new Map<string, IndexedRawBaseline>()
const MAX_BASELINE_DOCS = 64
const serializedNodeCache = new WeakMap<PMNode, string>()

export function getBlockCache(docId: string): BlockCache | undefined {
  return caches.get(docId)
}

export function setBlockCache(docId: string, cache: BlockCache): void {
  caches.delete(docId)
  caches.set(docId, cache)
  while (caches.size > MAX_CACHED_DOCS) {
    const oldest = caches.keys().next().value
    if (oldest === undefined) break
    caches.delete(oldest)
  }
}

/** 仅清空增量拼接缓存（如源码编辑占位符序列化期间），保留磁盘原文切片基线。 */
export function clearIncrementalBlockCache(docId: string): void {
  caches.delete(docId)
}

export function invalidateBlockCache(docId: string): void {
  caches.delete(docId)
  rawBaselines.delete(docId)
}

export function resetBlockCaches(): void {
  caches.clear()
  rawBaselines.clear()
}

function seedRawBaseline(docId: string, baseline: RawDocBaseline | null): void {
  rawBaselines.delete(docId)
  if (!baseline) return
  const nodeIndexMap = new Map<PMNode, number[]>()
  for (let i = 0; i < baseline.realBlocks.length; i++) {
    const node = baseline.realBlocks[i].node
    const list = nodeIndexMap.get(node)
    if (list) list.push(i)
    else nodeIndexMap.set(node, [i])
  }
  rawBaselines.set(docId, { ...baseline, nodeIndexMap })
  while (rawBaselines.size > MAX_BASELINE_DOCS) {
    const oldest = rawBaselines.keys().next().value
    if (oldest === undefined) break
    rawBaselines.delete(oldest)
  }
}

/** 解析 markdown 并为指定 docId 建立磁盘原文切片基线。 */
export function parseMarkdownForDoc(md: string, schema: Schema, docId: string): PMNode {
  caches.delete(docId)
  const { doc, baseline } = fromMarkdownWithBaseline(md, schema)
  seedRawBaseline(docId, baseline)
  return doc
}

/** Worker 异步解析 markdown 并为指定 docId 建立磁盘原文切片基线。 */
export async function parseMarkdownForDocAsync(
  md: string,
  schema: Schema,
  docId: string,
  opts?: { signal?: AbortSignal; timeout?: number },
): Promise<PMNode> {
  caches.delete(docId)
  const { doc, baseline } = await fromMarkdownAsyncWithBaseline(md, schema, opts)
  seedRawBaseline(docId, baseline)
  return doc
}

function serializeBlockWithEol(
  doc: PMNode,
  block: PMNode,
  eol: '\r\n' | '\n',
  useWeakCache: boolean,
): string {
  let lf = useWeakCache ? serializedNodeCache.get(block) : undefined
  if (lf === undefined) {
    lf = serializeBlock(doc, block)
    if (useWeakCache) serializedNodeCache.set(block, lf)
  }
  return eol === '\r\n' ? lf.replace(/\n/g, '\r\n') : lf
}

// ---- 表格行级 / 单元格级原文切片保真 ----
// 仅在编辑已有磁盘表格且列数不变时启用：未改动的表头、分隔行、数据行（含原始对齐空格与
// `-------` / `:----:` 形态）逐字节复用原文；原地修改单行时未触碰的单元格同样保留原空格。

type TableAlign = 'center' | 'right' | null

interface ParsedRawTableRow {
  lead: string
  cells: string[]
  trail: string
}

/** 按 GFM 规则（前面连续反斜杠为偶数的 `|`）切分双侧封口表格行。 */
function splitTableRowRaw(line: string): ParsedRawTableRow | null {
  const pipePositions: number[] = []
  let backslashes = 0
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === '\\') {
      backslashes++
    }
    else {
      if (ch === '|' && (backslashes & 1) === 0) {
        pipePositions.push(i)
      }
      backslashes = 0
    }
  }
  if (pipePositions.length < 2) return null
  const firstPipe = pipePositions[0]
  const lastPipe = pipePositions[pipePositions.length - 1]
  if (/[^ \t]/.test(line.slice(0, firstPipe)) || /[^ \t]/.test(line.slice(lastPipe + 1))) {
    return null
  }
  const cells: string[] = []
  for (let i = 0; i < pipePositions.length - 1; i++) {
    cells.push(line.slice(pipePositions[i] + 1, pipePositions[i + 1]))
  }
  return {
    lead: line.slice(0, firstPipe + 1),
    cells,
    trail: line.slice(lastPipe),
  }
}

function readTableAlign(table: PMNode): TableAlign[] {
  const header = table.firstChild
  if (!header) return []
  const out: TableAlign[] = []
  header.forEach(cell => {
    const a = cell.attrs.alignment as string | undefined
    out.push(a === 'center' ? 'center' : a === 'right' ? 'right' : null)
  })
  return out
}

/** 比较两行各单元格内容是否等价（忽略 colwidth / alignment 等不影响行内容的 attrs）。 */
function rowsContentEqual(a: PMNode, b: PMNode): boolean {
  if (a.childCount !== b.childCount) return false
  for (let i = 0; i < a.childCount; i++) {
    if (!a.child(i).content.eq(b.child(i).content)) return false
  }
  return true
}

function serializeEditedTableRow(
  curRow: PMNode,
  origRow: PMNode | null,
  origRawLine: string | null,
): string {
  if (origRow && origRawLine != null) {
    if (rowsContentEqual(curRow, origRow)) return origRawLine
    const parsedOrig = splitTableRowRaw(origRawLine)
    const serRow = serializeTableRow(curRow)
    const parsedSer = splitTableRowRaw(serRow)
    if (
      parsedOrig && parsedSer
      && parsedOrig.cells.length === curRow.childCount
      && parsedSer.cells.length === curRow.childCount
      && origRow.childCount === curRow.childCount
    ) {
      const merged = parsedOrig.cells.map((rawCell, c) => (
        curRow.child(c).content.eq(origRow.child(c).content) ? rawCell : parsedSer.cells[c]
      ))
      return parsedOrig.lead + merged.join('|') + parsedOrig.trail
    }
    return serRow
  }
  return serializeTableRow(curRow)
}

function formatAlignDelimiterCell(align: TableAlign): string {
  if (align === 'center') return ' :-: '
  if (align === 'right') return ' -: '
  return ' - '
}

function serializeTableWithBaseline(
  curTable: PMNode,
  origTable: { node: PMNode; raw: string },
  eol: '\r\n' | '\n',
): string | null {
  if (curTable.childCount < 1 || origTable.node.childCount < 1) return null
  const origLines = origTable.raw.split(/\r?\n/)
  // GFM 顶层表格严格每行对应 1 行文本（表头 + 分隔行 + N 条数据行 = childCount + 1）。
  if (origLines.length !== origTable.node.childCount + 1) return null

  const colCount = curTable.child(0).childCount
  if (colCount === 0 || origTable.node.child(0).childCount !== colCount) return null
  for (let r = 1; r < curTable.childCount; r++) {
    if (curTable.child(r).childCount !== colCount) return null
  }
  for (let r = 1; r < origTable.node.childCount; r++) {
    if (origTable.node.child(r).childCount !== colCount) return null
  }

  const headerLine = serializeEditedTableRow(
    curTable.child(0),
    origTable.node.child(0),
    origLines[0],
  )

  const origAlign = readTableAlign(origTable.node)
  const curAlign = readTableAlign(curTable)
  const alignUnchanged = origAlign.length === curAlign.length
    && origAlign.every((a, i) => a === curAlign[i])
  let delimLine: string
  if (alignUnchanged) {
    delimLine = origLines[1]
  }
  else {
    const parsedDelim = splitTableRowRaw(origLines[1])
    if (parsedDelim && parsedDelim.cells.length === colCount) {
      const mergedDelim = parsedDelim.cells.map((rawCell, c) => (
        curAlign[c] === origAlign[c] ? rawCell : formatAlignDelimiterCell(curAlign[c])
      ))
      delimLine = parsedDelim.lead + mergedDelim.join('|') + parsedDelim.trail
    }
    else {
      delimLine = `|${curAlign.map(formatAlignDelimiterCell).join('|')}|`
    }
  }

  const curBodyCount = curTable.childCount - 1
  const origBodyCount = origTable.node.childCount - 1
  const curBody: PMNode[] = []
  for (let r = 0; r < curBodyCount; r++) curBody.push(curTable.child(r + 1))
  const origBody: PMNode[] = []
  for (let r = 0; r < origBodyCount; r++) origBody.push(origTable.node.child(r + 1))

  const matchedOrigRow = new Int32Array(curBodyCount).fill(-1)
  const usedOrig = new Uint8Array(origBodyCount)

  // Pass 1：PM 引用相等（单调快路径）
  let minOrig = 0
  for (let r = 0; r < curBodyCount; r++) {
    for (let oi = minOrig; oi < origBodyCount; oi++) {
      if (!usedOrig[oi] && curBody[r] === origBody[oi]) {
        matchedOrigRow[r] = oi
        usedOrig[oi] = 1
        minOrig = oi + 1
        break
      }
    }
  }

  // Pass 2：锚点间隙内按内容等价单调匹配（覆盖整表 replaceWith / 删行 / Undo）
  let prevR = -1
  let prevOi = -1
  for (let r = 0; r <= curBodyCount; r++) {
    const isEnd = r === curBodyCount
    const anchorOi = isEnd ? origBodyCount : matchedOrigRow[r]
    if (!isEnd && anchorOi < 0) continue
    if (r - prevR > 1 && anchorOi - prevOi > 1) {
      let curMinOi = prevOi + 1
      for (let cr = prevR + 1; cr < r && curMinOi < anchorOi; cr++) {
        for (let oi = curMinOi; oi < anchorOi; oi++) {
          if (!usedOrig[oi] && rowsContentEqual(curBody[cr], origBody[oi])) {
            matchedOrigRow[cr] = oi
            usedOrig[oi] = 1
            curMinOi = oi + 1
            break
          }
        }
      }
    }
    prevR = r
    prevOi = anchorOi
  }

  // Pass 3：非单调兜底（覆盖拖拽移动行 / 交换行）
  for (let r = 0; r < curBodyCount; r++) {
    if (matchedOrigRow[r] >= 0) continue
    for (let oi = 0; oi < origBodyCount; oi++) {
      if (!usedOrig[oi] && rowsContentEqual(curBody[r], origBody[oi])) {
        matchedOrigRow[r] = oi
        usedOrig[oi] = 1
        break
      }
    }
  }

  // Pass 4：同长间隙槽位对齐（原地修改单格时定位到对应原始行以做单元格级保真）
  const slotOrigRow = new Int32Array(curBodyCount).fill(-1)
  prevR = -1
  prevOi = -1
  for (let r = 0; r <= curBodyCount; r++) {
    const isEnd = r === curBodyCount
    const anchorOi = isEnd ? origBodyCount : matchedOrigRow[r]
    if (!isEnd && anchorOi < 0) continue
    const spanLen = r - prevR - 1
    if (spanLen > 0 && spanLen === anchorOi - prevOi - 1) {
      let allUnused = true
      for (let k = 1; k <= spanLen; k++) {
        if (usedOrig[prevOi + k]) {
          allUnused = false
          break
        }
      }
      if (allUnused) {
        for (let k = 1; k <= spanLen; k++) {
          slotOrigRow[prevR + k] = prevOi + k
        }
      }
    }
    prevR = r
    prevOi = anchorOi
  }

  const lines: string[] = [headerLine, delimLine]
  for (let r = 0; r < curBodyCount; r++) {
    const oi = matchedOrigRow[r]
    if (oi >= 0) {
      lines.push(origLines[2 + oi])
    }
    else {
      const slotOi = slotOrigRow[r]
      lines.push(
        slotOi >= 0
          ? serializeEditedTableRow(curBody[r], origBody[slotOi], origLines[2 + slotOi])
          : serializeTableRow(curBody[r]),
      )
    }
  }
  return lines.join(eol)
}

/** 判两张表是否共享至少一行内容（供间隙块数变化时把被编辑的表格回配到原始表格基线）。 */
function tablesShareRow(a: PMNode, b: PMNode): boolean {
  if (a.childCount < 1 || b.childCount < 1) return false
  if (a.child(0).childCount !== b.child(0).childCount) return false
  if (rowsContentEqual(a.child(0), b.child(0))) return true
  for (let i = 1; i < a.childCount; i++) {
    const rowA = a.child(i)
    for (let j = 1; j < b.childCount; j++) {
      if (rowsContentEqual(rowA, b.child(j))) return true
    }
  }
  return false
}

function serializeWithRawBaseline(
  doc: PMNode,
  baseline: IndexedRawBaseline,
  useWeakCache: boolean,
): string {
  const { eol, realBlocks: origReal, gaps, nodeIndexMap } = baseline
  const R = origReal.length

  // 1. 按「非空实体块 + 空段计数」切分当前 doc
  const curReal: PMNode[] = []
  const curEmptyCount: number[] = []
  let emptyRun = 0
  doc.forEach((child) => {
    if (child.type.name === 'paragraph' && child.childCount === 0) {
      emptyRun++
    }
    else {
      curEmptyCount.push(emptyRun)
      curReal.push(child)
      emptyRun = 0
    }
  })
  curEmptyCount.push(emptyRun)

  const M = curReal.length
  if (M === 0) {
    if (R === 0 && doc.childCount === baseline.allEmptyCount) return baseline.raw
    const md = toMarkdown(doc)
    return eol === '\r\n' ? md.replace(/\n/g, '\r\n') : md
  }

  // 2. 单调匹配当前实体块 → 初始实体块
  // Pass 1：PM 结构共享引用相等（O(M)）
  const matchedOrig = new Int32Array(M).fill(-1)
  if (R > 0) {
    let minOrig = 0
    for (let j = 0; j < M; j++) {
      const candidates = nodeIndexMap.get(curReal[j])
      if (!candidates) continue
      for (const idx of candidates) {
        if (idx >= minOrig) {
          matchedOrig[j] = idx
          minOrig = idx + 1
          break
        }
      }
    }

    // Pass 2：锚点间隙内用 PMNode.eq 兜底（覆盖 Undo / 输入再删回原状使 dirty 归零）
    let prevJ = -1
    let prevOrig = -1
    for (let j = 0; j <= M; j++) {
      const isEnd = j === M
      const anchorOrig = isEnd ? R : matchedOrig[j]
      if (!isEnd && anchorOrig < 0) continue
      if (j - prevJ > 1 && anchorOrig - prevOrig > 1) {
        let curMinOrig = prevOrig + 1
        for (let cj = prevJ + 1; cj < j && curMinOrig < anchorOrig; cj++) {
          const curNode = curReal[cj]
          for (let oi = curMinOrig; oi < anchorOrig; oi++) {
            const origNode = origReal[oi].node
            if (
              curNode.type === origNode.type
              && curNode.content.size === origNode.content.size
              && curNode.eq(origNode)
            ) {
              matchedOrig[cj] = oi
              curMinOrig = oi + 1
              break
            }
          }
        }
      }
      prevJ = j
      prevOrig = anchorOrig
    }
  }

  // Pass 3：槽位对齐（slotOrig）—— 原地编辑某块内容但块数未增减时，相邻空行间隙仍复用原文
  const slotOrig = new Int32Array(matchedOrig)
  if (R > 0) {
    let prevJ = -1
    let prevOrig = -1
    for (let j = 0; j <= M; j++) {
      const isEnd = j === M
      const anchorOrig = isEnd ? R : slotOrig[j]
      if (!isEnd && anchorOrig < 0) continue
      const spanLen = j - prevJ - 1
      if (spanLen > 0 && spanLen === anchorOrig - prevOrig - 1) {
        for (let k = 1; k <= spanLen; k++) {
          slotOrig[prevJ + k] = prevOrig + k
        }
      }
      prevJ = j
      prevOrig = anchorOrig
    }
  }

  // Pass 3b：间隙内块数有增删时（例如在表格旁增删段落的同时又删改表格行），
  // slotOrig 为 -1；单独为被改动的 table 在同间隙内按共享行回配原始 table 基线。
  const tableOrig = new Int32Array(slotOrig)
  if (R > 0) {
    const usedTableOrig = new Uint8Array(R)
    for (let j = 0; j < M; j++) {
      if (tableOrig[j] >= 0) usedTableOrig[tableOrig[j]] = 1
    }
    let prevJ = -1
    let prevOrig = -1
    for (let j = 0; j <= M; j++) {
      const isEnd = j === M
      const anchorOrig = isEnd ? R : matchedOrig[j]
      if (!isEnd && anchorOrig < 0) continue
      if (j - prevJ > 1 && anchorOrig - prevOrig > 1) {
        for (let cj = prevJ + 1; cj < j; cj++) {
          if (tableOrig[cj] >= 0 || curReal[cj].type.name !== 'table') continue
          for (let oi = prevOrig + 1; oi < anchorOrig; oi++) {
            if (
              !usedTableOrig[oi]
              && origReal[oi].node.type.name === 'table'
              && tablesShareRow(curReal[cj], origReal[oi].node)
            ) {
              tableOrig[cj] = oi
              usedTableOrig[oi] = 1
              break
            }
          }
        }
      }
      prevJ = j
      prevOrig = anchorOrig
    }
  }

  // 3. 判定各原始空白间隙是否原样保留
  const leadPreserved = R > 0 && slotOrig[0] === 0 && curEmptyCount[0] === gaps[0].emptyCount

  const interGapOrig = new Int32Array(Math.max(0, M - 1)).fill(-1)
  if (R > 0) {
    for (let j = 0; j < M - 1; j++) {
      const leftOrig = slotOrig[j]
      const rightOrig = slotOrig[j + 1]
      if (
        leftOrig >= 0
        && rightOrig === leftOrig + 1
        && curEmptyCount[j + 1] === gaps[rightOrig].emptyCount
      ) {
        const gapRaw = gaps[rightOrig].raw
        const hasBlankSep = /\n[^\S\n]*\n/.test(gapRaw)
        const sameTypes = (matchedOrig[j] === leftOrig || curReal[j].type === origReal[leftOrig].node.type)
          && (matchedOrig[j + 1] === rightOrig || curReal[j + 1].type === origReal[rightOrig].node.type)
        if (hasBlankSep || sameTypes) {
          interGapOrig[j] = rightOrig
        }
      }
    }
  }

  const tailPreserved = R > 0
    && slotOrig[M - 1] === R - 1
    && curEmptyCount[M] === gaps[R].emptyCount

  // 4. 拼接全文：净块与净间隙逐字节复用原文切片，脏块单独走 toMarkdown（表格优先走行级保真）
  let out = leadPreserved ? gaps[0].raw : eol.repeat(curEmptyCount[0])
  for (let j = 0; j < M; j++) {
    const oi = matchedOrig[j]
    if (oi >= 0) {
      out += origReal[oi].raw
    }
    else {
      const tOi = curReal[j].type.name === 'table' ? tableOrig[j] : -1
      const preservedTable = tOi >= 0 && origReal[tOi].node.type.name === 'table'
        ? serializeTableWithBaseline(curReal[j], origReal[tOi], eol)
        : null
      out += preservedTable ?? serializeBlockWithEol(doc, curReal[j], eol, useWeakCache)
    }
    if (j < M - 1) {
      const gapOi = interGapOrig[j]
      out += gapOi >= 0 ? gaps[gapOi].raw : eol.repeat(2 * curEmptyCount[j + 1] + 2)
    }
  }
  const tailEmpty = curEmptyCount[M]
  out += tailPreserved
    ? gaps[R].raw
    : (tailEmpty > 0 ? eol.repeat(2 * tailEmpty + 1) : eol)
  return out
}

/**
 * 源码编辑占位符路径专用：复用原文切片基线（若存在），但不把含临时占位符的脏块写入缓存。
 */
export function serializeDocTransient(doc: PMNode, docId: string): string {
  const baseline = rawBaselines.get(docId)
  if (baseline) return serializeWithRawBaseline(doc, baseline, false)
  return toMarkdown(doc)
}

/** 调用点入口：优先走原文切片保真路径；无原文基线时走纯块级增量缓存。 */
export function serializeDocIncremental(doc: PMNode, docId: string): string {
  const baseline = rawBaselines.get(docId)
  if (baseline) {
    // 同步维护 LRU 顺序
    rawBaselines.delete(docId)
    rawBaselines.set(docId, baseline)
    return serializeWithRawBaseline(doc, baseline, true)
  }
  const result = toMarkdownIncremental(doc, getBlockCache(docId))
  setBlockCache(docId, result.cache)
  return result.md
}
