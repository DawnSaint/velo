import type { Node as PMNode } from 'prosemirror-model'
import type { EditorView, NodeView } from 'prosemirror-view'

import { triggerImageEdit } from '../image/imageEditPlugin'
import { codeXmlSvg, maximizeSvg } from '@/components/icons/widgetIcons'
import { onLocaleChange, t } from '@/i18n'
import { useImagePreviewStore, type PreviewImage } from '@/stores/imagePreview'
import { createSelectionSync } from '../nodes/selectionSync'
import { attachImageErrorFallback } from './imageErrorPlaceholder'

export interface ImageViewOptions {
  /** 把 markdown 里的 src(可能是相对路径 / 绝对路径)转成浏览器能展示的 url。 */
  proxyDomURL: (url: string) => string
  /** 把本地 src 解析为磁盘绝对路径(用于 lightbox 显示文件大小与完整路径);外链 / 拿不到返回 null。 */
  resolveAbsPath?: (src: string) => string | null
}

function makeImagePreviewName(src: string, alt: string): string {
  if (/^data:/i.test(src)) {
    return alt.trim() || 'image'
  }
  if (/^https?:\/\//i.test(src)) {
    try {
      const url = new URL(src)
      return url.hostname + (url.pathname !== '/' ? url.pathname : '')
    }
    catch {
      return src.length > 40 ? `${src.slice(0, 37)}...` : src
    }
  }
  const i = Math.max(src.lastIndexOf('/'), src.lastIndexOf('\\'))
  return i === -1 ? src : src.slice(i + 1)
}

/** 打开全屏 lightbox 预览:收集文档内全部有效图片(按展示 URL 去重)作为一组,支持 ← → 切换。 */
function openDocImagePreview(view: EditorView, targetSrc: string, opts: ImageViewOptions): void {
  const targetUrl = opts.proxyDomURL(targetSrc)
  if (!targetUrl) return

  const seen = new Set<string>()
  const list: PreviewImage[] = []
  view.state.doc.descendants((n, pos) => {
    if (n.type.name !== 'image') return true
    const src = n.attrs.src as string
    if (!src) return true
    const dom = view.nodeDOM(pos)
    if (dom instanceof HTMLElement && dom.querySelector('.velo-image-error')) return true
    const url = opts.proxyDomURL(src)
    if (!url || seen.has(url)) return true
    seen.add(url)
    list.push({
      url,
      name: makeImagePreviewName(src, (n.attrs.alt as string) || ''),
      absPath: opts.resolveAbsPath ? opts.resolveAbsPath(src) : null,
    })
    return true
  })

  const idx = list.findIndex((item) => item.url === targetUrl)
  if (idx !== -1) {
    useImagePreviewStore().open(list, idx)
  }
}

const IMAGE_FALLBACK_MAX_HEIGHT = 400

/**
 * 把已加载图片的固有尺寸写回 width/height 属性,给 shrink-to-fit 布局一个确定基准。
 *
 * 只有 viewBox、没有 width/height 的 SVG 没有固有尺寸,浏览器在 `.image-frame`
 * 这类 shrink-to-fit 容器里会把它的自动宽高算成 0 —— 图片整块塌缩不可见(源码编辑
 * 态的预览 widget 是块级容器,不受影响,所以只在渲染态复现)。写回尺寸后
 * `.image-frame` 才能收缩到图片宽度,编辑按钮也仍贴在图片右上角。
 *
 * 写回 HTML `width` 会使 CSS `width` 变为确定值(非 `auto`),若直接写原始
 * `naturalWidth/naturalHeight`,当 `naturalHeight > max-height`(400px)时,CSS 钳制
 * 高度却不会同步收缩 `width`,导致宽图被横向拉满到文档宽度且失真。写回前按有效
 * `max-height` 等比预钳制:此时 `h <= max-height`,容器更窄时 `max-width: 100%` +
 * `height: auto` 仍按正确宽高比缩小,与源码预览态一致;已有 `width` / `height` /
 * `style`(`<img width=...>` 之类)不覆盖。
 */
function lockImageIntrinsicSize(img: HTMLImageElement): void {
  if (img.hasAttribute('width') || img.hasAttribute('height') || img.hasAttribute('style')) return
  let w = img.naturalWidth
  let h = img.naturalHeight
  if (w <= 0 || h <= 0) return
  const parsedMaxH = Number.parseFloat(getComputedStyle(img).maxHeight)
  const maxH = Number.isFinite(parsedMaxH) && parsedMaxH > 0 ? parsedMaxH : IMAGE_FALLBACK_MAX_HEIGHT
  if (h > maxH) {
    w = Math.max(1, Math.round((w * maxH) / h))
    h = Math.round(maxH)
  }
  img.setAttribute('width', String(w))
  img.setAttribute('height', String(h))
}

// 图片 NodeView:atom inline 节点,渲染 <img> + 选中态常驻悬浮 code-xml 按钮。
//
// 编辑走 imageEditPlugin 的 session(走 linkClick 同款范式,详见 image/imageEditPlugin.ts):
//   点按钮 → triggerImageEdit 把 image 节点替换成 `![alt](src "title")` 纯文本,
//   光标进去编辑,光标移出 commit(合法重建 image / 残缺保留纯文本),Escape 还原。
//   本 NodeView 不持有编辑态 —— 替换成纯文本后本 NodeView 销毁,编辑期间是普通文本
//   + Decoration,commit 重建 image 后新 NodeView 创建、按钮重新出现。
//
// 选中态同步逻辑(DOM 选区重叠 + PM state + mouseenter/mouseleave 即时反馈)
// 抽取到 selectionSync.ts 共用。image 虽是 inline atom,但同样 contenteditable=false,
// 选区端点无法进入图片 —— mouseInNode 补丁对所有 atom 类型一视同仁。
export function createImageNodeView(opts: ImageViewOptions) {
  return function imageNodeViewFactory(
    node: PMNode,
    view: EditorView,
    getPos: () => number | undefined,
  ): NodeView {
    const wrapper = document.createElement('span')
    wrapper.className = 'velo-image-inline'

    // 常驻悬浮按钮:CSS 按 .selected 显隐。code-xml 图标,尺寸同代码块复制按钮。
    const editBtn = document.createElement('button')
    editBtn.type = 'button'
    editBtn.tabIndex = -1
    editBtn.className = 'velo-icon-btn velo-icon-btn--hidden velo-icon-btn--on-media image-edit-btn'
    editBtn.title = t('editor.image.editSource')
    editBtn.innerHTML = codeXmlSvg(12)
    // capture 阶段拦 mousedown:stopPropagation → PM 不抢 selection(NodeSelection
    //   保持,否则点按钮瞬间图片取消选中、按钮消失);preventDefault → 不让按钮抢
    //   焦点(编辑态由 plugin 设 TextSelection 接管)
    editBtn.addEventListener(
      'mousedown',
      (e) => {
        if (e.button !== 0) return
        e.stopPropagation()
        e.preventDefault()
      },
      true,
    )
    editBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      const pos = getPos()
      if (pos === undefined || pos < 0) return
      triggerImageEdit(view, pos)
    })

    // 放大预览按钮:hover 图片或选中态显现;复用全局 ImagePreviewLightbox。
    const previewBtn = document.createElement('button')
    previewBtn.type = 'button'
    previewBtn.tabIndex = -1
    previewBtn.className = 'velo-icon-btn velo-icon-btn--hidden velo-icon-btn--on-media image-preview-btn'
    previewBtn.title = t('editor.image.zoomPreview')
    previewBtn.setAttribute('aria-label', t('editor.image.zoomPreview'))
    previewBtn.innerHTML = maximizeSvg(12)
    previewBtn.addEventListener(
      'mousedown',
      (e) => {
        if (e.button !== 0) return
        e.stopPropagation()
        e.preventDefault()
      },
      true,
    )
    previewBtn.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      const src = node.attrs.src as string
      if (!src) return
      openDocImagePreview(view, src, opts)
    })

    function render(currentNode: PMNode) {
      wrapper.replaceChildren()
      // 内层 frame:inline-block 收缩到图片宽度,作为操作按钮的 containing block。
      // 外层 wrapper display:block 撑满行 + text-align:center 居中 frame;按钮组 absolute
      // 相对 frame 而非 wrapper,图片未撑满行时仍贴图片右上角,不会飘到行边外。
      const frame = document.createElement('span')
      frame.className = 'image-frame'
      const actions = document.createElement('span')
      actions.className = 'image-actions'
      const src = currentNode.attrs.src as string
      if (!src) {
        // 空态:占位 + 提示。imageUploadPlugin 会在 paste/drop 时直接把
        // 落盘后的 src 写回这个节点,所以这里不提供 input UI。
        const placeholder = document.createElement('span')
        placeholder.className = 'image-edit'
        placeholder.textContent = t('editor.image.dropPlaceholder')
        frame.appendChild(placeholder)
      } else {
        const img = document.createElement('img')
        img.className = 'image-inline'
        img.alt = (currentNode.attrs.alt as string) || ''
        const title = currentNode.attrs.title as string
        if (title) img.title = title
        // htmlSource image 的额外属性(width/style 等)先展开到 img,确保
        // lockImageIntrinsicSize 在缓存命中同步触发时也能识别到已有尺寸属性
        const htmlAttrs = currentNode.attrs.htmlAttrs as Record<string, string> | null
        if (htmlAttrs) {
          for (const [k, v] of Object.entries(htmlAttrs)) {
            img.setAttribute(k, v)
          }
        }
        // 先挂失败兜底再赋 src:asset:// 的失败可能同步触发。传 markdown 原始
        // src 做 title,代理后的 asset:// 不便排查;文案本身不区分来源。
        attachImageErrorFallback(img, src)
        img.addEventListener(
          'error',
          () => {
            previewBtn.remove()
            if (actions.childElementCount === 0) actions.remove()
          },
          { once: true },
        )
        img.src = opts.proxyDomURL(src)
        frame.appendChild(img)
        // 加载完成后写回预钳制后的固有尺寸(见 lockImageIntrinsicSize)。load 监听无条件挂;
        // 缓存命中时 load 可能在挂监听前就已完成,再补一次立即检查兜底。
        const lockSize = () => lockImageIntrinsicSize(img)
        img.addEventListener('load', lockSize, { once: true })
        if (img.complete) lockSize()
      }
      // 阅读模式下不渲染编辑按钮(view.editable=false 时无编辑入口,triggerImageEdit 兜底)
      if (view.editable) actions.appendChild(editBtn)
      if (src) actions.appendChild(previewBtn)
      if (actions.childElementCount > 0) frame.appendChild(actions)
      wrapper.appendChild(frame)
    }

    render(node)

    const selectionSync = createSelectionSync({
      dom: wrapper,
      view,
      getPos,
      getNode: () => node,
    })

    const unsubLocale = onLocaleChange(() => {
      editBtn.title = t('editor.image.editSource')
      const zoomTitle = t('editor.image.zoomPreview')
      previewBtn.title = zoomTitle
      previewBtn.setAttribute('aria-label', zoomTitle)
      const placeholder = wrapper.querySelector('.image-edit')
      if (placeholder) placeholder.textContent = t('editor.image.dropPlaceholder')
    })

    return {
      dom: wrapper,
      update(newNode: PMNode) {
        if (newNode.type !== node.type) return false
        node = newNode
        render(newNode)
        return true
      },
      selectNode() {
        selectionSync.syncSelected()
      },
      deselectNode() {
        selectionSync.syncSelected()
      },
      // image 是 atom + isolating,内部无 ProseMirror 可观察的 mutation
      ignoreMutation() {
        return true
      },
      destroy() {
        unsubLocale()
        selectionSync.destroy()
      },
    }
  }
}
