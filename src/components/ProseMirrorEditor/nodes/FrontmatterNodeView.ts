// YAML / TOML Front Matter NodeView — 统一为代码块形态（零高悬浮胶囊 + 左侧 gutter 折叠 + 折叠态预览卡片）。
//
// 结构对齐 CodeHighlightWidget:
//   <div class="velo-frontmatter" data-type="frontmatter" data-lang="yaml|toml">
//     <div class="velo-frontmatter-header" contenteditable="false" data-fold-state="expanded|collapsed">
//       <button class="velo-icon-btn velo-frontmatter-fold-btn">左侧 gutter 折叠 chevron</button>
//       <div class="velo-code-fold-summary">首行高亮预览 + Front Matter · YAML · N 行</div>
//       <div class="velo-frontmatter-capsule">
//         [lang icon + Front Matter + YAML/TOML 切换 | 复制]
//       </div>
//     </div>
//     <pre><code>...YAML / TOML content...</code></pre>  ← contentDOM(PM 接管文本编辑)
//   </div>
//
// 设计要点:
// - **content:'text*' + 非 atom**:内容可直接在 WYSIWYG 编辑(同 code_block 范式),
//   contentDOM = <code>,PM 接管文本编辑,光标自然进入。
// - **活跃高亮复用 codeHighlightPlugin**:光标落入 frontmatter 时由
//   codeHighlightPlugin 挂 `.velo-code-active` 触发悬浮胶囊显现,与 code_block 完全一致。
// - **fold 动效与同步**:点击左侧 chevron 或折叠卡片任意区域均通过 `animateBlockFold`
//   播放 200ms WAAPI 竖向过渡;同时 `FoldDecoration.addFrontmatterDecos` 挂 `is-collapsed`
//   保证非点击路径(initCollapsedKeys / ensureFoldExpandedAt)也会触发 update() 同步视图。
// - **ignoreMutation / stopEvent**:根 div 的 class/attr 变动与 header 子树突变全部 ignore,
//   header 内交互事件全部 stopEvent 隔离,避免被 PM DOMObserver 误判重建。

import { Plugin, PluginKey } from 'prosemirror-state'
import type { EditorView, NodeView, ViewMutationRecord } from 'prosemirror-view'
import type { Node as PMNode } from 'prosemirror-model'
import { foldKey } from './FoldDecoration'
import { codeHighlightKey, renderFoldPreview } from './CodeHighlightWidget'
import { animateBlockFold } from './foldAnimation'
import { checkSvg, chevronDownSvg, copySvg } from '@/components/icons/widgetIcons'
import { langIconSvg } from '@/lib/codeHighlight/langIcons'
import { writeClipboardText } from '@/utils/clipboard'
import { onLocaleChange, t } from '@/i18n'

function normalizeFrontmatterLang(lang: unknown): 'yaml' | 'toml' {
  return lang === 'toml' ? 'toml' : 'yaml'
}

function formatFrontmatterFoldMeta(lang: 'yaml' | 'toml', code: string): string {
  const lineCount = code.split('\n').length
  return `${lang.toUpperCase()} · ${t('editor.code.lineCount', { count: lineCount })}`
}

function createFrontmatterNodeView() {
  return function frontmatterNodeViewFactory(
    initialNode: PMNode,
    view: EditorView,
    getPos: () => number | undefined,
  ): NodeView {
    let currentNode = initialNode
    let currentLang = normalizeFrontmatterLang(initialNode.attrs.lang)
    let activeFoldAnim: Animation | null = null
    let copyResetTimer: ReturnType<typeof setTimeout> | null = null

    const dom = document.createElement('div')
    dom.className = 'velo-frontmatter'
    dom.setAttribute('data-type', 'frontmatter')
    dom.setAttribute('data-lang', currentLang)

    const header = document.createElement('div')
    header.className = 'velo-frontmatter-header'
    header.contentEditable = 'false'
    header.setAttribute('data-fold-state', 'expanded')

    // 左侧 gutter 折叠 chevron(对齐 code_block / heading / list fold)
    const chevron = document.createElement('button')
    chevron.type = 'button'
    chevron.tabIndex = -1
    chevron.className = 'velo-icon-btn velo-frontmatter-fold-btn'
    chevron.contentEditable = 'false'
    chevron.innerHTML = chevronDownSvg(14)
    chevron.setAttribute('data-fold-state', 'expanded')

    // 折叠态内容行:首行非空高亮预览 + 末尾淡灰「Front Matter · YAML · N 行」
    const foldSummary = document.createElement('div')
    foldSummary.className = 'velo-code-fold-summary'
    foldSummary.contentEditable = 'false'

    const previewSpan = document.createElement('span')
    previewSpan.className = 'velo-code-fold-preview'

    const infoSpan = document.createElement('span')
    infoSpan.className = 'velo-code-fold-info'

    foldSummary.appendChild(previewSpan)
    foldSummary.appendChild(infoSpan)

    // 右上角跨骑顶边悬浮胶囊:[icon + YAML/TOML 切换 | 复制]
    const capsule = document.createElement('div')
    capsule.className = 'velo-frontmatter-capsule'
    capsule.contentEditable = 'false'

    const langWrap = document.createElement('div')
    langWrap.className = 'velo-frontmatter-lang-wrap'
    langWrap.contentEditable = 'false'

    const iconSpan = document.createElement('span')
    iconSpan.className = 'velo-code-lang-icon'

    const langBtn = document.createElement('button')
    langBtn.type = 'button'
    langBtn.tabIndex = -1
    langBtn.className = 'velo-frontmatter-lang'
    langBtn.contentEditable = 'false'

    langWrap.appendChild(iconSpan)
    langWrap.appendChild(langBtn)

    const sep = document.createElement('span')
    sep.className = 'velo-code-capsule-sep'
    sep.setAttribute('aria-hidden', 'true')

    const copyBtn = document.createElement('button')
    copyBtn.type = 'button'
    copyBtn.tabIndex = -1
    copyBtn.className = 'velo-icon-btn velo-code-copy-btn'
    copyBtn.setAttribute('data-testid', 'frontmatter-copy-btn')
    copyBtn.contentEditable = 'false'
    copyBtn.innerHTML = copySvg(12)

    capsule.appendChild(langWrap)
    capsule.appendChild(sep)
    capsule.appendChild(copyBtn)

    header.appendChild(chevron)
    header.appendChild(foldSummary)
    header.appendChild(capsule)
    dom.appendChild(header)

    // contentDOM —— PM 接管文本编辑(同 code_block 的 <pre><code>)
    const pre = document.createElement('pre')
    const code = document.createElement('code')
    pre.appendChild(code)
    dom.appendChild(pre)

    function cancelActiveFoldAnim(): void {
      if (activeFoldAnim) {
        activeFoldAnim.cancel()
        activeFoldAnim = null
      }
    }

    function getLiveText(): string {
      if (!view.isDestroyed && typeof getPos() === 'number') {
        const live = view.state.doc.nodeAt(getPos()!)
        if (live && live.type.name === 'frontmatter') return live.textContent
      }
      return currentNode.textContent
    }

    function refreshCopyTitle(): void {
      const label = t('editor.frontmatter.copy')
      copyBtn.title = label
      copyBtn.setAttribute('aria-label', label)
    }

    function refreshLangChip(lang: unknown): void {
      const kind = normalizeFrontmatterLang(lang)
      currentLang = kind
      dom.setAttribute('data-lang', kind)
      iconSpan.innerHTML = langIconSvg(kind, 14)
      langBtn.setAttribute('data-lang', kind)
      langBtn.textContent = kind.toUpperCase()
      langBtn.title = t('editor.frontmatter.formatTitle', {
        current: kind.toUpperCase(),
        next: kind === 'toml' ? 'YAML' : 'TOML',
      })
      langBtn.setAttribute('aria-label', t('editor.frontmatter.formatAria', { current: kind }))
    }

    function refreshFoldSummary(liveCode?: string): void {
      const text = liveCode ?? getLiveText()
      const hlState = !view.isDestroyed ? codeHighlightKey.getState(view.state) : null
      renderFoldPreview(
        previewSpan,
        text,
        currentLang,
        hlState?.highlighter ?? null,
        hlState?.lightTheme ?? '',
        hlState?.darkTheme ?? '',
      )
      infoSpan.textContent = formatFrontmatterFoldMeta(currentLang, text)
    }

    function setFoldVisualState(collapsed: boolean): void {
      const foldState = collapsed ? 'collapsed' : 'expanded'
      header.setAttribute('data-fold-state', foldState)
      header.title = collapsed ? t('editor.fold.clickToExpand') : ''
      chevron.setAttribute('data-fold-state', foldState)
      chevron.title = collapsed ? t('editor.code.expand') : t('editor.code.fold')
      chevron.setAttribute('aria-label', chevron.title)
      dom.classList.toggle('is-collapsed', collapsed)
    }

    function isCurrentlyCollapsed(): boolean {
      if (!view.isDestroyed && typeof getPos() === 'number') {
        const s = foldKey.getState(view.state)
        if (s) return s.collapsedSet.has(getPos()! + 1)
      }
      return dom.classList.contains('is-collapsed')
    }

    function triggerFoldToggle(): void {
      if (view.isDestroyed || typeof getPos() !== 'number') return
      cancelActiveFoldAnim()
      const contentStart = getPos()! + 1
      const wasCollapsed = isCurrentlyCollapsed()
      const nextCollapsed = !wasCollapsed
      const beforeHeight = wasCollapsed
        ? header.getBoundingClientRect().height
        : pre.getBoundingClientRect().height

      if (nextCollapsed) {
        refreshFoldSummary()
      }

      setFoldVisualState(nextCollapsed)
      view.dispatch(view.state.tr.setMeta(foldKey, { toggle: contentStart }))

      const animateTarget = nextCollapsed ? header : pre
      const anim = animateBlockFold(animateTarget, beforeHeight, nextCollapsed)
      if (!anim) return
      activeFoldAnim = anim
      const cleanup = () => {
        if (activeFoldAnim === anim) activeFoldAnim = null
      }
      anim.onfinish = cleanup
      anim.oncancel = cleanup
    }

    chevron.addEventListener('mousedown', (e) => {
      e.preventDefault()
      e.stopPropagation()
    })
    chevron.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      triggerFoldToggle()
    })

    // 点击折叠态卡片任意区域均可展开
    header.addEventListener('mousedown', (e) => {
      if (!isCurrentlyCollapsed()) return
      e.preventDefault()
      e.stopPropagation()
    })
    header.addEventListener('click', (e) => {
      if (!isCurrentlyCollapsed()) return
      e.preventDefault()
      e.stopPropagation()
      triggerFoldToggle()
    })

    capsule.addEventListener('mousedown', (e) => {
      e.stopPropagation()
    })
    capsule.addEventListener('click', (e) => {
      e.stopPropagation()
    })

    langBtn.addEventListener('mousedown', (e) => {
      e.preventDefault()
      e.stopPropagation()
    })
    langBtn.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      if (!view.editable || view.isDestroyed || typeof getPos() !== 'number') return
      const pos = getPos()!
      const node = view.state.doc.nodeAt(pos)
      if (!node) return
      const cur = normalizeFrontmatterLang(node.attrs.lang)
      const next = cur === 'toml' ? 'yaml' : 'toml'
      view.dispatch(view.state.tr.setNodeMarkup(pos, null, { ...node.attrs, lang: next }))
    })

    copyBtn.addEventListener('mousedown', (e) => {
      e.preventDefault()
      e.stopPropagation()
    })
    copyBtn.addEventListener('click', async (e) => {
      e.preventDefault()
      e.stopPropagation()
      const ok = await writeClipboardText(getLiveText())
      if (!ok) return
      if (copyResetTimer) clearTimeout(copyResetTimer)
      copyBtn.innerHTML = checkSvg(12)
      copyBtn.classList.add('velo-copy-flash-ok')
      copyResetTimer = setTimeout(() => {
        copyBtn.innerHTML = copySvg(12)
        copyBtn.classList.remove('velo-copy-flash-ok')
        copyResetTimer = null
      }, 1200)
    })

    function syncFromState(): void {
      const collapsed = isCurrentlyCollapsed()
      setFoldVisualState(collapsed)
      if (collapsed) {
        refreshFoldSummary()
      }
    }

    refreshLangChip(currentLang)
    refreshCopyTitle()
    syncFromState()

    const unsubLocale = onLocaleChange(() => {
      refreshLangChip(currentLang)
      refreshCopyTitle()
      syncFromState()
    })

    return {
      dom,
      contentDOM: code,
      update(newNode: PMNode) {
        if (newNode.type.name !== 'frontmatter') return false
        currentNode = newNode
        refreshLangChip(newNode.attrs.lang)
        syncFromState()
        return true
      },
      destroy() {
        cancelActiveFoldAnim()
        if (copyResetTimer) {
          clearTimeout(copyResetTimer)
          copyResetTimer = null
        }
        unsubLocale()
      },
      stopEvent(event: Event) {
        return event.target instanceof Node && header.contains(event.target)
      },
      ignoreMutation(mutation: ViewMutationRecord) {
        if (!(mutation.target instanceof Node)) return false
        return mutation.target === dom || header.contains(mutation.target)
      },
    }
  }
}

const frontmatterNodeViewKey = new PluginKey('frontmatterNodeView')

export const frontmatterNodeViewPlugin = new Plugin({
  key: frontmatterNodeViewKey,
  props: {
    nodeViews: {
      frontmatter: createFrontmatterNodeView(),
    },
  },
})
