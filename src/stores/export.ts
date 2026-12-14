// 导出 store —— 把当前 markdown 文档导出为 PDF / Word / HTML / 图片。
//
// 设计要点:
// 1) **内置导出面板优先**:`openExportPanel()` 打开 ExportPanel,让用户先选类型
//    (PDF / Word / HTML / 图片,打开时不默认选中任何项),确认后才进入对应路径:
//    - PDF:关闭导出面板、打开 PdfPreviewPanel(纯前端 Display List 分页预览 +
//      实时调页边距 / 字号 / 行距 / 页码,确认后由前端直接序列化并 writeFile,
//      三平台一致,不依赖 WebView2 PrintToPdf)。
//    - Word / HTML / 图片:走系统 saveDialog 选路径与文件名;确认导出时面板保持
//      打开,成功才自动关;导出中按钮禁用 + loading。
//    面板关闭语义:**只有「取消」能关**(点空白 / Esc 不关,防误触)。
// 2) **saveDialog 按类型锁死 filter**:图片是唯一例外,给 PNG / JPEG 两个 filter,
//    用户可在系统保存框里切换格式,最终按扩展名 dispatch。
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
 * 支持的导出类型。顺序即面板展示顺序,PDF 排第一(打开面板时不默认选中)。
 *
 * - `pdf`:选中确认后打开 PdfPreviewPanel 分页预览与调参,再由前端 Display List
 *   直接写出 PDF(三平台一致)。实现见 docs/architecture/export.md。
 * - `image`:默认后缀 png,saveDialog 给 PNG / JPEG 两个 filter,按最终扩展名 dispatch。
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

// 懒加载导出渲染:htmlRenderer 顶层静态 import 了 katexCss + fontFaceCss,二者
// 各自 import.meta.glob(?inline, eager) 把 base64 字体(20 katex woff2 + 24 内嵌等宽字体 woff2)
// 烘进模块。若 eager 走静态 import,这 ~845KB 常驻主 bundle —— 即使用户从不导出。
// 推迟到首次导出才加载(用户点导出时多一次 chunk fetch,可接受,与 katex 懒加载同范式)。
// type 只用 `Parameters<typeof buildExportHtml>[0]`,import type 在运行时擦除不拉模块。
let exportHtmlMod: Promise<typeof import('@/lib/export/htmlRenderer')> | null = null
function loadExportHtml() {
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
function defaultExportPath(fileName: string | null, type: ExportType): string {
  const base = !fileName
    ? 'untitled'
    : fileName.replace(/\.[^.]+$/, '')
  return `${base}.${specOf(type).ext}`
}

export const useExportStore = defineStore('export', () => {
  /** 标记导出进行中,UI 可据此 disable 按钮 / 显示 spinner。 */
  const exporting = ref(false)

  // ========== 内置导出面板状态 ==========
  const panelOpen = ref(false)
  /** 当前选中的导出类型(打开面板时为 null,不默认选中)。 */
  const selectedType = ref<ExportType | null>(null)
  /** PDF 预览面板开关 + 默认导出文件名。 */
  const previewOpen = ref(false)
  const previewFileName = ref('')

  /**
   * 主入口。面板确认后调用;也可直接程序化调用。
   * @param type 导出类型
   * @param name 覆盖默认文件名(不含扩展名);null 用当前文档名
   */
  async function exportDocument(type: ExportType = 'pdf', name: string | null = null): Promise<boolean> {
    const notify = useNotifyStore()
    if (exporting.value) return false
    if (!isTauri()) {
      notify.info(t('export.desktopOnly'))
      return false
    }
    // PDF 走分页预览面板,调参后由 PdfPreviewPanel 自行序列化并 writeFile。
    if (type === 'pdf') {
      openPdfPreview(name)
      return true
    }
    const docStore = useDocumentStore()
    const editorStore = useEditorStore()
    const spec = specOf(type)
    // 图片类型给两个 filter,用户可在系统保存框切换 PNG / JPEG(需求:最后一步
    // 可改文件类型);其余类型锁死单 filter,面板选什么就存什么。
    const filters = type === 'image'
      ? [
          { name: t('export.types.pngFilter'), extensions: ['png'] },
          { name: t('export.types.jpegFilter'), extensions: ['jpg', 'jpeg'] },
        ]
      : [{ name: spec.label, extensions: spec.exts }]
    const effectiveName = name ?? (docStore.isUntitled ? null : docStore.fileName)
    const target = await saveDialog({
      filters,
      defaultPath: defaultExportPath(effectiveName, type),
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
      fontSize: editorStore.fontSize,
      currentFilePath: docStore.currentFilePath,
      lang: currentLocale.value,
      lightTheme: editorStore.codeLightTheme,
      darkTheme: editorStore.codeDarkTheme,
    }
    try {
      if (type === 'image') await exportToImage(target, opts)
      else if (isDocx) await exportToDocx(target, opts)
      else await exportToHtml(target, opts)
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

  /** 打开内置导出面板(文件菜单 / 命令面板 / 快捷键共用)。 */
  function openExportPanel(): void {
    if (exporting.value) return
    if (!isTauri()) {
      useNotifyStore().info(t('export.desktopOnly'))
      return
    }
    selectedType.value = null
    panelOpen.value = true
  }

  function closeExportPanel(): void {
    // 导出中不允许关(避免绕过 loading 态 / 状态竞争)。
    if (exporting.value) return
    panelOpen.value = false
  }

  function selectExportType(type: ExportType): void {
    selectedType.value = type
  }

  /** 打开 PDF 预览面板(导出面板确认 / 程序化调用共用)。 */
  function openPdfPreview(name: string | null = null): void {
    const docStore = useDocumentStore()
    const raw = name ?? (docStore.isUntitled ? '' : docStore.fileName)
    previewFileName.value = !raw ? '' : raw.replace(/\.[^.]+$/, '')
    previewOpen.value = true
  }

  function closePdfPreview(): void {
    previewOpen.value = false
  }

  /**
   * 面板确认:按所选类型导出 / 打开预览。
   *
   * **面板此时不关**:系统保存框与导出过程都在面板背后进行,失败还能改选项
   * 重试;导出成功(exportDocument 返回 true)才关。PDF 预览是「换面板」而非
   * 导出,保持原有交接语义(关导出面板、开预览面板)。
   */
  async function confirmExportPanel(): Promise<void> {
    const type = selectedType.value
    if (!type) return
    if (type === 'pdf') {
      panelOpen.value = false
      openPdfPreview()
      return
    }
    const ok = await exportDocument(type)
    if (ok) panelOpen.value = false
  }

  /**
   * HTML 导出:buildExportHtml + writeTextFile
   * 失败抛错由 exportDocument 外层 catch + Toast 兜底。
   */
  async function exportToHtml(target: string, opts: Parameters<typeof buildExportHtml>[0]): Promise<void> {
    const { buildExportHtml } = await loadExportHtml()
    const { html } = await buildExportHtml(opts)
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
   * 跨平台、异步、不卡 UI;样式与编辑器同源。配色按 app darkMode 强制
   * (forceColorScheme)。格式按 saveDialog 选中路径扩展名 dispatch(jpg/jpeg →
   * jpeg,其余 png);路径没带图片扩展名时补 .png。见 imageRenderer.ts。
   * 失败抛错由 exportDocument 外层 catch + Toast 兜底。
   */
  async function exportToImage(target: string, opts: Parameters<typeof buildExportHtml>[0]): Promise<void> {
    const { buildExportHtml } = await loadExportHtml()
    const { html } = await buildExportHtml({
      ...opts,
      inlineAssets: true,
      forceColorScheme: opts.darkMode ? 'dark' : 'light',
    })
    const lower = target.toLowerCase()
    const format = lower.endsWith('.jpg') || lower.endsWith('.jpeg') ? 'jpeg' : 'png'
    const outputPath = /\.(png|jpe?g)$/.test(lower) ? target : `${target}.png`
    const { renderExportImage } = await loadExportImage()
    const bytes = await renderExportImage({ html, format })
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
    panelOpen,
    selectedType,
    previewOpen,
    previewFileName,
    openPdfPreview,
    closePdfPreview,
    openExportPanel,
    closeExportPanel,
    selectExportType,
    confirmExportPanel,
    exportDocument,
  }
})
