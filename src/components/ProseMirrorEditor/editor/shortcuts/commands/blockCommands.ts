// 块级命令 —— 标题级别切换、段落、水平线。
//
// 工厂模式(接受 schema 参数):测试 / 多实例可替换 schema,不绑死。
// 命令返回 Command:不传 dispatch 时只检查能否执行,传 dispatch 才落 tr。

import { setBlockType } from 'prosemirror-commands'
import { Fragment, type Node as PMNode, type NodeType, type Schema } from 'prosemirror-model'
import { TextSelection } from 'prosemirror-state'
import type { ShortcutCommand } from '../registry'

interface SoftLine {
  start: number
  end: number
}

function splitParagraphAtHardbreaks(
  para: PMNode,
  paraPos: number,
  selFrom: number,
  selTo: number,
  headingType: NodeType,
  paragraphType: NodeType,
  level: number,
): { nodes: PMNode[]; mapPos: (docPos: number) => number } | null {
  const hbOffsets: number[] = []
  para.forEach((child, offset) => {
    if (child.type.name === 'hardbreak') hbOffsets.push(offset)
  })
  if (hbOffsets.length === 0) return null

  const lines: SoftLine[] = []
  let lineStart = 0
  for (const hbOffset of hbOffsets) {
    lines.push({ start: lineStart, end: hbOffset })
    lineStart = hbOffset + 1
  }
  lines.push({ start: lineStart, end: para.content.size })

  const contentStart = paraPos + 1
  const relFrom = Math.max(0, selFrom - contentStart)
  const relTo = Math.min(para.content.size, selTo - contentStart)

  const hitIndices: number[] = []
  for (let i = 0; i < lines.length; i++) {
    const { start, end } = lines[i]
    const hit = relFrom === relTo
      ? relFrom >= start && relFrom <= end
      : (relFrom < end && relTo > start) || (start === end && relFrom <= start && relTo >= start)
    if (hit) hitIndices.push(i)
  }
  if (hitIndices.length === 0) {
    const fallback = lines.findIndex(l => l.end === relFrom)
    hitIndices.push(fallback >= 0 ? fallback : 0)
  }

  const firstHit = hitIndices[0]
  const lastHit = hitIndices[hitIndices.length - 1]
  const nodes: PMNode[] = []
  const hitContentStarts = new Map<number, number>()
  let cursor = paraPos

  if (firstHit > 0) {
    const leading = paragraphType.create(null, para.content.cut(0, lines[firstHit].start - 1))
    nodes.push(leading)
    cursor += leading.nodeSize
  }

  for (let i = firstHit; i <= lastHit; i++) {
    const heading = headingType.create({ level }, para.content.cut(lines[i].start, lines[i].end))
    hitContentStarts.set(i, cursor + 1)
    nodes.push(heading)
    cursor += heading.nodeSize
  }

  let trailingContentStart = cursor + 1
  if (lastHit < lines.length - 1) {
    trailingContentStart = cursor + 1
    const trailing = paragraphType.create(null, para.content.cut(lines[lastHit].end + 1, para.content.size))
    nodes.push(trailing)
  }

  const mapPos = (docPos: number): number => {
    const rel = Math.max(0, Math.min(para.content.size, docPos - contentStart))
    for (let i = firstHit; i <= lastHit; i++) {
      if (rel >= lines[i].start && rel <= lines[i].end) {
        return hitContentStarts.get(i)! + (rel - lines[i].start)
      }
    }
    if (rel < lines[firstHit].start) {
      return paraPos + 1 + rel
    }
    return trailingContentStart + (rel - (lines[lastHit].end + 1))
  }

  return { nodes, mapPos }
}

/**
 * 将选区覆盖的块设为指定级别 heading。
 * CommonMark 的 ATX 标题严格单行，不能包含换行；当段落内存在软/硬换行(hardbreak)时，
 * 仅把选区命中的行拆出转为 heading，未命中的行保持原 paragraph 不被连带变成标题。
 */
function applyHeadingLevel(schema: Schema, level: 1 | 2 | 3 | 4 | 5 | 6): ShortcutCommand {
  return (state, dispatch) => {
    const headingType = schema.nodes.heading
    const paragraphType = schema.nodes.paragraph
    if (!headingType || !paragraphType) return false

    const baseCmd = setBlockType(headingType, { level })
    if (!baseCmd(state)) return false
    if (!dispatch) return true

    const { from, to } = state.selection
    const targets: Array<{ node: PMNode; pos: number; hasHardbreak: boolean }> = []
    let anyHardbreak = false

    state.doc.nodesBetween(from, to, (node, pos) => {
      if (!node.isTextblock) return true
      if (node.type === paragraphType || node.type === headingType) {
        let hasHardbreak = false
        if (node.type === paragraphType) {
          node.forEach((child) => {
            if (child.type.name === 'hardbreak') hasHardbreak = true
          })
        }
        if (hasHardbreak) anyHardbreak = true
        targets.push({ node, pos, hasHardbreak })
      }
      return false
    })

    if (!anyHardbreak) {
      return baseCmd(state, dispatch)
    }

    const tr = state.tr
    let newFrom = from
    let newTo = to

    // 逆序处理，避免前序块增删导致后续块 pos 漂移
    for (let i = targets.length - 1; i >= 0; i--) {
      const { node, pos, hasHardbreak } = targets[i]
      const $pos = tr.doc.resolve(pos)
      const parent = $pos.parent
      const index = $pos.index()

      if (!hasHardbreak) {
        if (parent.canReplaceWith(index, index + 1, headingType)) {
          tr.setBlockType(pos, pos, headingType, { level })
        }
        continue
      }

      const split = splitParagraphAtHardbreaks(node, pos, from, to, headingType, paragraphType, level)
      if (!split) continue

      const replacement = Fragment.from(split.nodes)
      if (!parent.canReplace(index, index + 1, replacement)) continue

      const oldEnd = pos + node.nodeSize
      const diff = replacement.size - node.nodeSize

      tr.replaceWith(pos, oldEnd, split.nodes)

      if (newFrom >= oldEnd) newFrom += diff
      else if (newFrom > pos) newFrom = split.mapPos(newFrom)

      if (newTo >= oldEnd) newTo += diff
      else if (newTo > pos) newTo = split.mapPos(newTo)
    }

    tr.setSelection(TextSelection.create(tr.doc, newFrom, newTo))
    dispatch(tr.scrollIntoView())
    return true
  }
}

/**
 * 切到指定级别 heading(1-6)。
 * 当前已是同级 heading → 退化为段落(用户连按 Mod-1 两次的常见意图)。
 * 在 list_item / code_block 等非 paragraph 容器里也尝试转 —— setBlockType 会自动
 * 适配 paragraph child。
 */
export function setHeading(schema: Schema, level: 1 | 2 | 3 | 4 | 5 | 6): ShortcutCommand {
  return (state, dispatch) => {
    const headingType = schema.nodes.heading
    if (!headingType) return false
    const { from, to } = state.selection
    let alreadyAtLevel = false
    state.doc.nodesBetween(from, to, (node) => {
      if (!alreadyAtLevel
        && node.type.name === 'heading'
        && node.attrs.level === level) {
        alreadyAtLevel = true
      }
    })
    if (alreadyAtLevel) {
      // 退化为段落
      return setBlockType(schema.nodes.paragraph)(state, dispatch)
    }
    return applyHeadingLevel(schema, level)(state, dispatch)
  }
}

/** 切到段落(任何 heading 退回 paragraph;paragraph 上是 noop) */
export function setParagraph(schema: Schema): ShortcutCommand {
  return (state, dispatch) => {
    const paragraphType = schema.nodes.paragraph
    if (!paragraphType) return false
    return setBlockType(paragraphType)(state, dispatch)
  }
}

/** 插入水平线 —— 在选区位置插入一个 hr 节点 */
export function insertHr(schema: Schema): ShortcutCommand {
  return (state, dispatch) => {
    const hrType = schema.nodes.hr
    if (!hrType) return false
    if (!dispatch) return true
    const { from, to } = state.selection
    const tr = state.tr.replaceRangeWith(from, to, hrType.create())
    dispatch(tr)
    return true
  }
}

/**
 * 提升标题级别(Ctrl+=)：paragraph→h6, h6→h5, …, h2→h1, h1→noop。
 * = 加号方向：从正文直接跳到最高级别 h6,逐级回到 h1。
 */
export function promoteHeading(schema: Schema): ShortcutCommand {
  return (state, dispatch) => {
    const headingType = schema.nodes.heading
    if (!headingType) return false
    const { from, to } = state.selection
    let currentLevel = 0
    state.doc.nodesBetween(from, to, (node) => {
      if (node.type.name === 'heading') {
        if (currentLevel === 0 || node.attrs.level < currentLevel) {
          currentLevel = node.attrs.level
        }
      }
    })
    // paragraph(level 0)→ heading 6;h1 → noop
    if (currentLevel === 0) {
      return applyHeadingLevel(schema, 6)(state, dispatch)
    }
    if (currentLevel <= 1) return false
    return applyHeadingLevel(schema, (currentLevel - 1) as 1 | 2 | 3 | 4 | 5)(state, dispatch)
  }
}

/**
 * 降低标题级别(Ctrl+-)：h1→h2, …, h5→h6, h6→paragraph。
 * 正文(paragraph)→ noop;降级到 h6 后再按回到正文。
 */
export function demoteHeading(schema: Schema): ShortcutCommand {
  return (state, dispatch) => {
    const headingType = schema.nodes.heading
    const paragraphType = schema.nodes.paragraph
    if (!headingType || !paragraphType) return false
    const { from, to } = state.selection
    let currentLevel = 0
    state.doc.nodesBetween(from, to, (node) => {
      if (node.type.name === 'heading') {
        if (currentLevel === 0 || node.attrs.level > currentLevel) {
          currentLevel = node.attrs.level
        }
      }
    })
    // paragraph(level 0)→ noop;h6 → paragraph
    if (currentLevel === 0) return false
    if (currentLevel >= 6) {
      return setBlockType(paragraphType)(state, dispatch)
    }
    return setBlockType(headingType, { level: currentLevel + 1 })(state, dispatch)
  }
}