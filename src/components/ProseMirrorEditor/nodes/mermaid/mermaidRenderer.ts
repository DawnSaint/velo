import { useImagePreviewStore } from '@/stores/imagePreview'
import { t } from '@/i18n'

// pele 懒加载：首屏 doc 不含 mermaid 时不加载 chunk。
let peleMod: typeof import('pele') | null = null
let pelePromise: Promise<typeof import('pele')> | null = null

function getPele(): Promise<typeof import('pele')> {
  if (peleMod) return Promise.resolve(peleMod)
  if (!pelePromise) {
    pelePromise = import('pele').then((m) => {
      peleMod = m
      return m
    })
  }
  return pelePromise
}

let nextId = 1
export function uid(): string {
  return `mermaid-${nextId++}`
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;')
}

export interface RenderOutcome {
  svg: string
  error: string | null
}

export interface CachedSvg {
  svg: string
  height: number
}

export async function renderMermaid(code: string, id: string): Promise<RenderOutcome> {
  const trimmed = code.trim()
  if (!trimmed) return { svg: '', error: null }

  const pele = await getPele()
  try {
    const { svg } = pele.render(trimmed, { idPrefix: id })
    return { svg, error: null }
  }
  catch (e: unknown) {
    if (e instanceof pele.PeleError) {
      return { svg: '', error: e.message || 'Render error' }
    }
    const msg = (e instanceof Error ? e.message : String(e)) || 'Render error'
    return { svg: '', error: msg }
  }
}

export function openMermaidPreview(svgArea: HTMLElement): boolean {
  const svg = svgArea.querySelector('svg')
  if (!(svg instanceof SVGElement)) return false
  try {
    const computed = getComputedStyle(svg)
    const markup = serializeStandaloneSvg(svg, computed)
    const { width, height } = getSvgDimensions(svg)
    useImagePreviewStore().openSvg({ markup, width, height }, t('editor.mermaid.diagramLabel'))
    return true
  }
  catch {
    return false
  }
}

/** 把当前 SVG 序列化为自包含 SVG 源码(CSS 变量已内联)。 */
export function mermaidStandaloneSvg(svgArea: HTMLElement): string {
  const svg = svgArea.querySelector('svg')
  if (!(svg instanceof SVGElement)) {
    throw new Error(t('editor.mermaid.notRendered'))
  }
  return serializeStandaloneSvg(svg, getComputedStyle(svg))
}

/** 当前图表 → 2× PNG Blob。CSS 变量内联 + 铺底色，避免脱离编辑器 DOM 后掉色。 */
export async function mermaidPngBlob(svgArea: HTMLElement, scale = 2): Promise<Blob> {
  const svg = svgArea.querySelector('svg')
  if (!(svg instanceof SVGElement)) {
    throw new Error(t('editor.mermaid.notRendered'))
  }
  const computed = getComputedStyle(svg)
  const standaloneSvg = serializeStandaloneSvg(svg, computed)
  const dimensions = getSvgDimensions(svg)
  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil(dimensions.width * scale)
  canvas.height = Math.ceil(dimensions.height * scale)
  const context = canvas.getContext('2d')
  if (!context) throw new Error(t('editor.mermaid.canvasError'))

  const background = computed.getPropertyValue('--pele-bg').trim()
  if (background) {
    context.fillStyle = background
    context.fillRect(0, 0, canvas.width, canvas.height)
  }

  const objectUrl = URL.createObjectURL(
    new Blob([standaloneSvg], { type: 'image/svg+xml' }),
  )
  try {
    const image = new Image()
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve()
      image.onerror = () => reject(new Error(t('editor.mermaid.readImageError')))
      image.src = objectUrl
    })
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((result) => {
        if (result) resolve(result)
        else reject(new Error(t('editor.mermaid.pngError')))
      }, 'image/png')
    })
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

export async function copyMermaidAsImage(svgArea: HTMLElement): Promise<void> {
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
    throw new Error(t('editor.mermaid.clipboardImageUnsupported'))
  }
  const blob = await mermaidPngBlob(svgArea)
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
}

function serializeStandaloneSvg(svg: SVGElement, computed: CSSStyleDeclaration): string {
  const variables = new Map<string, string>()
  for (let i = 0; i < computed.length; i++) {
    const name = computed.item(i)
    if (name.startsWith('--')) variables.set(name, computed.getPropertyValue(name).trim())
  }
  let markup = new XMLSerializer().serializeToString(svg)
  markup = markup.replace(
    /var\((--[\w-]+)(?:,\s*([^)]*))?\)/g,
    (match, name: string, fallback?: string) => {
      return variables.get(name) || fallback?.trim() || match
    },
  )
  if (!markup.includes('xmlns=')) {
    markup = markup.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ')
  }
  return markup
}

function getSvgDimensions(svg: SVGElement): { width: number; height: number } {
  const viewBox = svg.getAttribute('viewBox')?.trim().split(/\s+/).map(Number)
  if (viewBox && viewBox.length === 4 && viewBox[2] > 0 && viewBox[3] > 0) {
    return { width: viewBox[2], height: viewBox[3] }
  }
  const width = Number.parseFloat(svg.getAttribute('width') ?? '')
  const height = Number.parseFloat(svg.getAttribute('height') ?? '')
  if (width > 0 && height > 0) return { width, height }
  const rect = svg.getBoundingClientRect()
  if (rect.width > 0 && rect.height > 0) return { width: rect.width, height: rect.height }
  throw new Error(t('editor.mermaid.dimensionError'))
}

export function renderPlaceholder(dom: HTMLElement): void {
  dom.innerHTML = ''
  const el = document.createElement('div')
  el.className = 'mermaid-placeholder'
  el.textContent = t('editor.mermaid.emptyContent')
  dom.appendChild(el)
}

export function renderLoader(dom: HTMLElement): void {
  dom.innerHTML = ''
  const el = document.createElement('div')
  el.className = 'mermaid-loading'
  el.textContent = t('editor.mermaid.rendering')
  dom.appendChild(el)
}

export function renderError(dom: HTMLElement, msg: string): void {
  dom.innerHTML = ''
  const el = document.createElement('div')
  el.className = 'mermaid-error'
  el.innerHTML = `<span class="mermaid-error-icon">!</span>
    <span class="mermaid-error-msg">${escapeHtml(msg)}</span>`
  dom.appendChild(el)
}

export function renderSvg(dom: HTMLElement, svg: string): void {
  dom.innerHTML = svg
  const svgEl = dom.querySelector('svg')
  if (svgEl) {
    svgEl.style.height = 'auto'
    // 缓存命中重建时跳过 fade-in，避免展开/收起等操作看起来像重绘。
    svgEl.style.animation = 'none'
  }
}
