import { Selection, TextSelection } from 'prosemirror-state'
import { GapCursor } from 'prosemirror-gapcursor'
import type { Node } from 'prosemirror-model'

/**
 * 文件刚被打开时的完整起点策略 —— 一次性给出 selection + 是否抢焦点,
 * watch 块直接消费。纯函数,无副作用。
 */
export interface OpenFocusPolicy {
  /** 是否调用 view.focus() 把焦点拉进编辑器 */
  readonly shouldFocus: boolean
  /** 文档起点选区 —— 传给 EditorState.create({selection}) 同步设置光标位置。
   *  使用 PM 的 Selection 基类(atStart/atEnd 实际返回 Selection)而非
   *  TextSelection,避免类型不匹配。 */
  readonly selection: Selection
}

/**
 * 跳过文档顶部的可选中 atom 块节点（html_block / hr / toc / frontmatter 等），
 * 避免开屏时 ProseMirror 默认 `Selection.atStart(doc)` 产出 `NodeSelection`
 * 把顶部节点框上蓝色选中态。
 *
 * 优先落到文档首个 textblock 起点（`textOnly = true`）；若整篇文档全为
 * atom 块节点则落到文首 GapCursor，仍不产生 NodeSelection。
 */
function initialSelectionAtStart(doc: Node): Selection {
  const textSel = Selection.findFrom(doc.resolve(0), 1, true)
  if (textSel) return textSel
  try {
    return new GapCursor(doc.resolve(0))
  } catch {
    return Selection.atStart(doc)
  }
}

/**
 * 规则:
 * - 整个文档只有一个空段落(典型:新建空白文档)→ focus + 选区 atEnd
 *   (用户期望直接开始打字,不需要先去点编辑器)
 * - 否则(任何非空文档,含"非空内容 + 尾空段")→ 不抢焦点 + 首个非 NodeSelection 起点:
 *   打开是为了读,不抢焦点避免屏幕顶部高亮选区 / TOC / HTML 块抢占注意力;且 atEnd
 *   会被打字机模式居中到视口底部、视口跳末行 —— 早期用"最后一节点是空段落"的宽条件
 *   会把"非空内容 + 尾空段"也判为应 focus,正是打字机开屏跳末行的根因
 *
 * 完整复位视口还需要 caller 显式 `view.dom.scrollTop = 0` —— PM updateState
 * 会尽量保留旧滚动位置(尤其旧文档短、视口足以装下新文档时),即便 selection
 * 已经在首个 textblock,viewport 仍可能停在旧位置。光显式 selection 复位不够。
 */
export function decideOpenFocus(doc: Node): OpenFocusPolicy {
  const last = doc.lastChild
  const isEmptyDoc = doc.childCount === 1
    && last !== null && last.type.name === 'paragraph' && last.textContent === ''
  if (isEmptyDoc) {
    return { shouldFocus: true, selection: TextSelection.atEnd(doc) }
  }
  return { shouldFocus: false, selection: initialSelectionAtStart(doc) }
}
