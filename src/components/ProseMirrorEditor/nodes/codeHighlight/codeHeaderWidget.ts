import { writeClipboardText } from '@/utils/clipboard'
import { checkSvg, chevronDownSvg, copySvg, ellipsisSvg, wrapTextSvg, listOrderedSvg } from '@/components/icons/widgetIcons'
import { createLangPicker } from '../codeLangPicker'
import { animateBlockFold } from '../foldAnimation'
import { t } from '@/i18n'
import { formatFoldMeta } from './codeThemeColors'

/** 全局同一时刻只允许展开一个代码块 `⋯` 菜单。 */
let closeActiveMoreMenu: (() => void) | null = null

export function dismissActiveMoreMenu(): void {
  if (closeActiveMoreMenu) {
    const close = closeActiveMoreMenu
    closeActiveMoreMenu = null
    close()
  }
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

async function writeToClipboard(text: string, btn: HTMLElement): Promise<void> {
  const ok = await writeClipboardText(text)
  const wasHtml = btn.innerHTML
  if (ok) {
    btn.innerHTML = checkSvg(12)
    btn.classList.add('velo-copy-flash-ok')
  }
  setTimeout(() => {
    btn.innerHTML = wasHtml
    btn.classList.remove('velo-copy-flash-ok')
  }, 1200)
}

export function makeHeaderDom(
  pos: number,
  lang: string,
  getCode: () => string,
  isFolded: boolean,
  toggleFold: () => void,
  isWrapped: boolean,
  toggleWrap: () => void,
  hasLineNumbers: boolean,
  toggleLineNumbers: () => void,
  setLang: (lang: string) => void,
  focusCode: () => void,
  renderPreview: (el: HTMLElement, code: string) => void,
  hideFoldBtn: boolean = false,
): HTMLElement {
  const wrap = document.createElement('div')
  wrap.className = 'velo-code-header-widget'
  wrap.contentEditable = 'false'
  wrap.setAttribute('data-pos', String(pos))
  wrap.setAttribute('data-lang', lang)
  wrap.setAttribute('data-fold-state', isFolded ? 'collapsed' : 'expanded')
  if (isFolded && !hideFoldBtn) {
    wrap.title = t('editor.fold.clickToExpand')
  }

  let foldBtn: HTMLButtonElement | null = null
  let onFoldStateChanged: ((collapsed: boolean) => void) | null = null
  let activeFoldAnim: Animation | null = null

  function isCurrentlyCollapsed(): boolean {
    return wrap.getAttribute('data-fold-state') === 'collapsed'
      || Boolean(wrap.nextElementSibling?.classList.contains('velo-folded'))
  }

  function cancelActiveFoldAnim(): void {
    if (activeFoldAnim) {
      activeFoldAnim.cancel()
      activeFoldAnim = null
    }
  }

  const initialCode = getCode()
  const foldSummary = document.createElement('div')
  foldSummary.className = 'velo-code-fold-summary'
  foldSummary.contentEditable = 'false'

  const previewSpan = document.createElement('span')
  previewSpan.className = 'velo-code-fold-preview'
  renderPreview(previewSpan, initialCode)

  const infoSpan = document.createElement('span')
  infoSpan.className = 'velo-code-fold-info'
  infoSpan.textContent = formatFoldMeta(lang, initialCode)

  foldSummary.appendChild(previewSpan)
  foldSummary.appendChild(infoSpan)

  function triggerFoldToggle(): void {
    dismissActiveMoreMenu()
    cancelActiveFoldAnim()

    const wasCollapsed = isCurrentlyCollapsed()
    const nextCollapsed = !wasCollapsed
    const pre = wrap.nextElementSibling instanceof HTMLElement
      && wrap.nextElementSibling.tagName === 'PRE'
      ? wrap.nextElementSibling
      : null

    const beforeHeight = wasCollapsed
      ? wrap.getBoundingClientRect().height
      : (pre ? pre.getBoundingClientRect().height : 0)

    if (nextCollapsed) {
      const liveCode = getCode()
      renderPreview(previewSpan, liveCode)
      infoSpan.textContent = formatFoldMeta(lang, liveCode)
    }

    // widget key 不含折叠状态，手动翻转属性以触发 chevron 旋转过渡。
    wrap.setAttribute('data-fold-state', nextCollapsed ? 'collapsed' : 'expanded')
    if (foldBtn) {
      foldBtn.title = nextCollapsed ? t('editor.code.expand') : t('editor.code.fold')
      foldBtn.setAttribute('aria-label', foldBtn.title)
    }
    wrap.title = nextCollapsed ? t('editor.fold.clickToExpand') : ''
    onFoldStateChanged?.(nextCollapsed)
    toggleFold()

    const animateTarget = nextCollapsed ? wrap : pre
    const anim = animateBlockFold(animateTarget, beforeHeight, nextCollapsed)
    if (!anim) return
    activeFoldAnim = anim
    const cleanup = () => {
      if (activeFoldAnim === anim) activeFoldAnim = null
    }
    anim.onfinish = cleanup
    anim.oncancel = cleanup
  }

  if (!hideFoldBtn) {
    foldBtn = document.createElement('button')
    foldBtn.type = 'button'
    foldBtn.tabIndex = -1
    foldBtn.className = 'velo-icon-btn velo-code-fold-btn'
    foldBtn.title = isFolded ? t('editor.code.expand') : t('editor.code.fold')
    foldBtn.setAttribute('aria-label', foldBtn.title)
    foldBtn.contentEditable = 'false'
    foldBtn.innerHTML = chevronDownSvg(14)
    foldBtn.addEventListener('mousedown', (e) => {
      e.preventDefault()
      e.stopPropagation()
    })
    foldBtn.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      triggerFoldToggle()
    })
    wrap.appendChild(foldBtn)
  }

  wrap.addEventListener('mousedown', (e) => {
    if (hideFoldBtn || !isCurrentlyCollapsed()) return
    e.preventDefault()
    e.stopPropagation()
  })
  wrap.addEventListener('click', (e) => {
    if (hideFoldBtn || !isCurrentlyCollapsed()) return
    e.preventDefault()
    e.stopPropagation()
    triggerFoldToggle()
  })

  wrap.appendChild(foldSummary)

  const capsule = document.createElement('div')
  capsule.className = 'velo-code-capsule'
  capsule.contentEditable = 'false'

  let langDropdownOpen = false
  let moreMenu: HTMLDivElement | null = null

  function syncMenuOpenAttr(): void {
    if (langDropdownOpen || moreMenu) {
      wrap.setAttribute('data-menu-open', 'true')
    } else {
      wrap.removeAttribute('data-menu-open')
    }
  }

  const langPicker = createLangPicker({
    lang,
    readOnly: isFolded,
    onBeforeOpen: () => dismissActiveMoreMenu(),
    onOpenChange: (open) => {
      langDropdownOpen = open
      syncMenuOpenAttr()
    },
    onCommit: setLang,
    onFocusCode: focusCode,
  })

  onFoldStateChanged = (collapsed: boolean) => {
    langPicker.setReadOnly(collapsed)
  }

  capsule.appendChild(langPicker.dom)

  const sep = document.createElement('span')
  sep.className = 'velo-code-capsule-sep'
  sep.setAttribute('aria-hidden', 'true')
  capsule.appendChild(sep)

  const copyBtn = document.createElement('button')
  copyBtn.type = 'button'
  copyBtn.tabIndex = -1
  copyBtn.className = 'velo-icon-btn velo-code-copy-btn'
  copyBtn.setAttribute('data-testid', 'code-copy-btn')
  copyBtn.title = t('editor.code.copy')
  copyBtn.setAttribute('aria-label', copyBtn.title)
  copyBtn.contentEditable = 'false'
  copyBtn.innerHTML = copySvg(12)
  copyBtn.addEventListener('mousedown', (e) => {
    e.preventDefault()
    e.stopPropagation()
  })
  copyBtn.addEventListener('click', async (e) => {
    e.preventDefault()
    e.stopPropagation()
    const code = getCode()
    await writeToClipboard(code, copyBtn)
  })
  capsule.appendChild(copyBtn)

  const moreBtn = document.createElement('button')
  moreBtn.type = 'button'
  moreBtn.tabIndex = -1
  moreBtn.className = 'velo-icon-btn velo-code-more-btn'
  moreBtn.setAttribute('data-testid', 'code-more-btn')
  moreBtn.title = t('editor.code.moreOptions')
  moreBtn.setAttribute('aria-label', moreBtn.title)
  moreBtn.setAttribute('aria-haspopup', 'menu')
  moreBtn.setAttribute('aria-expanded', 'false')
  moreBtn.contentEditable = 'false'
  moreBtn.innerHTML = ellipsisSvg(14)

  function onOutsideMoreMenuMouseDown(e: MouseEvent): void {
    const target = e.target as Node | null
    if (!target) return
    if (moreMenu?.contains(target) || moreBtn.contains(target)) return
    hideMoreMenu()
  }

  function onMoreMenuKeyDown(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      e.preventDefault()
      hideMoreMenu()
    }
  }

  function onMoreMenuViewportChange(): void {
    hideMoreMenu()
  }

  function hideMoreMenu(): void {
    if (!moreMenu) return
    moreMenu.remove()
    moreMenu = null
    moreBtn.setAttribute('aria-expanded', 'false')
    syncMenuOpenAttr()
    document.removeEventListener('mousedown', onOutsideMoreMenuMouseDown, true)
    document.removeEventListener('keydown', onMoreMenuKeyDown, true)
    window.removeEventListener('scroll', onMoreMenuViewportChange, true)
    window.removeEventListener('resize', onMoreMenuViewportChange)
    if (closeActiveMoreMenu === hideMoreMenu) {
      closeActiveMoreMenu = null
    }
  }

  function makeMoreMenuItem(
    className: string,
    testId: string,
    iconHtml: string,
    label: string,
    checked: boolean,
    onSelect: () => void,
  ): HTMLButtonElement {
    const item = document.createElement('button')
    item.type = 'button'
    item.role = 'menuitemcheckbox'
    item.className = `velo-code-more-item ${className}`
    item.setAttribute('data-testid', testId)
    item.setAttribute('aria-checked', String(checked))
    item.innerHTML =
      `<span class="velo-code-more-item-icon">${iconHtml}</span>`
      + `<span class="velo-code-more-item-label">${escapeHtml(label)}</span>`
      + `<span class="velo-code-more-item-check">${checked ? checkSvg(13) : ''}</span>`
    item.addEventListener('mousedown', (e) => {
      e.preventDefault()
      e.stopPropagation()
    })
    item.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      hideMoreMenu()
      onSelect()
    })
    return item
  }

  function showMoreMenu(): void {
    langPicker.close()
    dismissActiveMoreMenu()
    const menu = document.createElement('div')
    menu.className = 'velo-code-more-menu'
    menu.setAttribute('role', 'menu')

    menu.appendChild(makeMoreMenuItem(
      'velo-code-wrap-btn',
      'code-wrap-btn',
      wrapTextSvg(14),
      t('editor.code.wrap'),
      isWrapped,
      toggleWrap,
    ))
    menu.appendChild(makeMoreMenuItem(
      'velo-code-line-btn',
      'code-line-btn',
      listOrderedSvg(14),
      t('editor.code.showLineNumbers'),
      hasLineNumbers,
      toggleLineNumbers,
    ))

    document.body.appendChild(menu)
    moreMenu = menu
    moreBtn.setAttribute('aria-expanded', 'true')
    syncMenuOpenAttr()
    closeActiveMoreMenu = hideMoreMenu

    const btnRect = moreBtn.getBoundingClientRect()
    const menuRect = menu.getBoundingClientRect()
    const menuW = menuRect.width || 168
    const menuH = menuRect.height || 80
    const left = Math.max(8, Math.min(btnRect.right - menuW, window.innerWidth - menuW - 8))
    const spaceBelow = window.innerHeight - btnRect.bottom - 8
    const top = spaceBelow >= menuH + 6 || btnRect.top < menuH + 14
      ? btnRect.bottom + 6
      : Math.max(8, btnRect.top - menuH - 6)
    menu.style.top = `${top}px`
    menu.style.left = `${left}px`

    document.addEventListener('mousedown', onOutsideMoreMenuMouseDown, true)
    document.addEventListener('keydown', onMoreMenuKeyDown, true)
    window.addEventListener('scroll', onMoreMenuViewportChange, true)
    window.addEventListener('resize', onMoreMenuViewportChange)
  }

  moreBtn.addEventListener('mousedown', (e) => {
    e.preventDefault()
    e.stopPropagation()
  })
  moreBtn.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    if (moreMenu) {
      hideMoreMenu()
    } else {
      showMoreMenu()
    }
  })
  capsule.appendChild(moreBtn)

  wrap.appendChild(capsule)

  return wrap
}
