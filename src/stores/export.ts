// 导出 store —— 把当前 markdown 文档导出为 PDF / Word / HTML / 图片。
//
// 设计要点:
// 1) **统一导出预览面板**:`openExportPanel()` 直接打开 ExportPreviewPanel
//    (默认选中 PDF),面板内可切换 PDF / Word / HTML / 图片并按格式显示各自
//    可配置项与实时预览:
//    - PDF:纯前端 Display List 分页预览 + 实时调纸张大小 / 页边距 / 字号 / 行距 /
//      页码,确认后由前端直接序列化并 writeFile(三平台一致,不依赖 WebView2 PrintToPdf)。
//    - Word / HTML / 图片:基于 buildExportHtml 实时预览(无分页概念,仅展示各自
//      生效的参数),确认后走系统 saveDialog 选路径与文件名;导出中按钮禁用 + loading,
//      成功自动关闭预览、失败保持打开可重试。
// 2) **saveDialog 按类型锁死 filter**:图片是唯一例外,给 PNG / JPEG 两个 filter
//    (将面板所选格式排第一),用户可在系统保存框里切换格式,最终按扩展名 dispatch。
// 3) **HTML / Word / 图片路径**:均复用 `buildExportHtml`(懒加载 chunk),分别走
//    `writeTextFile` / `docxRenderer`(docx.js) / `imageRenderer`(隐藏 iframe +
//    foreignObject + canvas)。
//
// 不动 currentFilePath / lastSavedContent / fs:watch —— 导出是"产出一份
// 静态文件",不是"切换到那个文件继续编辑",跟保存 / 另存为是不同语义。

import { defineStore } from 'pinia'
import { ref } from 'vue'
import { currentLocale, t } from '@/i18n'
import { save as saveDialog } from '@/tauri/dialog'
import { writeTextFile, writeFile } from '@/tauri/fs'
import { isTauri, convertFileSrc } from '@tauri-apps/api/core'
import { revealItemInDir } from '@tauri-apps/plugin-opener'
import { formatError } from '@/utils/formatError'
import { basenameOfPath } from '@/utils/statusPath'
import { useDocumentStore } from './document'
import { useEditorStore } from './editor'
import { useNotifyStore } from './notify'
import { useImagePreviewStore } from './imagePreview'
import type { buildExportHtml } from '@/lib/export/htmlRenderer'
import type { buildExportDocx } from '@/lib/export/docxRenderer'

// ========== 导出类型 ==========

export type ExportType = 'pdf' | 'docx' | 'html' | 'image'
export type ImageExportFormat = 'png' | 'jpeg'
export type ExportColorScheme = 'auto' | 'light' | 'dark'
export type ImageColorScheme = ExportColorScheme

export interface ExportDocumentOverrides {
  /** 覆盖正文字号（px string，如 '16px'） */
  fontSize?: string
  /** 覆盖行距（如 1.75） */
  lineHeight?: number
  /** HTML 导出配色方案（默认 auto 跟随应用设置） */
  htmlColorScheme?: ExportColorScheme
  /** 图片导出首选格式 */
  imageFormat?: ImageExportFormat
  /** 图片导出画布宽度（px，默认 880） */
  imageWidth?: number
  /** 图片导出水平边距（px） */
  imagePaddingX?: number
  /** 图片导出垂直边距（px） */
  imagePaddingY?: number
  /** 图片导出配色方案（默认 auto 跟随应用主题） */
  imageColorScheme?: ExportColorScheme
}

export interface ExportTypeSpec {
  type: ExportType
  /** 面板 / filter 显示名 */
  label: string
  /** 主扩展名(默认路径后缀) */
  ext: string
  /** saveDialog filter 覆盖的扩展名 */
  exts: string[]
}

/**
 * 支持的导出类型。顺序即面板展示顺序,PDF 排第一(打开预览面板默认选中)。
 *
 * - `pdf`:Display List 分页预览与调参,再由前端直接写出 PDF(三平台一致)。
 * - `image`:默认后缀 png(面板可切 jpeg),saveDialog 给 PNG / JPEG 两个 filter,
 *   按最终扩展名 dispatch。
 */
export const EXPORT_TYPES: ExportTypeSpec[] = [
  { type: 'pdf', label: 'PDF', ext: 'pdf', exts: ['pdf'] },
  { type: 'docx', label: 'Word', ext: 'docx', exts: ['docx'] },
  { type: 'html', label: 'HTML', ext: 'html', exts: ['html', 'htm'] },
  { type: 'image', label: 'Image', ext: 'png', exts: ['png', 'jpg', 'jpeg'] },
]

function specOf(type: ExportType): ExportTypeSpec {
  return EXPORT_TYPES.find(t => t.type === type) ?? EXPORT_TYPES[0]
}

// 懒加载导出渲染:htmlRenderer 顶层静态 import 了 katexCss + fontFaceCss,
// 推迟到首次导出/预览才加载,不让导出 chunk 常驻主 bundle。
let exportHtmlMod: Promise<typeof import('@/lib/export/htmlRenderer')> | null = null
export function loadExportHtml() {
  if (!exportHtmlMod) exportHtmlMod = import('@/lib/export/htmlRenderer')
  return exportHtmlMod
}

// docxRenderer 顶层静态 import docx(20MB 包,实际 tree-shake 后小得多)——
// 同 htmlRenderer 的理由推迟到首次导出才加载,不让主 bundle 常驻。
let exportDocxMod: Promise<typeof import('@/lib/export/docxRenderer')> | null = null
function loadExportDocx() {
  if (!exportDocxMod) exportDocxMod = import('@/lib/export/docxRenderer')
  return exportDocxMod
}

// imageRenderer 纯前端渲染(iframe + foreignObject + canvas),同范式懒加载。
let exportImageMod: Promise<typeof import('@/lib/export/imageRenderer')> | null = null
function loadExportImage() {
  if (!exportImageMod) exportImageMod = import('@/lib/export/imageRenderer')
  return exportImageMod
}

/**
 * 计算默认 save 路径:有 fileName 用它(去掉原扩展名后补目标类型后缀),
 * 无则用 `untitled.<ext>`。补后缀是为了让 saveDialog 默认走对应类型 filter。
 */
function defaultExportPath(fileName: string | null, type: ExportType, imageFormat?: ImageExportFormat): string {
  const base = !fileName
    ? 'untitled'
    : fileName.replace(/\.[^.]+$/, '')
  const ext = type === 'image' && imageFormat === 'jpeg' ? 'jpg' : specOf(type).ext
  return `${base}.${ext}`
}

export const useExportStore = defineStore('export', () => {
  /** 标记导出进行中,UI 可据此 disable 按钮 / 显示 spinner。 */
  const exporting = ref(false)

  // ========== 统一导出预览面板状态 ==========
  const previewOpen = ref(false)
  const selectedType = ref<ExportType>('pdf')
  const previewFileName = ref('')

  /**
   * 主入口。预览面板确认后调用;也可直接程序化调用。
   * @param type 导出类型
   * @param name 覆盖默认文件名(不含扩展名);null 用当前文档名
   * @param overrides 来自预览面板的可选排版/格式覆盖参数
   */
  async function exportDocument(
    type: ExportType = 'pdf',
    name: string | null = null,
    overrides?: ExportDocumentOverrides,
  ): Promise<boolean> {
    const notify = useNotifyStore()
    if (exporting.value) return false
    if (!isTauri()) {
      notify.info(t('export.desktopOnly'))
      return false
    }
    // PDF 走分页预览面板,调参后由 ExportPreviewPanel 自行序列化并 writeFile。
    if (type === 'pdf') {
      openExportPreview('pdf', name)
      return true
    }
    const docStore = useDocumentStore()
    const editorStore = useEditorStore()
    const spec = specOf(type)
    const preferredImageFormat = overrides?.imageFormat ?? 'png'
    // 图片类型给两个 filter,把首选格式排在第一项,用户仍可在系统保存框切换 PNG / JPEG;
    // 其余类型锁死单 filter,面板选什么就存什么。
    const filters = type === 'image'
      ? (preferredImageFormat === 'jpeg'
          ? [
              { name: t('export.types.jpegFilter'), extensions: ['jpg', 'jpeg'] },
              { name: t('export.types.pngFilter'), extensions: ['png'] },
            ]
          : [
              { name: t('export.types.pngFilter'), extensions: ['png'] },
              { name: t('export.types.jpegFilter'), extensions: ['jpg', 'jpeg'] },
            ])
      : [{ name: spec.label, extensions: spec.exts }]
    const effectiveName = name ?? (docStore.isUntitled ? null : docStore.fileName)
    const target = await saveDialog({
      filters,
      defaultPath: defaultExportPath(effectiveName, type, preferredImageFormat),
    })
    if (!target) return false
    const lower = target.toLowerCase()
    const isDocx = lower.endsWith('.docx')
    exporting.value = true
    let succeeded = false
    const opts: Parameters<typeof buildExportHtml>[0] = {
      content: docStore.content,
      fileName: docStore.fileName,
      darkMode: editorStore.darkMode,
      primaryColor: editorStore.primaryColor,
      applyThemeColorToContent: editorStore.themeColorAffectsDoc,
      fontFamily: editorStore.fontFamily,
      fontMono: editorStore.fontMono,
      fontSize: overrides?.fontSize ?? editorStore.fontSize,
      lineHeight: overrides?.lineHeight,
      currentFilePath: docStore.currentFilePath,
      lang: currentLocale.value,
      lightTheme: editorStore.codeLightTheme,
      darkTheme: editorStore.codeDarkTheme,
    }
    try {
      if (type === 'image') {
        await exportToImage(target, opts, overrides)
      }
      else if (isDocx) {
        await exportToDocx(target, opts)
      }
      else {
        await exportToHtml(target, opts, overrides, editorStore.themeMode)
      }
      succeeded = true
    }
    catch (e) {
      console.error('导出失败', e)
      notify.error(t('export.failed', { error: formatError(e) }))
    }
    finally {
      exporting.value = false
    }
    // 成功才弹成功提示 —— 放在 catch 之外,免得 toast 本身抛错被当成"导出失败"。
    if (succeeded) {
      const revealAction = {
        label: t('export.revealInFolder'),
        onClick: () => { void revealItemInDir(target).catch(() => {}) },
      }
      // 图片导出同时提供「打开预览」与「在文件夹中显示」;其它类型提供「在文件夹中显示」。
      const actions = type === 'image'
        ? [{ label: t('export.openPreview'), onClick: () => previewExportedImage(target) }, revealAction]
        : [revealAction]
      notify.success(t('export.succeeded', { path: target }), undefined, actions)
      return true
    }
    return false
  }

  /**
   * 打开统一导出预览面板(文件菜单 / 命令面板 / 快捷键共用)。
   * 点击导出直接进入预览界面,默认选中 PDF。
   */
  function openExportPanel(): void {
    openExportPreview('pdf', null)
  }

  /** 打开导出预览面板并定位到指定格式。 */
  function openExportPreview(type: ExportType = 'pdf', name: string | null = null): void {
    if (exporting.value) return
    if (!isTauri()) {
      useNotifyStore().info(t('export.desktopOnly'))
      return
    }
    const docStore = useDocumentStore()
    const raw = name ?? (docStore.isUntitled ? '' : docStore.fileName)
    previewFileName.value = !raw ? '' : raw.replace(/\.[^.]+$/, '')
    selectedType.value = type
    previewOpen.value = true
  }

  function selectExportType(type: ExportType): void {
    if (exporting.value) return
    selectedType.value = type
  }

  function closeExportPreview(): void {
    // 导出中不允许关(避免绕过 loading 态 / 状态竞争)。
    if (exporting.value) return
    previewOpen.value = false
  }

  /**
   * HTML 导出:buildExportHtml + writeTextFile
   * 失败抛错由 exportDocument 外层 catch + Toast 兜底。
   */
  async function exportToHtml(
    target: string,
    opts: Parameters<typeof buildExportHtml>[0],
    overrides?: ExportDocumentOverrides,
    appThemeMode: 'system' | 'light' | 'dark' = 'system',
  ): Promise<void> {
    const { buildExportHtml } = await loadExportHtml()
    const scheme = overrides?.htmlColorScheme ?? 'auto'
    let forceColorScheme: 'light' | 'dark' | undefined
    let darkMode = false
    if (scheme === 'light' || scheme === 'dark') {
      forceColorScheme = scheme
      darkMode = scheme === 'dark'
    } else if (appThemeMode === 'light' || appThemeMode === 'dark') {
      forceColorScheme = appThemeMode
      darkMode = appThemeMode === 'dark'
    }
    // scheme === 'auto' 且应用设置为 system 时不传 forceColorScheme，导出 HTML 自适应浏览器系统主题
    const { html } = await buildExportHtml({ ...opts, darkMode, forceColorScheme })
    await writeTextFile(target, html)
  }

  /**
   * DOCX 导出:buildExportDocx(复用 htmlRenderer + docx.js htmlToContent)
   * → writeFile 写二进制。图片 / SVG 由 docxRenderer 走 inlineAssets 自包含。
   * 失败抛错由 exportDocument 外层 catch + Toast 兜底。
   */
  async function exportToDocx(target: string, opts: Parameters<typeof buildExportDocx>[0]): Promise<void> {
    const { buildExportDocx } = await loadExportDocx()
    const { bytes } = await buildExportDocx(opts)
    await writeFile(target, bytes)
  }

  /**
   * 图片导出:buildExportHtml(inlineAssets 自包含)+ 前端 renderExportImage
   * (隐藏 iframe 原生渲染 + foreignObject + canvas)→ writeFile 写二进制。
   * 跨平台、异步、不卡 UI;样式与编辑器同源。配色按 imageColorScheme(默认跟随
   * app darkMode)强制(forceColorScheme)。格式按 saveDialog 选中路径扩展名
   * dispatch(jpg/jpeg → jpeg,其余 png);路径没带图片扩展名时补首选扩展名。
   */
  async function exportToImage(
    target: string,
    opts: Parameters<typeof buildExportHtml>[0],
    overrides?: ExportDocumentOverrides,
  ): Promise<void> {
    const scheme = overrides?.imageColorScheme ?? 'auto'
    const forceColorScheme: 'light' | 'dark' = scheme === 'auto'
      ? (opts.darkMode ? 'dark' : 'light')
      : scheme
    const imageWidth = overrides?.imageWidth
    const { buildExportHtml } = await loadExportHtml()
    const { html } = await buildExportHtml({
      ...opts,
      darkMode: forceColorScheme === 'dark',
      inlineAssets: true,
      forceColorScheme,
      maxWidth: imageWidth,
      paddingX: overrides?.imagePaddingX,
      paddingY: overrides?.imagePaddingY,
      wrapCodeBlocks: true,
    })
    const lower = target.toLowerCase()
    const preferredFormat = overrides?.imageFormat ?? 'png'
    const format: ImageExportFormat = lower.endsWith('.jpg') || lower.endsWith('.jpeg')
      ? 'jpeg'
      : (lower.endsWith('.png') ? 'png' : preferredFormat)
    const fallbackExt = format === 'jpeg' ? '.jpg' : '.png'
    const outputPath = /\.(png|jpe?g)$/.test(lower) ? target : `${target}${fallbackExt}`
    const { renderExportImage } = await loadExportImage()
    const bytes = await renderExportImage({ html, format, width: imageWidth })
    await writeFile(outputPath, bytes)
  }

  /** 图片导出成功提示的「打开预览」动作:复用全局 lightbox(文件树 / 资产面板同一套)。 */
  function previewExportedImage(absPath: string): void {
    useImagePreviewStore().open(
      [{ url: convertFileSrc(absPath), name: basenameOfPath(absPath), absPath }],
      0,
    )
  }

  return {
    exporting,
    selectedType,
    previewOpen,
    previewFileName,
    openExportPanel,
    openExportPreview,
    closeExportPreview,
    selectExportType,
    exportDocument,
  }
})
