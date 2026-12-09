import { createPinia } from 'pinia'
import { createApp } from 'vue'
import App from './App.vue'

import './styles/index.scss'
import './styles/tailwind.css'
import { mark } from '@/utils/perf'
import { vVeloScroll } from './directives/veloScroll'

// 入口脚本第一行 —— 整条首屏指标链路的起点
mark('script-start')

// 全局兜底：阻止任何未被业务层拦截的 <a href> 触发 Tauri WebView 原生导航替换整个应用窗口。
// 保留带 download 属性的临时下载链接（dev web 端浏览器下载降级用）。
document.addEventListener('click', (e) => {
  if (e.defaultPrevented) return
  const target = e.target as Element | null
  const anchor = target?.closest?.('a[href]')
  if (anchor && !anchor.hasAttribute('download')) {
    e.preventDefault()
  }
})

const app = createApp(App)
app.use(createPinia())
app.directive('velo-scroll', vVeloScroll)
app.mount('#app')
