<div align="center">
  <img src="src/assets/Velo.png" alt="Velo Logo" width="88" />
  <h1>Velo</h1>
  <p><strong>轻量纯粹的 Markdown 编辑器</strong></p>

  <p>
    <a href="https://github.com/DawnSaint/velo/releases/latest"><img src="https://img.shields.io/github/v/release/DawnSaint/velo?style=flat-square&color=2563eb&label=Release" alt="Latest Release" /></a>
    <img src="https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-475569?style=flat-square" alt="Platform" />
    <img src="https://img.shields.io/badge/Built%20with-Tauri%202%20%2B%20Vue%203-0f766e?style=flat-square" alt="Tech Stack" />
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-f59e0b?style=flat-square" alt="License: MIT" /></a>
  </p>

  <p>
    <a href="#功能介绍">功能介绍</a> ·
    <a href="#下载安装">下载安装</a> ·
    <a href="docs/RELEASE_NOTES.md">更新日志</a>
  </p>
</div>

---

**Velo** 是一款基于 **Tauri 2 + Vue 3** 开发的跨平台本地 Markdown 编辑器，提供流畅的「所见即所得」写作体验。

## 功能介绍

- **Live Preview 所见即所得 + 源代码模式**：即时渲染，兼顾直观阅读与精准控制，完整支持 GFM、数学公式、Mermaid 图表、主题代码高亮、脚注等语法。
- **辅助写作与大文档优化**：支持深浅色切换、自定义字体、全局缩放、沉浸式写作模式、CJK 写作增强、一键格式化等功能；针对大文档深入优化，万行长文依然跟手。
- **极速检索**：Rust 驱动的目录扫描与全文搜索/替换，极致性能体验。
- **本地快照 × Git 历史合一**：自动生成本地时间线快照，融合 Git 提交记录展示历史变更。
- **可靠守护**：内置异常退出崩溃恢复、外部文件变更自动同步与失效图片引用检测。
- **PDF 实时分页预览**：导出 PDF 支持调整纸张尺寸、页边距、字号、行距，实现毫秒级实时预览。
- **多格式一键直出**：支持导出 PDF、Word、HTML 以及图片。

---

## 下载安装

前往 [**GitHub Releases**](https://github.com/DawnSaint/velo/releases/latest) 下载最新版本：

| 平台                        | 安装包                        | 说明              |
| ------------------------- | -------------------------- | --------------- |
| **Windows** (x64)         | `Velo_x.x.x_x64-setup.exe` | Windows 10 / 11 |
| **macOS** (Apple Silicon) | `Velo_x.x.x_aarch64.dmg`   | macOS 11+       |
| **macOS** (Intel)         | `Velo_x.x.x_x64.dmg`       | macOS 11+       |
| **Linux** (x64)           | `velo_x.x.x_amd64.deb`     | Ubuntu 22.04+ 等 |

<details>
<summary>首次安装系统安全提示处理</summary>

- **macOS**：若首次打开提示「无法验证开发者」，请前往 **系统设置 → 隐私与安全性**，点击 **「仍要打开」**。
- **Windows**：若首次运行触发 SmartScreen 提示，点击 **「更多信息」 → 「仍要运行」** 即可。

</details>

---



## License

[MIT](./LICENSE) © 2026 DawnSaint
