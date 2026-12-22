// 图片源码编辑态回归:点击选中 → 右上角 code-xml 按钮 → image 节点替换成
// `![alt](src "title")` 纯文本 → 光标进文本编辑 → 光标移出 commit(合法重建
// image / 残缺保留纯文本 / 空值删除)/ Escape 还原。
//
// 走 linkClick 同款 session 范式(imageEditPlugin),不是 NodeView textarea 浮层。
// 范式参照 mathBlockAutoEdit.test.ts:EditorState + EditorView + dispatch tr +
// 断言 view.state.doc。
//
// 编辑模拟用单 step(insertText / delete)—— session 的 mapping bias(+1/-1)
// 为"光标在范围内逐字符编辑"设计,复合 step(delete 整段 + insert 整段)会把
// editFrom/editTo 算反。单字符插入/删除时 mapping 正确,贴近真实用户输入。

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { Node as PMNode } from 'prosemirror-model'
import { EditorState, NodeSelection, Plugin, PluginKey, TextSelection } from 'prosemirror-state'
import { EditorView } from 'prosemirror-view'

import { createImageNodeView } from '../editor/imageNodeView'
import { schema } from '../editor/schema'
import { imageEditKey, createImageEditPlugin, imageEditEscapeKeymap, triggerImageEdit, IMAGE_PREVIEW_DEBOUNCE_MS } from '../image/imageEditPlugin'
import { parseImageSource, serializeImageSource } from '../image/imageSource'
import { SKIP_CONTENT_EMIT } from '../editor/transactionMeta'
import { useImagePreviewStore } from '@/stores/imagePreview'

const identityProxy = (u: string): string => u

const imageNodeViewPlugin = new Plugin({
  key: new PluginKey('test-image-nodeview'),
  props: { nodeViews: { image: createImageNodeView({ proxyDomURL: identityProxy }) } },
})

const imageEditPlugin = createImageEditPlugin({ proxyDomURL: identityProxy })

function makeView(imageNode: PMNode): EditorView {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const state = EditorState.create({
    schema,
    doc: schema.node('doc', null, [schema.node('paragraph', null, [imageNode])]),
    plugins: [imageNodeViewPlugin, imageEditPlugin, imageEditEscapeKeymap],
  })
  return new EditorView(container, { state })
}

function imageNode(attrs: { src?: string; alt?: string; title?: string } = {}): PMNode {
  return schema.nodes.image.create({
    src: attrs.src ?? 'a.png',
    alt: attrs.alt ?? 'alt',
    title: attrs.title ?? 'title',
  })
}

function getImagePos(doc: PMNode): number {
  let pos = -1
  doc.descendants((n, p) => {
    if (n.type.name === 'image') {
      pos = p
      return false
    }
    return true
  })
  return pos
}

function getImageNode(doc: PMNode): PMNode | null {
  let found: PMNode | null = null
  doc.descendants((n) => {
    if (n.type.name === 'image') {
      found = n
      return false
    }
    return true
  })
  return found
}

function getTextContent(doc: PMNode): string {
  let text = ''
  doc.descendants((n) => {
    if (n.isText) text += n.text ?? ''
    return true
  })
  return text
}

/** 选中 image → 点编辑按钮 → image 节点已替换成源码纯文本,光标在文本内。 */
async function enterEdit(view: EditorView): Promise<void> {
  const pos = getImagePos(view.state.doc)
  view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)))
  await new Promise((r) => setTimeout(r, 10))

  const wrapper = view.dom.querySelector('.velo-image-inline') as HTMLElement
  expect(wrapper.classList.contains('selected')).toBe(true)

  const editBtn = wrapper.querySelector('.image-edit-btn') as HTMLButtonElement
  editBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await new Promise((r) => setTimeout(r, 10))

  // image 已被替换成纯文本,doc 里不再有 image 节点
  expect(getImageNode(view.state.doc)).toBeNull()
  expect(view.state.selection).toBeInstanceOf(TextSelection)
}

/** 光标移到 edit 范围之后一格,触发 apply outside → view.update → commit。 */
async function moveCursorOut(view: EditorView): Promise<void> {
  const session = imageEditKey.getState(view.state).session
  if (!session) return
  const target = Math.min(session.editTo + 1, view.state.doc.content.size)
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, target)))
  await new Promise((r) => setTimeout(r, 10))
}

beforeEach(() => {
  document.querySelectorAll('.ProseMirror').forEach((el) => {
    el.parentElement?.remove()
  })
})

afterEach(() => {
  document.querySelectorAll('.ProseMirror').forEach((el) => {
    el.parentElement?.remove()
  })
})

describe('parseImageSource / serializeImageSource', () => {
  it('合法:基础形态', () => {
    expect(parseImageSource('![alt](src)')).toEqual({ alt: 'alt', src: 'src', title: '' })
    expect(parseImageSource('![alt](src "t")')).toEqual({ alt: 'alt', src: 'src', title: 't' })
    expect(parseImageSource('![](src)')).toEqual({ alt: '', src: 'src', title: '' })
    expect(parseImageSource('![](src "")')).toEqual({ alt: '', src: 'src', title: '' })
  })

  it('合法:alt 含空格 / 尾空格', () => {
    expect(parseImageSource('![alt text](src)')?.alt).toBe('alt text')
    expect(parseImageSource('![alt](src )')).toEqual({ alt: 'alt', src: 'src', title: '' })
    expect(parseImageSource('![alt](src "t" )')).toEqual({ alt: 'alt', src: 'src', title: 't' })
  })

  it('合法:src 含空格(本地路径 / 含空格锚点)', () => {
    // 旧 [^()\s]* 排空格 → 含空格 src 判残缺,展开编辑 commit 后被 toMarkdown 转义成
    // \![..]\(..)。与 syntax/inline/link.ts pattern 对齐放宽。
    expect(parseImageSource('![alt](path with space.png)')).toEqual({ alt: 'alt', src: 'path with space.png', title: '' })
    expect(parseImageSource('![alt](# Markdown 语法)')).toEqual({ alt: 'alt', src: '# Markdown 语法', title: '' })
    expect(parseImageSource('![alt](path with space "my title")')).toEqual({ alt: 'alt', src: 'path with space', title: 'my title' })
  })

  it('残缺:返回 null', () => {
    expect(parseImageSource('text ![alt](src)')).toBeNull() // 前缀
    expect(parseImageSource('![alt]src')).toBeNull() // 缺括号
    expect(parseImageSource('![alt](src')).toBeNull() // 缺 )
    expect(parseImageSource("![alt](src 't')")).toBeNull() // 单引号 title
    expect(parseImageSource('')).toBeNull() // 空串
  })

  it('serialize:title 为空时省略', () => {
    expect(serializeImageSource({ src: 's', alt: 'a', title: '' })).toBe('![a](s)')
    expect(serializeImageSource({ src: 's', alt: 'a', title: 't' })).toBe('![a](s "t")')
    expect(serializeImageSource({ src: 's', alt: '', title: '' })).toBe('![](s)')
  })

  it('serialize:src 含括号时不转义(保持原始形态)', () => {
    // (null) 文件名场景:不转义括号,与 toMarkdown 自定义 image handler 一致
    expect(serializeImageSource({ src: 'assets/(null)-20250717165607855.(null)', alt: 'img', title: '' }))
      .toBe('![img](assets/(null)-20250717165607855.(null))')
    // 无特殊字符不变
    expect(serializeImageSource({ src: 'a.png', alt: 'a', title: '' })).toBe('![a](a.png)')
  })

  it('parse:src 含括号时正常解析(不转义形态)', () => {
    // (null) 文件名场景:直接解析含括号的 src,无需反转义
    expect(parseImageSource('![img](assets/(null)-20250717165607855.(null))'))
      .toEqual({ alt: 'img', src: 'assets/(null)-20250717165607855.(null)', title: '' })
    // 嵌套括号
    expect(parseImageSource('![alt](path/(dir)/file.png)'))
      .toEqual({ alt: 'alt', src: 'path/(dir)/file.png', title: '' })
    // 含括号 + title
    expect(parseImageSource('![alt](path/(dir)/file.png "title")'))
      .toEqual({ alt: 'alt', src: 'path/(dir)/file.png', title: 'title' })
    // 无特殊字符不变
    expect(parseImageSource('![a](a.png)')).toEqual({ alt: 'a', src: 'a.png', title: '' })
  })

  it('round-trip:含括号 src 的 serialize → parse → serialize 等价(不转义形态)', () => {
    const srcs = [
      'assets/(null)-20250717165607855.(null)',
      'path/(dir)/file.png',
      'a.png',
      'path with (parens) and space.png',
    ]
    for (const src of srcs) {
      const serialized = serializeImageSource({ src, alt: 'alt', title: 't' })
      const parsed = parseImageSource(serialized)
      expect(parsed).not.toBeNull()
      expect(parsed!.src).toBe(src)
      expect(serializeImageSource(parsed!)).toBe(serialized)
    }
  })
})

describe('image 源码编辑 session', () => {
  it('点按钮把 image 节点替换成源码纯文本,光标落进文本', async () => {
    const view = makeView(imageNode({ src: 'a.png', alt: 'alt', title: 't' }))
    await enterEdit(view)

    expect(getTextContent(view.state.doc)).toBe('![alt](a.png "t")')
    expect(view.state.selection).toBeInstanceOf(TextSelection)
    view.destroy()
  })

  it('合法 commit:未改文本光标移出 → 重建 image,attrs 保持', async () => {
    const view = makeView(imageNode({ src: 'a.png', alt: 'alt', title: 't' }))
    await enterEdit(view)
    await moveCursorOut(view)

    const img = getImageNode(view.state.doc)
    expect(img).not.toBeNull()
    expect(img!.attrs.src).toBe('a.png')
    expect(img!.attrs.alt).toBe('alt')
    expect(img!.attrs.title).toBe('t')
    view.destroy()
  })

  it('合法 commit:改 src 后光标移出 → 重建 image,src 写回', async () => {
    const view = makeView(imageNode({ src: 'a.png', alt: 'alt', title: 't' }))
    await enterEdit(view)
    // 默认选中 `()` 内的 src,光标在 src 起点,插 X → src 变 Xa.png(mapping 友好的单 step)
    view.dispatch(view.state.tr.insertText('X', view.state.selection.from))
    await new Promise((r) => setTimeout(r, 5))
    await moveCursorOut(view)

    const img = getImageNode(view.state.doc)
    expect(img).not.toBeNull()
    expect(img!.attrs.src).toBe('Xa.png')
    expect(img!.attrs.alt).toBe('alt')
    view.destroy()
  })

  it('默认选中 `()` 内的 src(无 title:整段 src;有 title:仅 src)', async () => {
    // 无 title:`![alt](a.png)` → 选中 a.png(正是 `()` 内全部内容)
    const v1 = makeView(imageNode({ src: 'a.png', alt: 'alt', title: '' }))
    await enterEdit(v1)
    const sel1 = v1.state.selection
    expect(v1.state.doc.textBetween(sel1.from, sel1.to, '\n', '\n')).toBe('a.png')
    v1.destroy()

    // 有 title:`![alt](a.png "t")` → 仍只选 a.png(title 保留)
    const v2 = makeView(imageNode({ src: 'a.png', alt: 'alt', title: 't' }))
    await enterEdit(v2)
    const sel2 = v2.state.selection
    expect(v2.state.doc.textBetween(sel2.from, sel2.to, '\n', '\n')).toBe('a.png')
    v2.destroy()
  })

  it('src 含括号时编辑态预览 widget 正常显示(不消失)', async () => {
    // 回归:src 含 (null) 等括号时,不转义 → parseImageSource 正则支持括号 → 预览正常
    const view = makeView(imageNode({ src: 'assets/(null)-20250717165607855.(null)', alt: 'img', title: '' }))
    await enterEdit(view)

    // 源码文本不含转义符号(保持原始形态)
    expect(getTextContent(view.state.doc)).toBe('![img](assets/(null)-20250717165607855.(null))')
    expect(getTextContent(view.state.doc)).not.toContain('\\(')

    // 预览 widget 应正常渲染(parse 能解析含括号的 src)
    const preview = view.dom.querySelector('.velo-image-source-preview') as HTMLImageElement
    expect(preview).not.toBeNull()
    expect(preview.tagName).toBe('IMG')
    expect(preview.src).toContain('(null)')
    view.destroy()
  })

  it('src 含括号时默认选中范围覆盖完整 src', async () => {
    // 选中范围用原始 src 长度(不转义,长度不变)
    const view = makeView(imageNode({ src: 'assets/(null).png', alt: 'img', title: '' }))
    await enterEdit(view)

    const sel = view.state.selection
    const selectedText = view.state.doc.textBetween(sel.from, sel.to, '\n', '\n')
    // 选中应是完整 src:assets/(null).png(不含转义符)
    expect(selectedText).toBe('assets/(null).png')
    view.destroy()
  })

  it('src 含括号:不改文本光标移出 → 重建 image,src 保持原始值', async () => {
    const view = makeView(imageNode({ src: 'assets/(null)-20250717165607855.(null)', alt: 'img', title: '' }))
    await enterEdit(view)
    await moveCursorOut(view)

    const img = getImageNode(view.state.doc)
    expect(img).not.toBeNull()
    expect(img!.attrs.src).toBe('assets/(null)-20250717165607855.(null)')
    view.destroy()
  })

  it('源码残缺(删 `!`)时预览 widget 消失', async () => {
    const view = makeView(imageNode({ src: 'a.png', alt: 'alt', title: '' }))
    await enterEdit(view)
    expect(view.dom.querySelector('.velo-image-source-preview')).not.toBeNull()

    const session = imageEditKey.getState(view.state).session!
    view.dispatch(view.state.tr.delete(session.editFrom, session.editFrom + 1)) // 删 `!`
    await new Promise((r) => setTimeout(r, 5))

    // `[alt](a.png)` 不匹配 `^!\[` → 残缺 → 预览不挂
    expect(view.dom.querySelector('.velo-image-source-preview')).toBeNull()
    view.destroy()
  })

  it('残缺源码 commit:删 `!` 后光标移出 → 保留为纯文本(Obsidian 降级)', async () => {
    const view = makeView(imageNode({ src: 'a.png', alt: 'alt', title: 't' }))
    await enterEdit(view)
    const session = imageEditKey.getState(view.state).session!
    // 删掉开头的 `!` → `[alt](a.png "t")` 不匹配 `^!\[` → 残缺(单 step,mapping 友好)
    view.dispatch(view.state.tr.delete(session.editFrom, session.editFrom + 1))
    await new Promise((r) => setTimeout(r, 5))
    await moveCursorOut(view)

    expect(getImageNode(view.state.doc)).toBeNull()
    expect(getTextContent(view.state.doc)).toBe('[alt](a.png "t")')
    view.destroy()
  })

  it('空值 commit:删空整段后光标移出 → 删除图片节点', async () => {
    const view = makeView(imageNode())
    await enterEdit(view)
    const session = imageEditKey.getState(view.state).session!
    // 删空整段 edit 范围
    view.dispatch(view.state.tr.delete(session.editFrom, session.editTo))
    await new Promise((r) => setTimeout(r, 5))
    await moveCursorOut(view)

    expect(getImageNode(view.state.doc)).toBeNull()
    expect(getTextContent(view.state.doc)).toBe('')
    view.destroy()
  })

  it('Escape 还原:改坏后 Escape → 重建原 image 节点,attrs 未变', async () => {
    const view = makeView(imageNode({ src: 'a.png', alt: 'alt', title: 't' }))
    const before = getImageNode(view.state.doc)!.attrs
    await enterEdit(view)
    const session = imageEditKey.getState(view.state).session!
    // 改坏:删掉 `!`
    view.dispatch(view.state.tr.delete(session.editFrom, session.editFrom + 1))
    await new Promise((r) => setTimeout(r, 5))

    // 按 Escape
    view.focus()
    view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await new Promise((r) => setTimeout(r, 10))

    // 还原成 image,attrs 与点击前一致
    const img = getImageNode(view.state.doc)
    expect(img).not.toBeNull()
    expect(img!.attrs).toEqual(before)
    view.destroy()
  })

  it('triggerImageEdit 程序化触发:不依赖 DOM click 也能进 session', () => {
    const view = makeView(imageNode())
    const pos = getImagePos(view.state.doc)

    triggerImageEdit(view, pos)

    expect(getImageNode(view.state.doc)).toBeNull()
    expect(getTextContent(view.state.doc)).toBe('![alt](a.png "title")')
    expect(view.state.selection).toBeInstanceOf(TextSelection)
    view.destroy()
  })

  it('trigger 事务挂 SKIP_CONTENT_EMIT(进编辑态不触发内容回写,不误判 dirty)', () => {
    const view = makeView(imageNode())
    const pos = getImagePos(view.state.doc)

    // 拦截 view.dispatch,读 triggerImageEdit 派发的 tr 是否带 SKIP_CONTENT_EMIT。
    // 进入编辑态(image→源码文本)是瞬时视图切换,不该 emit 内容;否则纯文本里
    // `![...](` 被 toMarkdown 转义,与渲染态 image 序列化结果不同 → 误判 dirty。
    let captured: { tr: any } | null = null
    const origDispatch = view.dispatch
    view.dispatch = (tr: any) => {
      if (tr.getMeta(SKIP_CONTENT_EMIT) !== undefined) captured = { tr }
      origDispatch.call(view, tr)
    }
    triggerImageEdit(view, pos)
    view.dispatch = origDispatch

    expect(captured).not.toBeNull()
    expect(captured!.tr.getMeta(SKIP_CONTENT_EMIT)).toBe(true)
    view.destroy()
  })

  it('commit 事务不挂 SKIP_CONTENT_EMIT(需要回写把 content 同步到重建后的 image)', async () => {
    const view = makeView(imageNode({ src: 'a.png', alt: 'alt', title: 't' }))
    await enterEdit(view)

    let commitTr: any = null
    const origDispatch = view.dispatch
    view.dispatch = (tr: any) => {
      if (tr.getMeta(imageEditKey)?.type === 'commit') commitTr = tr
      origDispatch.call(view, tr)
    }
    await moveCursorOut(view)
    view.dispatch = origDispatch

    // commit 必须回写:把 content 从编辑期间的转义文本同步到重建后的 image 形态
    expect(commitTr).not.toBeNull()
    expect(commitTr.getMeta(SKIP_CONTENT_EMIT)).toBeUndefined()
    view.destroy()
  })
})

describe('选中图片时键入不生效(NodeSelection inert)', () => {
  function selectImage(view: EditorView): void {
    const pos = getImagePos(view.state.doc)
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)))
  }

  it('handleKeyDown:可打印字符返回 true(PM preventDefault,不 insert)', () => {
    const view = makeView(imageNode())
    selectImage(view)
    const swallowed = view.someProp('handleKeyDown', f => f(view, new KeyboardEvent('keydown', { key: 'a' })))
    expect(swallowed).toBe(true)
    view.destroy()
  })

  it('handleKeyDown:Backspace/Delete/方向键/Enter/Escape 不吞(PM 默认删图/移动)', () => {
    const view = makeView(imageNode())
    selectImage(view)
    for (const key of ['Backspace', 'Delete', 'ArrowLeft', 'ArrowRight', 'Enter', 'Escape']) {
      expect(view.someProp('handleKeyDown', f => f(view, new KeyboardEvent('keydown', { key })))).toBeFalsy()
    }
    view.destroy()
  })

  it('handleKeyDown:ctrl/meta/alt 组合不吞(复制/剪切/保存等快捷键照常)', () => {
    const view = makeView(imageNode())
    selectImage(view)
    expect(view.someProp('handleKeyDown', f => f(view, new KeyboardEvent('keydown', { key: 'a', ctrlKey: true })))).toBeFalsy()
    expect(view.someProp('handleKeyDown', f => f(view, new KeyboardEvent('keydown', { key: 'a', metaKey: true })))).toBeFalsy()
    expect(view.someProp('handleKeyDown', f => f(view, new KeyboardEvent('keydown', { key: 'a', altKey: true })))).toBeFalsy()
    view.destroy()
  })

  it('handleTextInput:选中图片返回 true(吞掉 readDOMChange / keypress 路径的文本插入)', () => {
    const view = makeView(imageNode())
    selectImage(view)
    const sel = view.state.selection
    const swallowed = view.someProp('handleTextInput', f => f(view, sel.from, sel.to, 'x', () => view.state.tr.insertText('x')))
    expect(swallowed).toBe(true)
    expect(getImageNode(view.state.doc)).not.toBeNull() // 图片未被替换
    view.destroy()
  })

  it('未选中图片(TextSelection)时不吞,正常输入', () => {
    const view = makeView(imageNode())
    // 光标放在图片后(段落末),TextSelection 而非 NodeSelection
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 2)))
    expect(view.state.selection).toBeInstanceOf(TextSelection)
    const sel = view.state.selection
    expect(view.someProp('handleTextInput', f => f(view, sel.from, sel.to, 'x', () => view.state.tr.insertText('x')))).toBeFalsy()
    expect(view.someProp('handleKeyDown', f => f(view, new KeyboardEvent('keydown', { key: 'a' })))).toBeFalsy()
    view.destroy()
  })
})

describe('源码预览 widget:稳定容器 + 失败占位 + src 防抖', () => {
  it('首次进入编辑态立即加载,根节点是稳定容器', async () => {
    const view = makeView(imageNode({ src: 'gone.png', alt: 'alt', title: '' }))
    await enterEdit(view)

    const root = view.dom.querySelector('.velo-image-source-preview-widget') as HTMLElement
    expect(root).not.toBeNull()
    expect(root.tagName).toBe('SPAN')
    expect(root.classList.contains('velo-image-error-container')).toBe(true)
    const preview = root.querySelector('.velo-image-source-preview') as HTMLImageElement
    expect(preview.tagName).toBe('IMG')
    expect(preview.src).toContain('gone.png')
    expect(root.classList.contains('is-pending')).toBe(false)
    view.destroy()
  })

  it('预览图加载失败 → 只切 class,根节点与 img 都不被替换', async () => {
    const view = makeView(imageNode({ src: 'gone.png', alt: 'alt', title: '' }))
    await enterEdit(view)

    const root = view.dom.querySelector('.velo-image-source-preview-widget') as HTMLElement
    const preview = root.querySelector('.velo-image-source-preview') as HTMLImageElement
    preview.dispatchEvent(new Event('error'))

    expect(view.dom.querySelector('.velo-image-source-preview-widget')).toBe(root)
    expect(root.firstElementChild).toBe(preview)
    expect(root.classList.contains('is-broken')).toBe(true)
    expect(root.querySelector('.velo-image-error')?.textContent).toBe('图片加载异常')
    expect(root.querySelector('.velo-image-error')?.getAttribute('title')).toBe('gone.png')
    view.destroy()
  })

  it('改动 src 后延时加载:防抖期间无 src 且带 is-pending,停顿后恢复', async () => {
    const view = makeView(imageNode({ src: 'gone.png', alt: 'alt', title: '' }))
    await enterEdit(view)
    const session = imageEditKey.getState(view.state).session!
    view.dispatch(view.state.tr.insertText('x', session.editTo - 1))
    await new Promise(r => setTimeout(r, 10))

    const root = view.dom.querySelector('.velo-image-source-preview-widget') as HTMLElement
    const preview = root.querySelector('.velo-image-source-preview') as HTMLImageElement
    expect(root.classList.contains('is-pending')).toBe(true)
    expect(preview.getAttribute('src')).toBeNull()

    await new Promise(r => setTimeout(r, IMAGE_PREVIEW_DEBOUNCE_MS + 20))
    expect(root.classList.contains('is-pending')).toBe(false)
    expect(preview.getAttribute('src')).toContain('gone.pngx')
    view.destroy()
  })
})

describe('html 格式图片源码编辑(htmlSource=true)', () => {
  function htmlImageNode(attrs: { src?: string; alt?: string; title?: string; htmlAttrs?: Record<string, string> } = {}): PMNode {
    return schema.nodes.image.create({
      src: attrs.src ?? 'a.png',
      alt: attrs.alt ?? 'alt',
      title: attrs.title ?? '',
      htmlSource: true,
      htmlAttrs: attrs.htmlAttrs ?? null,
    })
  }

  it('triggerImageEdit 把 htmlSource image 替换成 <img> 源码文本', () => {
    const view = makeView(htmlImageNode({ src: 'a.png', alt: 'alt', title: 't' }))
    const pos = getImagePos(view.state.doc)
    triggerImageEdit(view, pos)

    expect(getTextContent(view.state.doc)).toBe('<img src="a.png" alt="alt" title="t">')
    expect(view.state.selection).toBeInstanceOf(TextSelection)
    view.destroy()
  })

  it('默认选中 src 属性值', async () => {
    const view = makeView(htmlImageNode({ src: 'a.png', alt: 'alt' }))
    await enterEditHtml(view)
    const sel = view.state.selection
    const selectedText = view.state.doc.textBetween(sel.from, sel.to, '\n', '\n')
    expect(selectedText).toBe('a.png')
    view.destroy()
  })

  it('合法 commit:不改文本光标移出 → 重建 htmlSource image,attrs 保持', async () => {
    const view = makeView(htmlImageNode({ src: 'a.png', alt: 'alt', title: 't' }))
    await enterEditHtml(view)
    await moveCursorOut(view)

    const img = getImageNode(view.state.doc)
    expect(img).not.toBeNull()
    expect(img!.attrs.src).toBe('a.png')
    expect(img!.attrs.alt).toBe('alt')
    expect(img!.attrs.title).toBe('t')
    expect(img!.attrs.htmlSource).toBe(true)
    view.destroy()
  })

  it('合法 commit:改 src 后光标移出 → 重建 htmlSource image,src 写回', async () => {
    const view = makeView(htmlImageNode({ src: 'a.png', alt: 'alt' }))
    await enterEditHtml(view)
    view.dispatch(view.state.tr.insertText('X', view.state.selection.from))
    await new Promise((r) => setTimeout(r, 5))
    await moveCursorOut(view)

    const img = getImageNode(view.state.doc)
    expect(img).not.toBeNull()
    expect(img!.attrs.src).toBe('Xa.png')
    expect(img!.attrs.htmlSource).toBe(true)
    view.destroy()
  })

  it('残缺 commit:删掉开头 < → 保留为纯文本(Obsidian 降级)', async () => {
    const view = makeView(htmlImageNode({ src: 'a.png', alt: 'alt' }))
    await enterEditHtml(view)
    const session = imageEditKey.getState(view.state).session!
    // 删掉开头的 `<` → `img src="a.png" alt="alt">` 不匹配 `^<img` → 残缺
    view.dispatch(view.state.tr.delete(session.editFrom, session.editFrom + 1))
    await new Promise((r) => setTimeout(r, 5))
    await moveCursorOut(view)

    expect(getImageNode(view.state.doc)).toBeNull()
    expect(getTextContent(view.state.doc)).toBe('img src="a.png" alt="alt">')
    view.destroy()
  })

  it('Escape 还原:改坏后 Escape → 重建原 htmlSource image', async () => {
    const view = makeView(htmlImageNode({ src: 'a.png', alt: 'alt', title: 't' }))
    const before = getImageNode(view.state.doc)!.attrs
    await enterEditHtml(view)
    const session = imageEditKey.getState(view.state).session!
    // 改坏
    view.dispatch(view.state.tr.delete(session.editFrom, session.editFrom + 5))
    await new Promise((r) => setTimeout(r, 5))

    view.focus()
    view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await new Promise((r) => setTimeout(r, 10))

    const img = getImageNode(view.state.doc)
    expect(img).not.toBeNull()
    expect(img!.attrs).toEqual(before)
    expect(img!.attrs.htmlSource).toBe(true)
    view.destroy()
  })

  it('含 width 的 html image:trigger 序列化含 width,commit 保留 htmlAttrs', async () => {
    const view = makeView(htmlImageNode({ src: 'a.png', alt: 'alt', htmlAttrs: { width: '100' } }))
    const pos = getImagePos(view.state.doc)
    triggerImageEdit(view, pos)

    // trigger 序列化含 width
    expect(getTextContent(view.state.doc)).toBe('<img src="a.png" alt="alt" width="100">')

    // 不改文本光标移出 → commit 重建,htmlAttrs 保留
    await moveCursorOut(view)
    const img = getImageNode(view.state.doc)
    expect(img).not.toBeNull()
    expect(img!.attrs.htmlAttrs).toEqual({ width: '100' })
    view.destroy()
  })
})

describe('imageNodeView intrinsic size locking', () => {
  function mockNaturalSize(img: HTMLImageElement, width: number, height: number): void {
    Object.defineProperty(img, 'naturalWidth', { value: width, configurable: true })
    Object.defineProperty(img, 'naturalHeight', { value: height, configurable: true })
  }

  it('未设置 max-height 时保持原始固有宽高(由 CSS max-width:100% + height:auto 等比适配)', () => {
    const view = makeView(imageNode({ src: 'wide.png' }))
    const img = view.dom.querySelector('img.image-inline') as HTMLImageElement
    mockNaturalSize(img, 1200, 800)
    img.dispatchEvent(new Event('load'))

    expect(img.getAttribute('width')).toBe('1200')
    expect(img.getAttribute('height')).toBe('800')
    view.destroy()
  })

  it('小图保持原始固有宽高', () => {
    const view = makeView(imageNode({ src: 'small.png' }))
    const img = view.dom.querySelector('img.image-inline') as HTMLImageElement
    mockNaturalSize(img, 300, 200)
    img.dispatchEvent(new Event('load'))

    expect(img.getAttribute('width')).toBe('300')
    expect(img.getAttribute('height')).toBe('200')
    view.destroy()
  })

  it('htmlSource image 已有 width 或 style 属性时不覆盖', () => {
    const viewWithWidth = makeView(schema.nodes.image.create({
      src: 'a.png',
      alt: 'alt',
      htmlSource: true,
      htmlAttrs: { width: '250' },
    }))
    const imgWithWidth = viewWithWidth.dom.querySelector('img.image-inline') as HTMLImageElement
    mockNaturalSize(imgWithWidth, 1200, 800)
    imgWithWidth.dispatchEvent(new Event('load'))
    expect(imgWithWidth.getAttribute('width')).toBe('250')
    expect(imgWithWidth.hasAttribute('height')).toBe(false)
    viewWithWidth.destroy()

    const viewWithStyle = makeView(schema.nodes.image.create({
      src: 'a.png',
      alt: 'alt',
      htmlSource: true,
      htmlAttrs: { style: 'zoom: 50%' },
    }))
    const imgWithStyle = viewWithStyle.dom.querySelector('img.image-inline') as HTMLImageElement
    mockNaturalSize(imgWithStyle, 1200, 800)
    imgWithStyle.dispatchEvent(new Event('load'))
    expect(imgWithStyle.hasAttribute('width')).toBe(false)
    expect(imgWithStyle.hasAttribute('height')).toBe(false)
    viewWithStyle.destroy()
  })
})

// html 格式编辑态的 enterEdit helper(同 enterEdit 但用 htmlSource image)
async function enterEditHtml(view: EditorView): Promise<void> {
  const pos = getImagePos(view.state.doc)
  view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)))
  await new Promise((r) => setTimeout(r, 10))
  const btn = view.dom.querySelector('.image-edit-btn') as HTMLButtonElement
  btn.click()
  await new Promise((r) => setTimeout(r, 10))
}

describe('imageNodeView 全屏预览按钮', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  afterEach(() => {
    document.body.innerHTML = ''
  })

  function makeMultiImageView(
    nodes: PMNode[],
    options: { editable?: boolean; resolveAbsPath?: (src: string) => string | null } = {},
  ): EditorView {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const plugin = new Plugin({
      key: new PluginKey('test-image-preview-nodeview'),
      props: {
        nodeViews: {
          image: createImageNodeView({
            proxyDomURL: (u) => (u.startsWith('http') ? u : `asset://${u}`),
            resolveAbsPath: options.resolveAbsPath ?? ((s) => (s.startsWith('http') ? null : `/doc/${s}`)),
          }),
        },
      },
    })
    const state = EditorState.create({
      schema,
      doc: schema.node(
        'doc',
        null,
        nodes.map((n) => schema.node('paragraph', null, [n])),
      ),
      plugins: [plugin],
    })
    return new EditorView(container, {
      state,
      editable: () => options.editable ?? true,
    })
  }

  it('点击右上角展开按钮打开 lightbox，并汇总文档内去重后的全部有效图片', () => {
    const view = makeMultiImageView([
      imageNode({ src: 'assets/first.png', alt: 'first' }),
      imageNode({ src: 'https://example.com/pic/second.jpg', alt: 'second' }),
      imageNode({ src: 'assets/first.png', alt: 'dup' }),
    ])

    const buttons = view.dom.querySelectorAll('.image-preview-btn')
    expect(buttons).toHaveLength(3)

    ;(buttons[1] as HTMLButtonElement).click()

    const preview = useImagePreviewStore()
    expect(preview.isOpen).toBe(true)
    expect(preview.index).toBe(1)
    expect(preview.images).toEqual([
      { url: 'asset://assets/first.png', name: 'first.png', absPath: '/doc/assets/first.png' },
      { url: 'https://example.com/pic/second.jpg', name: 'example.com/pic/second.jpg', absPath: null },
    ])
    view.destroy()
  })

  it('空态占位不渲染展开按钮；加载失败后移除展开按钮并从预览列表剔除', () => {
    const view = makeMultiImageView([
      imageNode({ src: '' }),
      imageNode({ src: 'broken.png' }),
      imageNode({ src: 'ok.png' }),
    ])

    const wrappers = view.dom.querySelectorAll('.velo-image-inline')
    expect(wrappers[0].querySelector('.image-preview-btn')).toBeNull()
    expect(wrappers[1].querySelector('.image-preview-btn')).not.toBeNull()
    expect(wrappers[2].querySelector('.image-preview-btn')).not.toBeNull()

    // 触发第二张图加载失败
    const brokenImg = wrappers[1].querySelector('img.image-inline') as HTMLImageElement
    brokenImg.dispatchEvent(new Event('error'))
    expect(wrappers[1].querySelector('.image-preview-btn')).toBeNull()

    // 点击第三张图预览时应跳过已失败的图
    ;(wrappers[2].querySelector('.image-preview-btn') as HTMLButtonElement).click()
    const preview = useImagePreviewStore()
    expect(preview.isOpen).toBe(true)
    expect(preview.index).toBe(0)
    expect(preview.images).toEqual([
      { url: 'asset://ok.png', name: 'ok.png', absPath: '/doc/ok.png' },
    ])
    view.destroy()
  })

  it('只读模式不渲染编辑按钮，但保留展开预览按钮且可正常打开', () => {
    const view = makeMultiImageView([imageNode({ src: 'readonly.png' })], { editable: false })

    expect(view.dom.querySelector('.image-edit-btn')).toBeNull()
    const previewBtn = view.dom.querySelector('.image-preview-btn') as HTMLButtonElement | null
    expect(previewBtn).not.toBeNull()

    previewBtn!.click()
    const preview = useImagePreviewStore()
    expect(preview.isOpen).toBe(true)
    expect(preview.images).toHaveLength(1)
    expect(preview.images[0].url).toBe('asset://readonly.png')
    view.destroy()
  })
})

describe('imageNodeView selectionSync 选中态一致性', () => {
  it('紧贴图片前的折叠光标或止于图片前的范围选区不误标 .selected；真选中或覆盖图片时标 .selected', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const doc = schema.node('doc', null, [
      schema.node('paragraph', null, [schema.text('前文'), imageNode({ src: 'x.png' })]),
    ])
    const state = EditorState.create({
      schema,
      doc,
      plugins: [imageNodeViewPlugin, imageEditPlugin, imageEditEscapeKeymap],
    })
    const view = new EditorView(container, { state })
    const imgPos = getImagePos(view.state.doc)
    const wrapper = view.dom.querySelector('.velo-image-inline') as HTMLElement
    expect(imgPos).toBe(3)

    // 1. 折叠光标紧贴图片之前 TextSelection(imgPos, imgPos) → 不应显示 .selected
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, imgPos)))
    document.dispatchEvent(new Event('selectionchange'))
    // selectionSync.onSelectionChange 走 rAF，直接触发一次 deselectNode/selectNode 路径同源检查：
    // 先切到 NodeSelection 再切回 TextSelection，覆盖 selectNode/deselectNode 同步路径
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, imgPos)))
    expect(wrapper.classList.contains('selected')).toBe(true)

    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, imgPos)))
    expect(wrapper.classList.contains('selected')).toBe(false)

    // 2. 止于图片前的范围选区 [1, imgPos) → 不覆盖图片，不应显示 .selected
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, imgPos)))
    expect(wrapper.classList.contains('selected')).toBe(true)
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, imgPos)))
    expect(wrapper.classList.contains('selected')).toBe(false)

    // 3. 覆盖图片的范围选区 [1, imgPos + 1) → 应显示 .selected
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, imgPos + 1)))
    // Range 选区不走 NodeView.selectNode，由 selectionchange rAF 同步；mock rAF 或直接用 sync 验证
    const origRaf = globalThis.requestAnimationFrame
    globalThis.requestAnimationFrame = (cb) => {
      cb(0)
      return 0
    }
    try {
      document.dispatchEvent(new Event('selectionchange'))
      expect(wrapper.classList.contains('selected')).toBe(true)

      // 再退回折叠光标紧贴图片前 → 立刻取消 .selected
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, imgPos)))
      document.dispatchEvent(new Event('selectionchange'))
      expect(wrapper.classList.contains('selected')).toBe(false)
    }
    finally {
      globalThis.requestAnimationFrame = origRaf
      view.destroy()
      container.remove()
    }
  })

  it('独占图片段落内点选落到图片前折叠光标时自动转为 NodeSelection，且按左键退回不陷入死循环', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const doc = schema.node('doc', null, [
      schema.node('paragraph', null, [schema.text('上一段')]),
      schema.node('paragraph', null, [imageNode({ src: 'solo.png' })]),
    ])
    const state = EditorState.create({
      schema,
      doc,
      plugins: [imageNodeViewPlugin, imageEditPlugin, imageEditEscapeKeymap],
    })
    const view = new EditorView(container, { state })
    try {
      const imgPos = getImagePos(view.state.doc)
      const wrapper = view.dom.querySelector('.velo-image-inline') as HTMLElement

      // 从上一段点击图片上边缘缝隙（pointer 落到 TextSelection(imgPos, imgPos)）→ 归并成 NodeSelection
      view.dispatch(
        view.state.tr
          .setSelection(TextSelection.create(view.state.doc, imgPos))
          .setMeta('pointer', true),
      )
      expect(view.state.selection).toBeInstanceOf(NodeSelection)
      expect((view.state.selection as NodeSelection).from).toBe(imgPos)
      expect(wrapper.classList.contains('selected')).toBe(true)

      // 键盘从同一张图片的 NodeSelection 退回到 TextSelection(imgPos, imgPos) → 放行，不锁死
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, imgPos)))
      expect(view.state.selection).toBeInstanceOf(TextSelection)
      expect(wrapper.classList.contains('selected')).toBe(false)

      // 再次点击（带 pointer）仍直接选中图片
      view.dispatch(
        view.state.tr
          .setSelection(TextSelection.create(view.state.doc, imgPos))
          .setMeta('pointer', true),
      )
      expect(view.state.selection).toBeInstanceOf(NodeSelection)
      expect(wrapper.classList.contains('selected')).toBe(true)
    }
    finally {
      view.destroy()
      container.remove()
    }
  })
})

