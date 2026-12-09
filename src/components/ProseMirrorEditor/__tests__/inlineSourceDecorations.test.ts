import { describe, expect, it } from 'vitest'
import { scanInlineMarkSpans, scanLinkSourceSpans } from '../editor/inlineSourceDecorations'

/** 把扫描结果转成 [子串, className] 列表，便于断言用户可观察的区间切分。 */
function labelSpans(source: string, mode: 'mark' | 'link' = 'mark'): Array<[string, string]> {
  const spans = mode === 'link' ? scanLinkSourceSpans(source) : scanInlineMarkSpans(source)
  return spans.map(s => [source.slice(s.from, s.to), s.className])
}

describe('inlineSourceDecorations', () => {
  it('覆盖全部基础行内 mark：定界符弱化 + 内容保留原格式', () => {
    expect(labelSpans('**粗体**')).toEqual([
      ['**', 'velo-md-syntax'],
      ['粗体', 'velo-md-strong'],
      ['**', 'velo-md-syntax'],
    ])
    expect(labelSpans('__bold__')).toEqual([
      ['__', 'velo-md-syntax'],
      ['bold', 'velo-md-strong'],
      ['__', 'velo-md-syntax'],
    ])
    expect(labelSpans('*斜体*')).toEqual([
      ['*', 'velo-md-syntax'],
      ['斜体', 'velo-md-em'],
      ['*', 'velo-md-syntax'],
    ])
    expect(labelSpans('~~删除~~')).toEqual([
      ['~~', 'velo-md-syntax'],
      ['删除', 'velo-md-strike'],
      ['~~', 'velo-md-syntax'],
    ])
    expect(labelSpans('==高亮==')).toEqual([
      ['==', 'velo-md-syntax'],
      ['高亮', 'velo-md-highlight'],
      ['==', 'velo-md-syntax'],
    ])
    expect(labelSpans('<u>下划线</u>')).toEqual([
      ['<u>', 'velo-md-syntax'],
      ['下划线', 'velo-md-underline'],
      ['</u>', 'velo-md-syntax'],
    ])
    expect(labelSpans('^2^')).toEqual([
      ['^', 'velo-md-syntax'],
      ['2', 'velo-md-sup'],
      ['^', 'velo-md-syntax'],
    ])
    expect(labelSpans('~i~')).toEqual([
      ['~', 'velo-md-syntax'],
      ['i', 'velo-md-sub'],
      ['~', 'velo-md-syntax'],
    ])
    expect(labelSpans('`code`')).toEqual([
      ['`', 'velo-md-syntax'],
      ['code', 'velo-md-code'],
      ['`', 'velo-md-syntax'],
    ])
  })

  it('支持嵌套格式：**bold *italic*** / ***both*** / **a `code` b**', () => {
    expect(labelSpans('**bold *italic***')).toEqual([
      ['**', 'velo-md-syntax'],
      ['bold *italic*', 'velo-md-strong'],
      ['*', 'velo-md-syntax'],
      ['italic', 'velo-md-em'],
      ['*', 'velo-md-syntax'],
      ['**', 'velo-md-syntax'],
    ])

    expect(labelSpans('***both***')).toEqual([
      ['***', 'velo-md-syntax'],
      ['both', 'velo-md-strong'],
      ['both', 'velo-md-em'],
      ['***', 'velo-md-syntax'],
    ])

    expect(labelSpans('**a `code` b**')).toEqual([
      ['**', 'velo-md-syntax'],
      ['a `code` b', 'velo-md-strong'],
      ['`', 'velo-md-syntax'],
      ['code', 'velo-md-code'],
      ['`', 'velo-md-syntax'],
      ['**', 'velo-md-syntax'],
    ])
  })

  it('行内代码内部保持字面量，不误解析其中的 ** / * / ~~', () => {
    expect(labelSpans('`**not bold**`')).toEqual([
      ['`', 'velo-md-syntax'],
      ['**not bold**', 'velo-md-code'],
      ['`', 'velo-md-syntax'],
    ])
  })

  it('反斜杠转义不提前闭合定界符，词内下划线不误判斜体', () => {
    expect(labelSpans('**a \\* b**')).toEqual([
      ['**', 'velo-md-syntax'],
      ['a \\* b', 'velo-md-strong'],
      ['**', 'velo-md-syntax'],
    ])
    expect(labelSpans('RELEASE_NOTES_v2')).toEqual([])
  })

  it('语法改坏时实时撤销对应格式（**bold / **bold* / *bold**）', () => {
    // 删掉右侧全部 ** → 无加粗
    expect(labelSpans('**bold')).toEqual([])
    // 删掉一侧 1 个 * → 降级为斜体，与 CommonMark 一致
    expect(labelSpans('**bold*')).toEqual([
      ['*', 'velo-md-syntax'],
      ['bold', 'velo-md-em'],
      ['*', 'velo-md-syntax'],
    ])
    expect(labelSpans('*bold**')).toEqual([
      ['*', 'velo-md-syntax'],
      ['bold', 'velo-md-em'],
      ['*', 'velo-md-syntax'],
    ])
  })

  it('链接展开态：方括号与括号弱化、文本保留链接色及内层格式、URL 弱化', () => {
    expect(labelSpans('[`RELEASE_NOTES.md`](./RELEASE_NOTES.md)', 'link')).toEqual([
      ['[', 'velo-md-syntax'],
      ['`RELEASE_NOTES.md`', 'velo-md-link'],
      ['`', 'velo-md-syntax'],
      ['RELEASE_NOTES.md', 'velo-md-code'],
      ['`', 'velo-md-syntax'],
      ['](', 'velo-md-syntax'],
      ['./RELEASE_NOTES.md', 'velo-md-link-url'],
      [')', 'velo-md-syntax'],
    ])

    expect(labelSpans('[**Velo** 指南](https://example.com "docs")', 'link')).toEqual([
      ['[', 'velo-md-syntax'],
      ['**Velo** 指南', 'velo-md-link'],
      ['**', 'velo-md-syntax'],
      ['Velo', 'velo-md-strong'],
      ['**', 'velo-md-syntax'],
      ['](', 'velo-md-syntax'],
      ['https://example.com "docs"', 'velo-md-link-url'],
      [')', 'velo-md-syntax'],
    ])
  })

  it('链接语法残缺时撤掉链接装饰，但保留内层有效 mark 预览', () => {
    expect(labelSpans('[**Velo**](./url', 'link')).toEqual([
      ['**', 'velo-md-syntax'],
      ['Velo', 'velo-md-strong'],
      ['**', 'velo-md-syntax'],
    ])
  })
})
