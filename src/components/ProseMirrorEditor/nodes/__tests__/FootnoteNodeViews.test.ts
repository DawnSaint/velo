import { describe, expect, it } from 'vitest'
import { Schema } from 'prosemirror-model'
import { computeNumbering } from '../FootnoteNodeViews'

// 构造一个最小 schema,只装 footnote_definition / footnote_label 两个节点
// (不需要 remark 全套,这里只测纯算法)
const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: {
      content: 'inline*',
      group: 'block',
      parseDOM: [{ tag: 'p' }],
      toDOM: () => ['p', 0],
    },
    text: { group: 'inline' },
    footnote_label: {
      group: 'block',
      content: 'text*',
      parseDOM: [{ tag: 'dt' }],
      toDOM: () => ['dt', 0],
    },
    footnote_definition: {
      group: 'block',
      content: 'footnote_label block+',
      parseDOM: [{ tag: 'dl[data-type="footnote_definition"]', contentElement: 'dl' }],
      toDOM: node => ['dl', { 'data-type': 'footnote_definition', 'data-label': node.firstChild?.textContent ?? '' }, ['dt', node.firstChild?.textContent ?? ''], ['dd', 0]],
    },
  },
})

function mkDef(label: string, content = 'content') {
  return schema.nodes.footnote_definition.create(
    null,
    [
      schema.nodes.footnote_label.create(null, schema.text(label)),
      schema.nodes.paragraph.create(null, schema.text(content)),
    ],
  )
}

function mkDoc(...nodes: any[]) {
  return schema.nodes.doc.create(null, nodes)
}

describe('computeNumbering', () => {
  it('空文档返回空 map', () => {
    const doc = mkDoc(schema.nodes.paragraph.create())
    const r = computeNumbering(doc)
    expect(r.defs.size).toBe(0)
  })

  it('defs 映射正确', () => {
    const d = mkDef('k')
    const r = computeNumbering(mkDoc(d))
    expect(r.defs.get('k')).toBeGreaterThanOrEqual(0)
  })

  it('孤儿 definition 仍在 defs 中', () => {
    const d = mkDef('orphan')
    const r = computeNumbering(mkDoc(d))
    expect(r.defs.has('orphan')).toBe(true)
  })

  it('多个 definition 各自记录位置', () => {
    const d1 = mkDef('a')
    const d2 = mkDef('orphan')
    const r = computeNumbering(mkDoc(d1, d2))
    expect(r.defs.has('a')).toBe(true)
    expect(r.defs.has('orphan')).toBe(true)
  })
})
