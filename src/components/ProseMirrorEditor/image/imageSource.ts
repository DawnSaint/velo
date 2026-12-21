// 图片源码编辑态用的 parse / serialize 纯函数。
// 实现已收口至 Layer 0 `@/lib/markdown/imageSource`，供编辑器与导出管线共享。

export {
  parseImageSource,
  serializeImageSource,
  parseHtmlImageSource,
  serializeHtmlImageSource,
} from '@/lib/markdown/imageSource'
