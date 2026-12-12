// 图片与矢量图表预览 lightbox 的全局状态 —— 文件树 / 资产面板 / Mermaid 节点共用一个预览浮层。
// UI 在 ImagePreviewLightbox.vue(App.vue 挂载,Teleport to body),
// 业务侧只调 open(list, index) 或 openSvg(svg, name),不直接碰 DOM。

import { ref } from 'vue'
import { defineStore } from 'pinia'
import { t } from '@/i18n'

export interface PreviewSvg {
  /** 自包含 SVG 源码(CSS 变量已内联) */
  markup: string
  /** 内在宽度(px,来自 viewBox / width) */
  width: number
  /** 内在高度(px,来自 viewBox / height) */
  height: number
  /** 图表容器底色(如 pele 的 --pele-bg),避免暗房背景下透明图撞色 */
  background?: string
}

export interface PreviewImage {
  /** 展示 URL:本地走 convertFileSrc,外链原样(内联 SVG 预览时为 '') */
  url: string
  /** 展示名(basename 或截断 URL) */
  name: string
  /** 磁盘绝对路径;外链 / 内联 SVG 为 null(复制图片 / reveal / stat 据此显隐) */
  absPath: string | null
  /** 内联矢量 SVG 预览(如 Mermaid 图表);提供时直接渲染矢量 SVG 而非 <img> */
  svg?: PreviewSvg
}

export const useImagePreviewStore = defineStore('imagePreview', () => {
  const images = ref<PreviewImage[]>([])
  const index = ref(0)
  const isOpen = ref(false)

  function open(list: PreviewImage[], startIndex = 0) {
    if (list.length === 0) return
    images.value = list
    index.value = Math.min(Math.max(0, startIndex), list.length - 1)
    isOpen.value = true
  }

  function openSvg(svg: PreviewSvg, name = t('shell.lightbox.defaultSvgName')) {
    if (!svg.markup || svg.width <= 0 || svg.height <= 0) return
    images.value = [{ url: '', name, absPath: null, svg }]
    index.value = 0
    isOpen.value = true
  }

  function close() {
    isOpen.value = false
  }

  /** 前后导航,循环 wrap */
  function step(delta: number) {
    const n = images.value.length
    if (n > 1) index.value = (index.value + delta + n) % n
  }

  return { images, index, isOpen, open, openSvg, close, step }
})