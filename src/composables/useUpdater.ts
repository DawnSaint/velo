// 应用自动更新
//
// 封装 Tauri Updater plugin 的 check / download / install / relaunch 全流程,
// 提供 reactive 状态供设置页 UI 消费。
//
// 设计取舍:
// - **自动检查 + 后台下载**:启动后自动检查一次,有更新则后台静默下载(不打断编辑),
//   下载完成后 Toast 提示用户去设置页安装(不自动安装,安装重启由用户确认)。
//   整条自动链路受「设置 > 系统 > 自动更新」开关控制(systemStore.autoUpdateEnabled)。
// - **下载进度**:downloadAndInstall 的 onEvent 回调更新 progress 状态,UI 渲染进度条。
// - **relaunch**:安装完成后调 process.relaunch 退出并重启;Windows NSIS 安装器
//   在 install() 返回前完成文件替换,relaunch 直接启动新版本。
// - **错误处理**:网络失败 / 签名验证失败等非致命错误只 toast,不阻塞应用。
//   静默检查(silent)时网络错误完全不弹 toast —— 中国大陆直连 GitHub 不稳定,
//   启动时弹一个红色错误 toast 会打扰用户;手动检查时弹 toast 给用户反馈。
// - **超时**:check 请求 15s 超时,避免直连 GitHub 网络差时用户等一个无限超时。
// - **Rust checkUpdate 判定版本**:check 阶段直接走 tauri-plugin-updater 的 check(),
//   请求 Release 资产通道的 latest.json(不受 REST API 未认证 60 次/小时/IP 限流,
//   共享出口 IP 不会 403;tauri-plugin-updater 2.11+ 已启用 reqwest system-proxy 读取系统代理)。
//   禁止用前端 fetch 请求 github.com/.../releases/.../latest.json —— GitHub Release
//   302 跳转链(github.com → objects.githubusercontent.com)无 Access-Control-Allow-Origin,
//   生产环境被 WebView CORS 拦截、dev 环境 Vite proxy 透传 302 后同样跨域失败(TypeError: Failed to fetch)。
//   check() 返回的 Update 句柄在模块级缓存,供 App.vue 后台下载与设置页手动安装跨调用方复用。
// - **release notes 来源**:中文模式展示用户手写的 docs/RELEASE_NOTES.md(中文、
//   面向用户),英文模式展示 release-please 生成的 CHANGELOG.md(英文,并去掉行尾 git link)。
//   fetch GitHub raw 拿到对应文件全文后正则提取目标版本段落;
//   raw 在国内网络间歇失败,降级 jsdelivr 按版本 tag 镜像(tag 内容 immutable,
//   无分支缓存陈旧问题);均失败时再按需请求 GitHub REST API 降级回 release.body。

import { ref, readonly } from 'vue'
import { check as checkUpdate, type DownloadEvent } from '@tauri-apps/plugin-updater'
import { relaunch } from '@tauri-apps/plugin-process'
import { isTauri } from '@tauri-apps/api/core'
import { currentLocale, t, interpolateSegments } from '@/i18n'
import { useNotifyStore, type ToastSegment } from '@/stores/notify'
import { useSystemStore } from '@/stores/system'

type UpdateStatus = 'idle' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'installing' | 'up-to-date' | 'error'

const status = ref<UpdateStatus>('idle')
const updateInfo = ref<{ version: string; body?: string; date?: string } | null>(null)
const downloadProgress = ref(0)
const downloadSpeed = ref('') // 人类可读的下载速度，如 "1.2 MB/s"
const errorMsg = ref('')
// 全局只检查一次:App.vue 启动时调 checkForUpdate(true),设置页手动检查调 checkForUpdate(false)。
// 已检查过且无更新时不重复弹 Toast。
let autoChecked = false
// 模块级缓存 Update 句柄：check() / download() 后持有，跨 App.vue(后台下载) 与 SystemGroup.vue(立即安装) 共享
let pendingUpdate: Awaited<ReturnType<typeof checkUpdate>> = null

/** 网络类错误特征匹配 —— 覆盖 Rust reqwest 与前端 fetch / AbortController 超时 */
function isNetworkError(e: unknown): boolean {
  const msg = String(e).toLowerCase()
  return (
    msg.includes('error sending request')
    || msg.includes('network')
    || msg.includes('timeout')
    || msg.includes('timed out')
    || msg.includes('connect')
    || msg.includes('failed to fetch')
    || msg.includes('load failed')
    || msg.includes('aborted')
  )
}

/** GitHub API releases/latest,不重定向,返回 tag_name/body/published_at。
 *  未认证限流 60 次/小时/IP,仅在 RELEASE_NOTES.md 均不可达时按需降级读取。 */
const RELEASES_API = 'https://api.github.com/repos/DawnSaint/velo/releases/latest'

/** dev 环境用 Vite proxy 避免 WebView2 跨域/CSP/混合内容拦截 */
const RELEASES_API_DEV = '/github-api/repos/DawnSaint/velo/releases/latest'

/** 仓库 master 分支 raw 前缀 */
const GITHUB_RAW_BASE = 'https://raw.githubusercontent.com/DawnSaint/velo/master'

/** dev 环境用 Vite proxy(raw.githubusercontent.com 也受 CSP 跨域拦截) */
const GITHUB_RAW_BASE_DEV = '/github-raw/DawnSaint/velo/master'

const RELEASE_NOTES_PATH = 'docs/RELEASE_NOTES.md'
const CHANGELOG_PATH = 'CHANGELOG.md'

interface GithubRelease {
  tag_name: string
  body?: string
  published_at?: string
}

/** best-effort fetch GitHub API,供 release notes / 日期降级;失败由调用方 catch */
async function fetchLatestRelease(timeoutMs: number): Promise<GithubRelease | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const url = import.meta.env.DEV ? RELEASES_API_DEV : RELEASES_API
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/vnd.github+json' },
    })
    if (!res.ok) return null
    return await res.json() as GithubRelease
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 从 RELEASE_NOTES.md 全文中提取目标版本对应的段落。
 *
 * 文件结构:每个版本以 `## [X.Y.Z]` 开头,直到下一个 `## [` 或文件结束。
 * 提取出的段落保留 markdown 原文(### Added / - 等),由 UI 端渲染。
 * 找不到对应版本时返回 null,调用方降级到 release.body。
 */
function extractReleaseNotesSection(markdown: string, version: string): string | null {
  // 匹配 `## [X.Y.Z]` 形式的版本标题(方括号内为版本号)
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const startRe = new RegExp(`^## \\[${escaped}\\][^\\n]*$`, 'm')
  const startMatch = markdown.match(startRe)
  if (!startMatch) return null

  const startIdx = (startMatch.index ?? 0) + startMatch[0].length
  // 从版本标题之后查找下一个 `## [` 开头的行(下一个版本)
  const rest = markdown.slice(startIdx)
  const nextMatch = rest.match(/^## \[\d/m)
  const endIdx = nextMatch?.index ?? rest.length
  return rest.slice(0, endIdx).trim() || null
}

/** 去掉 CHANGELOG.md 条目尾部的 GitHub commit / issue 链接（如 ` ([abc1234](https://...))`） */
function stripChangelogGitLinks(markdown: string): string {
  return markdown
    .replace(/[ \t]*,[ \t]*closes[ \t]+\[#\d+\]\(https?:\/\/[^)]+\)(?=[ \t]*$)/gim, '')
    .replace(/[ \t]+\(\[(?:[0-9a-f]{7,}|#\d+)\]\(https?:\/\/[^)]+\)\)(?=[ \t]*$)/gim, '')
    .replace(/[ \t]+\(\[#\d+\]\(https?:\/\/[^)]+\)\)(?=[ \t]*$)/gim, '')
}

/**
 * fetch 更新日志并提取目标版本段落：
 * - 中文模式拉取 docs/RELEASE_NOTES.md
 * - 英文模式拉取 CHANGELOG.md 并移除条目尾部的 git link
 * raw 间歇失败时降级 jsdelivr 版本 tag 镜像;都失败(网络 / 解析不到对应版本)
 * 返回 null,调用方降级到 release.body。
 */
async function fetchReleaseNotes(version: string, timeoutMs: number, locale: string): Promise<string | null> {
  const isZh = locale === 'zh-CN'
  const filePath = isZh ? RELEASE_NOTES_PATH : CHANGELOG_PATH
  const urls = import.meta.env.DEV
    ? [`${GITHUB_RAW_BASE_DEV}/${filePath}`, `/github-jsdelivr/gh/DawnSaint/velo@v${version}/${filePath}`]
    : [`${GITHUB_RAW_BASE}/${filePath}`, `https://cdn.jsdelivr.net/gh/DawnSaint/velo@v${version}/${filePath}`]
  for (const url of urls) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const res = await fetch(url, { signal: controller.signal })
      if (!res.ok) continue
      const text = await res.text()
      const section = extractReleaseNotesSection(text, version)
      if (!section) return null
      return isZh ? section : stripChangelogGitLinks(section)
    } catch {
      continue
    } finally {
      clearTimeout(timer)
    }
  }
  return null
}

export function useUpdater() {
  const notify = useNotifyStore()
  const systemStore = useSystemStore()

  async function checkForUpdate(silent = false): Promise<void> {
    if (!isTauri()) return
    if (status.value === 'checking' || status.value === 'downloading' || status.value === 'installing') return

    status.value = 'checking'
    errorMsg.value = ''

    try {
      if (pendingUpdate) {
        pendingUpdate.close().catch(() => {})
        pendingUpdate = null
      }
      // Rust 端请求 latest.json 并完成 semver 与平台匹配,无 WebView CORS / CSP 限制
      const update = await checkUpdate({ timeout: 15_000 })
      if (!update) {
        updateInfo.value = null
        if (!silent) {
          notify.info(t('updater.upToDate'))
          status.value = 'idle'
        } else {
          status.value = 'up-to-date'
        }
        return
      }
      pendingUpdate = update
      const version = update.version.replace(/^v/, '')
      const locale = currentLocale.value
      // 中文模式拉取 docs/RELEASE_NOTES.md，英文模式拉取 CHANGELOG.md（去尾部 git link）；
      // 均失败时再按需请求 GitHub Release API 降级回 release.body,日常无更新时不消耗 API 限额。
      const notes = await fetchReleaseNotes(version, 15_000, locale)
      const release = (!notes || !update.date)
        ? await fetchLatestRelease(15_000).catch(() => null)
        : null
      const fallbackBody = release?.body
        ? (locale === 'zh-CN' ? release.body : stripChangelogGitLinks(release.body))
        : undefined
      status.value = 'available'
      updateInfo.value = {
        version,
        body: notes ?? fallbackBody ?? (update.body || undefined),
        date: update.date ?? release?.published_at,
      }
      // silent(自动链路)时不弹「发现新版本」toast —— autoCheck 会接着后台下载,
      // 下载开始/完成的提示由 autoCheck 统一发出,避免 toast 重复。
    } catch (e) {
      errorMsg.value = String(e)
      // 静默检查时网络错误不弹 toast(中国大陆直连 GitHub 不稳定,启动弹红 toast 打扰用户);
      // 非网络错误(如签名配置错)仍弹 toast,因为这是开发者需要知道的问题。
      if (!silent) {
        if (isNetworkError(e)) {
          notify.warning(t('updater.networkError'))
        } else {
          notify.error(t('updater.checkFailed', { error: String(e) }))
        }
        status.value = 'idle'
      } else {
        status.value = 'error'
      }
    }
  }

  /** 下载更新。返回是否成功到达 'downloaded' 状态(自动链路据此决定是否发完成提示)。 */
  async function startDownload(silent = false): Promise<boolean> {
    if (!isTauri()) return false
    if (status.value !== 'available') return false

    status.value = 'downloading'
    downloadProgress.value = 0
    errorMsg.value = ''

    try {
      // 优先复用 checkForUpdate 已持有的 Update 句柄;重试等为空的场景兜底重拉一次
      const update = pendingUpdate ?? await checkUpdate({ timeout: 15_000 })
      if (!update) {
        status.value = 'up-to-date'
        if (!silent) notify.info(t('updater.upToDate'))
        return false
      }

      pendingUpdate = update

      let totalBytes = 0
      let downloadedBytes = 0
      let lastSpeedUpdate = Date.now()
      let lastDownloadedBytes = 0

      await update.download((event: DownloadEvent) => {
        switch (event.event) {
          case 'Started':
            totalBytes = event.data.contentLength ?? 0
            break
          case 'Progress': {
            downloadedBytes += event.data.chunkLength
            if (totalBytes > 0) {
              downloadProgress.value = Math.round((downloadedBytes / totalBytes) * 100)
            }
            // 每 500ms 更新一次下载速度显示
            const now = Date.now()
            if (now - lastSpeedUpdate >= 500) {
              const elapsed = (now - lastSpeedUpdate) / 1000
              const bytesPerSec = (downloadedBytes - lastDownloadedBytes) / elapsed
              downloadSpeed.value = formatSpeed(bytesPerSec)
              lastSpeedUpdate = now
              lastDownloadedBytes = downloadedBytes
            }
            break
          }
          case 'Finished':
            downloadProgress.value = 100
            downloadSpeed.value = ''
            break
        }
      })

      // 下载完成，进入 'downloaded' 状态，等用户选择立即安装或稍后
      status.value = 'downloaded'
      return true
    } catch (e) {
      // 下载失败释放旧句柄，下次重试重新走 checkUpdate 获取干净句柄
      if (pendingUpdate) {
        pendingUpdate.close().catch(() => {})
        pendingUpdate = null
      }
      // 下载失败后重置为 'available'：卡片保持展示、按钮恢复可点击，方便用户重试
      status.value = 'available'
      downloadProgress.value = 0
      downloadSpeed.value = ''
      errorMsg.value = String(e)
      // 自动链路失败不弹 toast(与静默检查同策略:大陆直连 GitHub 不稳定,
      // 启动阶段弹红色错误打扰用户),只记日志;设置页卡片仍展示可手动重试。
      if (silent) {
        console.warn('[updater] 后台下载失败', e)
      } else if (isNetworkError(e)) {
        notify.warning(t('updater.downloadNetworkError'))
      } else {
        notify.error(t('updater.downloadFailed', { error: String(e) }))
      }
      return false
    }
  }

  async function installNow(): Promise<void> {
    if (!isTauri()) return
    if (status.value !== 'downloaded' || !pendingUpdate) return

    status.value = 'installing'
    try {
      // Windows NSIS: install() 启动安装器完成文件替换;
      // macOS: 需要用户手动拖到 Applications(下载的是 .tar.gz,install 只解压)。
      // 统一调 relaunch,Windows 直接重启;macOS 若未完成安装会退出但不重启(已知限制)。
      await pendingUpdate.install()
      await relaunch()
    } catch (e) {
      status.value = 'error'
      errorMsg.value = String(e)
      notify.error(t('updater.installFailed', { error: String(e) }))
    }
  }

  /** 稍后更新：关闭下载完成卡片，保留已下载文件到 temp 目录，下次启动或下次检查时自动清理 */
  function dismissUpdate() {
    if (pendingUpdate) {
      pendingUpdate.close().catch(() => {})
      pendingUpdate = null
    }
    status.value = 'idle'
    downloadProgress.value = 0
    downloadSpeed.value = ''
  }

  function formatSpeed(bytesPerSec: number): string {
    if (bytesPerSec <= 0) return ''
    if (bytesPerSec < 1024) return `${bytesPerSec.toFixed(0)} B/s`
    if (bytesPerSec < 1024 * 1024) return `${(bytesPerSec / 1024).toFixed(1)} KB/s`
    return `${(bytesPerSec / 1024 / 1024).toFixed(1)} MB/s`
  }

  /** 启动时自动更新(仅一次)。App.vue onMounted 调用。
   *  受「设置 > 系统 > 自动更新」开关控制:关闭时跳过整条链路(检查也不做)。
   *  开启时:静默检查 → 有新版后台静默下载 → Toast 提示去设置页安装(不自动安装重启)。 */
  async function autoCheck(onOpenSystemSettings?: () => void): Promise<void> {
    if (autoChecked) return
    autoChecked = true
    if (!systemStore.autoUpdateEnabled) return
    await checkForUpdate(true)
    if (status.value !== 'available' || !updateInfo.value) return
    if (onOpenSystemSettings) {
      notify.info(
        interpolateSegments<ToastSegment>(
          t('updater.downloadingBgWithProgress', { version: updateInfo.value.version }),
          { progress: { label: t('updater.viewProgress'), onClick: onOpenSystemSettings } },
        ),
        8000,
      )
    } else {
      notify.info(t('updater.downloadingBg', { version: updateInfo.value.version }), 8000)
    }
    const downloaded = await startDownload(true)
    if (downloaded && updateInfo.value) {
      const settingsPath = t('updater.settingsSystemPath')
      const settingsLink: ToastSegment = onOpenSystemSettings
        ? { label: settingsPath, onClick: onOpenSystemSettings }
        : settingsPath
      notify.success(
        interpolateSegments<ToastSegment>(
          t('updater.readyToInstall', { version: updateInfo.value.version }),
          {
            settings: settingsLink,
            install: { label: t('updater.installNow'), onClick: () => { void installNow() } },
          },
        ),
        8000,
      )
    }
  }

  return {
    status: readonly(status),
    updateInfo: readonly(updateInfo),
    downloadProgress: readonly(downloadProgress),
    downloadSpeed: readonly(downloadSpeed),
    errorMsg: readonly(errorMsg),
    checkForUpdate,
    startDownload,
    installNow,
    dismissUpdate,
    autoCheck,
  }
}
