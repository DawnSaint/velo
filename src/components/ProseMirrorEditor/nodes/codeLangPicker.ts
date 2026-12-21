// 代码块与 Mermaid 悬浮胶囊共用的语言输入框 + 下拉选择器。
//
// 设计要点:
// - 内嵌自适应宽度 input（CSS inline-grid `.velo-code-lang-sizer`），图标实时跟随输入值；
// - 下拉面板 `.velo-lang-dropdown` 挂 body（fixed 定位 + 浮动滚动条），避免被祖先 overflow 裁切；
// - mousedown + click 均 stopPropagation，防止冒泡到外层卡片 onCardClick 抢走焦点。

import { attachVeloScroll, detachVeloScroll } from '@/directives/veloScroll'
import { LANG_OPTIONS } from '@/lib/codeHighlight/codeBlockLangs'
import { langIconSvg } from '@/lib/codeHighlight/langIcons'
import { t } from '@/i18n'

export interface LangPickerOptions {
  lang: string
  readOnly?: boolean
  onBeforeOpen?: () => void
  onOpenChange?: (open: boolean) => void
  onCommit: (lang: string) => void
  onFocusCode: () => void
}

export interface LangPickerHandle {
  dom: HTMLDivElement
  input: HTMLInputElement
  setReadOnly: (readOnly: boolean) => void
  close: () => void
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function getFiltered(value: string): string[] {
  const q = value.toLowerCase().trim()
  if (!q) return [...LANG_OPTIONS]
  return LANG_OPTIONS.filter((l) => {
    if (l === '') return q === 'plain' || q === 'text' || q === 'plaintext'
    return l.toLowerCase().includes(q)
  })
}

function highlightMatch(text: string, query: string): string {
  const q = query.toLowerCase().trim()
  if (!q) return escapeHtml(text)
  const idx = text.toLowerCase().indexOf(q)
  if (idx < 0) return escapeHtml(text)
  return (
    escapeHtml(text.slice(0, idx))
    + `<b class="velo-lang-match">${escapeHtml(text.slice(idx, idx + q.length))}</b>`
    + escapeHtml(text.slice(idx + q.length))
  )
}

export function createLangPicker(opts: LangPickerOptions): LangPickerHandle {
  const { lang, onBeforeOpen, onOpenChange, onCommit, onFocusCode } = opts
  const initialReadOnly = Boolean(opts.readOnly)

  const langWrap = document.createElement('div')
  langWrap.className = 'velo-code-lang-input-wrap'
  langWrap.contentEditable = 'false'

  const iconSpan = document.createElement('span')
  iconSpan.className = 'velo-code-lang-icon'
  iconSpan.innerHTML = langIconSvg(lang, 14)

  const langSizer = document.createElement('span')
  langSizer.className = 'velo-code-lang-sizer'

  const langInput = document.createElement('input')
  langInput.type = 'text'
  langInput.className = 'velo-code-lang-input'
  langInput.value = lang
  langInput.placeholder = 'plain text'
  langInput.spellcheck = false
  langInput.readOnly = initialReadOnly
  if (initialReadOnly) langInput.tabIndex = -1
  langInput.setAttribute('aria-label', t('editor.code.languageAria'))
  langInput.contentEditable = 'false'

  function syncLangSizer(): void {
    langSizer.dataset.value = langInput.value || langInput.placeholder
  }
  syncLangSizer()

  let dropdown: HTMLDivElement | null = null
  let committed = false
  let highlightIndex = -1

  function updateIcon(value: string): void {
    iconSpan.innerHTML = langIconSvg(value, 14)
  }

  function updateDropdownPosition(): void {
    if (!dropdown || !langInput.isConnected) return
    const rect = langWrap.getBoundingClientRect()
    const dropdownWidth = 192
    const dropdownMaxH = 240
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - dropdownWidth - 8))
    const spaceBelow = window.innerHeight - rect.bottom - 8
    const top = spaceBelow >= Math.min(dropdownMaxH, 160) || rect.top < 180
      ? rect.bottom + 6
      : Math.max(8, rect.top - Math.min(dropdown.offsetHeight || dropdownMaxH, dropdownMaxH) - 6)
    dropdown.style.top = `${top}px`
    dropdown.style.left = `${left}px`
  }

  function renderDropdownItems(): void {
    if (!dropdown) return
    const value = langInput.value
    const filtered = getFiltered(value)
    if (filtered.length === 0) {
      dropdown.style.display = 'none'
      return
    }
    dropdown.style.display = ''
    dropdown.querySelectorAll('.velo-lang-dropdown-item').forEach((n) => n.remove())

    for (let i = 0; i < filtered.length; i++) {
      const l = filtered[i]
      const item = document.createElement('div')
      item.className = 'velo-lang-dropdown-item'
      if (i === highlightIndex) item.classList.add('highlighted')
      const displayText = l || 'plain text'
      item.innerHTML = `<span class="velo-lang-icon">${langIconSvg(l, 16)}</span><span>${highlightMatch(displayText, value)}</span>`
      item.addEventListener('mousedown', (e) => { e.preventDefault() })
      item.addEventListener('click', () => { commitLang(l) })
      dropdown.appendChild(item)
    }
  }

  function scrollHighlightIntoView(): void {
    if (!dropdown) return
    const items = dropdown.querySelectorAll('.velo-lang-dropdown-item')
    const el = items[highlightIndex] as HTMLElement | undefined
    if (el) el.scrollIntoView({ block: 'nearest' })
  }

  function showDropdown(): void {
    onBeforeOpen?.()
    if (dropdown) {
      updateDropdownPosition()
      renderDropdownItems()
      onOpenChange?.(true)
      return
    }
    dropdown = document.createElement('div')
    dropdown.className = 'velo-lang-dropdown'
    document.body.appendChild(dropdown)
    attachVeloScroll(dropdown)
    renderDropdownItems()
    updateDropdownPosition()
    onOpenChange?.(true)
    window.addEventListener('scroll', updateDropdownPosition, { capture: true, passive: true })
    window.addEventListener('resize', updateDropdownPosition)
  }

  function hideDropdown(): void {
    if (!dropdown) return
    detachVeloScroll(dropdown)
    dropdown.remove()
    dropdown = null
    highlightIndex = -1
    onOpenChange?.(false)
    window.removeEventListener('scroll', updateDropdownPosition, { capture: true } as EventListenerOptions)
    window.removeEventListener('resize', updateDropdownPosition)
  }

  function commitInputValue(): void {
    if (committed) return
    commitLang(langInput.value.trim())
  }

  function commitLang(value: string): void {
    if (committed) return
    committed = true
    langInput.value = value
    syncLangSizer()
    updateIcon(value)
    hideDropdown()
    if (value !== lang) {
      onCommit(value)
    }
  }

  langWrap.addEventListener('mousedown', (e) => {
    e.stopPropagation()
  })
  langWrap.addEventListener('click', (e) => {
    e.stopPropagation()
  })
  langInput.addEventListener('input', () => {
    committed = false
    syncLangSizer()
    updateIcon(langInput.value)
    highlightIndex = -1
    if (dropdown) {
      renderDropdownItems()
      updateDropdownPosition()
    } else {
      showDropdown()
    }
  })
  langInput.addEventListener('focus', () => {
    if (langInput.readOnly) return
    committed = false
    showDropdown()
  })
  langInput.addEventListener('blur', () => {
    setTimeout(() => {
      if (document.activeElement === langInput) return
      hideDropdown()
      if (committed) return
      if (langInput.value.trim() === lang) return
      commitInputValue()
    }, 150)
  })
  langInput.addEventListener('keydown', (e) => {
    e.stopPropagation()
    if (e.key === 'Escape') {
      e.preventDefault()
      langInput.value = lang
      syncLangSizer()
      updateIcon(lang)
      hideDropdown()
      langInput.blur()
      return
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      if (highlightIndex >= 0) {
        const filtered = getFiltered(langInput.value)
        if (highlightIndex < filtered.length) {
          commitLang(filtered[highlightIndex])
          onFocusCode()
          return
        }
      }
      commitInputValue()
      onFocusCode()
      return
    }
    if (e.key === 'Tab') {
      e.preventDefault()
      commitInputValue()
      onFocusCode()
      return
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const filtered = getFiltered(langInput.value)
      if (filtered.length === 0) return
      if (e.key === 'ArrowDown') {
        highlightIndex = highlightIndex < filtered.length - 1 ? highlightIndex + 1 : 0
      } else {
        highlightIndex = highlightIndex > 0 ? highlightIndex - 1 : filtered.length - 1
      }
      renderDropdownItems()
      scrollHighlightIntoView()
    }
  })

  langSizer.appendChild(langInput)
  langWrap.appendChild(iconSpan)
  langWrap.appendChild(langSizer)

  return {
    dom: langWrap,
    input: langInput,
    setReadOnly(ro: boolean) {
      langInput.readOnly = ro
      if (ro) {
        langInput.tabIndex = -1
        hideDropdown()
        if (document.activeElement === langInput) langInput.blur()
      } else {
        langInput.removeAttribute('tabindex')
      }
    },
    close: hideDropdown,
  }
}
