import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import {
  buildFontStack,
  getDefaultFontKeys,
  isFontAvailableOnPlatform,
} from '@/utils/fontStacks'
import {
  useEditorStore,
  normalizeActivityBarOrder,
  clampZoomLevel,
  clampSidebarWidth,
  ZOOM_LEVEL_MIN,
  ZOOM_LEVEL_MAX,
  ZOOM_LEVEL_DEFAULT,
  SIDEBAR_WIDTH_MIN,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_DEFAULT,
} from '../editor'

describe('editor store 默认值', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('fontSize 默认 16px', () => {
    const store = useEditorStore()
    expect(store.fontSize).toBe('16px')
  })

  it('primaryColor 默认 Velo 蓝', () => {
    const store = useEditorStore()
    expect(store.primaryColor).toBe('#1F71D9')
  })

  it('fontFamily 默认包含 CJK fallback', () => {
    const store = useEditorStore()
    // fontFamily 是 computed，由 buildFontStack(latin, cjk, mono) 派生
    // CJK system stack 同时包含 PingFang SC 和 Microsoft YaHei 做跨平台 fallback
    expect(store.fontFamily).toContain('PingFang SC')
    expect(store.fontFamily).toContain('Microsoft YaHei')
  })

  it('latinFont / cjkFont / monoFont 默认按平台', () => {
    const store = useEditorStore()
    const defaults = getDefaultFontKeys()
    expect(store.latinFont).toBe(defaults.latin)
    expect(store.cjkFont).toBe(defaults.cjk)
    expect(store.monoFont).toBe(defaults.mono)
  })

  it('Linux 平台默认使用系统西文字体与内嵌中文/等宽字体，并过滤 Windows 专属中文字体', () => {
    expect(getDefaultFontKeys('linux')).toEqual({
      latin: 'ubuntu',
      cjk: 'sourcehans',
      mono: 'jetbrains',
    })
    expect(isFontAvailableOnPlatform('cjk', 'sourcehans', 'linux')).toBe(true)
    expect(isFontAvailableOnPlatform('cjk', 'songti', 'linux')).toBe(true)
    expect(isFontAvailableOnPlatform('cjk', 'yahei', 'linux')).toBe(false)
    expect(isFontAvailableOnPlatform('cjk', 'kaiti', 'linux')).toBe(false)
    expect(isFontAvailableOnPlatform('latin', 'googlesans', 'linux')).toBe(true)
    expect(isFontAvailableOnPlatform('latin', 'ubuntu', 'linux')).toBe(true)
    expect(isFontAvailableOnPlatform('latin', 'cambria', 'linux')).toBe(false)
  })

  it('buildFontStack 剥离西文栈中的 system-ui / -apple-system / generic，防止切换英文字体截胡中文', () => {
    for (const latin of ['googlesans', 'sfpro', 'system', 'ubuntu', 'notoserif', 'georgia']) {
      const { sans } = buildFontStack(latin, 'songti', 'jetbrains')
      const cjkIdx = sans.indexOf('"Songti SC"')
      expect(cjkIdx).toBeGreaterThan(0)
      const latinFamilies = sans.slice(0, cjkIdx).split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
      for (const banned of ['system-ui', '-apple-system', 'blinkmacsystemfont', 'sans-serif', 'serif']) {
        expect(latinFamilies).not.toContain(banned)
      }
      // 宋体栈包含 Linux 常见衬线中文字体
      expect(sans).toContain('Noto Serif CJK SC')
    }
  })

  it('macOS 支持宋体与楷体，且 Windows 宋体/楷体栈包含 size-adjust 别名', () => {
    expect(isFontAvailableOnPlatform('cjk', 'songti', 'macos')).toBe(true)
    expect(isFontAvailableOnPlatform('cjk', 'kaiti', 'macos')).toBe(true)

    const { sans: songtiSans } = buildFontStack('cambria', 'songti', 'consolas')
    expect(songtiSans.indexOf('"Velo SimSun"')).toBeGreaterThan(-1)
    expect(songtiSans.indexOf('"Velo SimSun"')).toBeLessThan(songtiSans.indexOf('"SimSun"'))

    const { sans: kaitiSans } = buildFontStack('cambria', 'kaiti', 'consolas')
    expect(kaitiSans.indexOf('"Velo KaiTi"')).toBeGreaterThan(-1)
    expect(kaitiSans.indexOf('"Velo KaiTi"')).toBeLessThan(kaitiSans.indexOf('"KaiTi"'))
  })

  it('buildFontStack 支持 sys:<Family> 系统字体 key 且全平台可用', () => {
    expect(isFontAvailableOnPlatform('cjk', 'sys:LXGW WenKai', 'linux')).toBe(true)
    expect(isFontAvailableOnPlatform('latin', 'sys:Arial', 'windows')).toBe(true)
    expect(isFontAvailableOnPlatform('mono', 'sys:Sarasa Mono SC', 'macos')).toBe(true)

    const { sans, mono } = buildFontStack('sys:Arial', 'sys:LXGW WenKai', 'sys:Sarasa Mono SC')
    expect(sans).toContain('"Arial"')
    expect(sans).toContain('"LXGW WenKai"')
    expect(sans).toContain('"PingFang SC"') // 保留 CJK system 兜底
    expect(mono).toContain('"Sarasa Mono SC"')
    expect(mono).toContain('"LXGW WenKai"')
    expect(mono).toContain('ui-monospace')
  })

  it('fontMono 默认是等宽字体栈且拼接了 CJK 字体 fallback', () => {
    const store = useEditorStore()
    expect(store.fontMono).toContain('ui-monospace')
    const expectedCjkName = /Mac/.test(navigator.userAgent) ? 'PingFang SC' : 'Microsoft YaHei'
    expect(store.fontMono).toContain(expectedCjkName)
  })

  it('themeMode 默认 system', () => {
    const store = useEditorStore()
    expect(store.themeMode).toBe('system')
  })

  it('shellLayout 默认 island，并支持 hydrate / snapshot', () => {
    const store = useEditorStore()
    expect(store.shellLayout).toBe('island')

    store.hydrateSettings({
      fontSize: '16px',
      primaryColor: '#1F71D9',
      shellLayout: 'zen',
    })
    expect(store.shellLayout).toBe('zen')
    expect(store.snapshotSettings().shellLayout).toBe('zen')

    // 非法值跳过，不破坏当前值
    store.hydrateSettings({
      fontSize: '16px',
      primaryColor: '#1F71D9',
      shellLayout: 'invalid' as unknown as 'island',
    })
    expect(store.shellLayout).toBe('zen')
  })

  it('locale 支持桥接切换与 hydrate / snapshot，非法值静默跳过', () => {
    const store = useEditorStore()
    store.locale = 'en-US'
    expect(store.locale).toBe('en-US')
    expect(store.snapshotSettings().locale).toBe('en-US')

    store.hydrateSettings({
      fontSize: '16px',
      primaryColor: '#1F71D9',
      locale: 'system',
    })
    expect(store.locale).toBe('system')
    expect(store.snapshotSettings().locale).toBe('system')

    store.hydrateSettings({
      fontSize: '16px',
      primaryColor: '#1F71D9',
      locale: 'fr-FR' as unknown as 'system',
    })
    expect(store.locale).toBe('system')
  })

  it('darkMode computed：themeMode=light 时 false，themeMode=dark 时 true', () => {
    const store = useEditorStore()
    store.themeMode = 'light'
    expect(store.darkMode).toBe(false)
    store.themeMode = 'dark'
    expect(store.darkMode).toBe(true)
  })

  it('darkMode computed：themeMode=system 时跟随 systemDarkMode', () => {
    const store = useEditorStore()
    store.themeMode = 'system'
    store.systemDarkMode = false
    expect(store.darkMode).toBe(false)
    store.systemDarkMode = true
    expect(store.darkMode).toBe(true)
  })

  it('zoomLevel 默认 1.0(v0.7.12)', () => {
    const store = useEditorStore()
    expect(store.zoomLevel).toBe(1.0)
  })
})

describe('editor store 侧栏导航排序', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('默认顺序 files/outline/search/assets/history', () => {
    const store = useEditorStore()
    expect(store.activityBarOrder).toEqual(['files', 'outline', 'search', 'assets', 'history'])
  })

  it('reorder before: 把 from 移到 to 之前', () => {
    const store = useEditorStore()
    store.reorderActivityBar('outline', 'files', 'before')
    expect(store.activityBarOrder).toEqual(['outline', 'files', 'search', 'assets', 'history'])
  })

  it('reorder after: 把 from 移到 to 之后(跨项)', () => {
    const store = useEditorStore()
    store.reorderActivityBar('files', 'search', 'after')
    expect(store.activityBarOrder).toEqual(['outline', 'search', 'files', 'assets', 'history'])
  })

  it('reorder from===to 为 no-op', () => {
    const store = useEditorStore()
    store.reorderActivityBar('files', 'files', 'before')
    expect(store.activityBarOrder).toEqual(['files', 'outline', 'search', 'assets', 'history'])
  })

  it('reorder 拒绝非可重排项(settings 不参与排序)', () => {
    const store = useEditorStore()
    store.reorderActivityBar('settings', 'files', 'before')
    store.reorderActivityBar('files', 'settings', 'after')
    expect(store.activityBarOrder).toEqual(['files', 'outline', 'search', 'assets', 'history'])
  })

  it('hydrateSettings 走 normalizeActivityBarOrder 写入 store', () => {
    const store = useEditorStore()
    store.hydrateSettings({
      fontSize: '16px',
      primaryColor: '#1F71D9',
      activityBarOrder: ['search', 'bogus' as any],
    })
    expect(store.activityBarOrder).toEqual(['search', 'files', 'outline', 'assets', 'history'])
  })
})

describe('normalizeActivityBarOrder 防御性归一化', () => {
  it('过滤未知项 + 按默认序补齐缺失项', () => {
    const order = normalizeActivityBarOrder(['search', 'unknown', 'files'])
    expect(order).toEqual(['search', 'files', 'outline', 'assets', 'history'])
  })

  it('dedupe order 重复项', () => {
    const order = normalizeActivityBarOrder(['files', 'files', 'search'])
    expect(order).toEqual(['files', 'search', 'outline', 'assets', 'history'])
  })

  it('undefined 输入回退默认', () => {
    const order = normalizeActivityBarOrder(undefined)
    expect(order).toEqual(['files', 'outline', 'search', 'assets', 'history'])
  })

  it('空数组 order 补齐全部默认项', () => {
    const order = normalizeActivityBarOrder([])
    expect(order).toEqual(['files', 'outline', 'search', 'assets', 'history'])
  })

  it('非数组输入回退默认', () => {
    const order = normalizeActivityBarOrder('files')
    expect(order).toEqual(['files', 'outline', 'search', 'assets', 'history'])
  })
})

describe('editor store zoomLevel hydrate / snapshot (v0.7.12)', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('hydrate 合法 zoomLevel 写入 store', () => {
    const store = useEditorStore()
    store.hydrateSettings({
      fontSize: '16px',
      primaryColor: '#1F71D9',
      zoomLevel: 1.3,
    })
    expect(store.zoomLevel).toBe(1.3)
  })

  it('hydrate 超出范围 clamp 到 MAX', () => {
    const store = useEditorStore()
    store.hydrateSettings({
      fontSize: '16px',
      primaryColor: '#1F71D9',
      zoomLevel: 5.0,
    })
    expect(store.zoomLevel).toBe(ZOOM_LEVEL_MAX)
  })

  it('hydrate 超出范围 clamp 到 MIN', () => {
    const store = useEditorStore()
    store.hydrateSettings({
      fontSize: '16px',
      primaryColor: '#1F71D9',
      zoomLevel: 0.1,
    })
    expect(store.zoomLevel).toBe(ZOOM_LEVEL_MIN)
  })

  it('hydrate 缺失 zoomLevel 不改默认值', () => {
    const store = useEditorStore()
    store.hydrateSettings({
      fontSize: '16px',
      primaryColor: '#1F71D9',
    })
    expect(store.zoomLevel).toBe(ZOOM_LEVEL_DEFAULT)
  })

  it('hydrate 非法类型(字符串)不改默认值', () => {
    const store = useEditorStore()
    store.hydrateSettings({
      fontSize: '16px',
      primaryColor: '#1F71D9',
      zoomLevel: '1.5' as unknown as number,
    })
    expect(store.zoomLevel).toBe(ZOOM_LEVEL_DEFAULT)
  })

  it('snapshot 包含 zoomLevel', () => {
    const store = useEditorStore()
    store.zoomLevel = 1.4
    const snap = store.snapshotSettings()
    expect(snap.zoomLevel).toBe(1.4)
  })
})

describe('editor store 字体选配 hydrate / snapshot', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('hydrate latinFont / cjkFont / monoFont 写入 store', () => {
    const store = useEditorStore()
    store.hydrateSettings({
      fontSize: '16px',
      primaryColor: '#1F71D9',
      latinFont: 'georgia',
      cjkFont: 'songti',
      monoFont: 'jetbrains',
    })
    expect(store.latinFont).toBe('georgia')
    expect(store.cjkFont).toBe('songti')
    expect(store.monoFont).toBe('jetbrains')
    // computed 派生（sans 与 mono 都包含用户所选的 CJK 字体）
    expect(store.fontFamily).toContain('Georgia')
    expect(store.fontFamily).toContain('Songti')
    expect(store.fontMono).toContain('JetBrains Mono')
    expect(store.fontMono).toContain('Songti')
  })

  it('hydrate 缺失字体字段不改默认值', () => {
    const store = useEditorStore()
    store.hydrateSettings({
      fontSize: '16px',
      primaryColor: '#1F71D9',
    })
    const expectedLatin = /Mac/.test(navigator.userAgent) ? 'charter' : 'cambria'
    const expectedCjk = /Mac/.test(navigator.userAgent) ? 'pingfang' : 'yahei'
    const expectedMono = /Mac/.test(navigator.userAgent) ? 'sfmono' : 'cascadiacode'
    expect(store.latinFont).toBe(expectedLatin)
    expect(store.cjkFont).toBe(expectedCjk)
    expect(store.monoFont).toBe(expectedMono)
  })

  it('snapshot 包含 latinFont / cjkFont / monoFont', () => {
    const store = useEditorStore()
    store.latinFont = 'georgia'
    store.cjkFont = 'yahei'
    store.monoFont = 'consolas'
    const snap = store.snapshotSettings()
    expect(snap.latinFont).toBe('georgia')
    expect(snap.cjkFont).toBe('yahei')
    expect(snap.monoFont).toBe('consolas')
  })
})

describe('editor store sidebarWidth (v0.7.13 全局粒度)', () => {
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
  })

  it('默认值 256', () => {
    const store = useEditorStore()
    expect(store.sidebarWidth).toBe(SIDEBAR_WIDTH_DEFAULT)
  })

  it('setSidebarWidth clamp 到 [MIN, MAX]', () => {
    const store = useEditorStore()
    store.setSidebarWidth(800)
    expect(store.sidebarWidth).toBe(SIDEBAR_WIDTH_MAX)
    store.setSidebarWidth(100)
    expect(store.sidebarWidth).toBe(SIDEBAR_WIDTH_MIN)
    store.setSidebarWidth(350)
    expect(store.sidebarWidth).toBe(350)
  })

  it('hydrate 合法 sidebarWidth 写入 store', () => {
    const store = useEditorStore()
    store.hydrateSettings({
      fontSize: '16px',
      primaryColor: '#1F71D9',
      sidebarWidth: 400,
    })
    expect(store.sidebarWidth).toBe(400)
  })

  it('hydrate 超出范围 clamp', () => {
    const store = useEditorStore()
    store.hydrateSettings({
      fontSize: '16px',
      primaryColor: '#1F71D9',
      sidebarWidth: 800,
    })
    expect(store.sidebarWidth).toBe(SIDEBAR_WIDTH_MAX)
  })

  it('hydrate 缺失 sidebarWidth 不改默认值', () => {
    const store = useEditorStore()
    store.hydrateSettings({
      fontSize: '16px',
      primaryColor: '#1F71D9',
    })
    expect(store.sidebarWidth).toBe(SIDEBAR_WIDTH_DEFAULT)
  })

  it('snapshot 包含 sidebarWidth', () => {
    const store = useEditorStore()
    store.setSidebarWidth(420)
    const snap = store.snapshotSettings()
    expect(snap.sidebarWidth).toBe(420)
  })

  it('sidebarWidth 写入 localStorage 镜像,新 store 首帧直接继承避免启动跳变', () => {
    const store1 = useEditorStore()
    store1.setSidebarWidth(312)
    setActivePinia(createPinia())
    const store2 = useEditorStore()
    expect(store2.sidebarWidth).toBe(312)
  })
})

describe('editor store sidebarOpen 持久化与镜像', () => {
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
  })

  it('无记录时 Island 默认展开,Zen 默认收起', () => {
    expect(useEditorStore().sidebarOpen).toBe(true)

    localStorage.setItem('velo.shell-layout', 'zen')
    setActivePinia(createPinia())
    expect(useEditorStore().sidebarOpen).toBe(false)
  })

  it('setSidebarOpen 同步 localStorage 镜像与 snapshot,hydrate 覆盖回写', () => {
    const store1 = useEditorStore()
    store1.setSidebarOpen(false)
    expect(store1.snapshotSettings().sidebarOpen).toBe(false)

    setActivePinia(createPinia())
    const store2 = useEditorStore()
    expect(store2.sidebarOpen).toBe(false)

    store2.hydrateSettings({
      fontSize: '16px',
      primaryColor: '#1F71D9',
      sidebarOpen: true,
    })
    expect(store2.sidebarOpen).toBe(true)
    setActivePinia(createPinia())
    expect(useEditorStore().sidebarOpen).toBe(true)
  })
})

describe('clampSidebarWidth', () => {
  it('合法值原样返回', () => {
    expect(clampSidebarWidth(256)).toBe(256)
    expect(clampSidebarWidth(200)).toBe(SIDEBAR_WIDTH_MIN)
    expect(clampSidebarWidth(600)).toBe(SIDEBAR_WIDTH_MAX)
  })

  it('低于 MIN clamp 到 MIN', () => {
    expect(clampSidebarWidth(100)).toBe(SIDEBAR_WIDTH_MIN)
    expect(clampSidebarWidth(0)).toBe(SIDEBAR_WIDTH_MIN)
  })

  it('高于 MAX clamp 到 MAX', () => {
    expect(clampSidebarWidth(800)).toBe(SIDEBAR_WIDTH_MAX)
    expect(clampSidebarWidth(9999)).toBe(SIDEBAR_WIDTH_MAX)
  })

  it('NaN 回退默认', () => {
    expect(clampSidebarWidth(Number.NaN)).toBe(SIDEBAR_WIDTH_DEFAULT)
  })
})

describe('clampZoomLevel', () => {
  it('合法值原样返回', () => {
    expect(clampZoomLevel(1.0)).toBe(1.0)
    expect(clampZoomLevel(0.5)).toBe(0.5)
    expect(clampZoomLevel(2.0)).toBe(2.0)
  })

  it('低于 MIN clamp 到 MIN', () => {
    expect(clampZoomLevel(0.1)).toBe(ZOOM_LEVEL_MIN)
    expect(clampZoomLevel(-1)).toBe(ZOOM_LEVEL_MIN)
  })

  it('高于 MAX clamp 到 MAX', () => {
    expect(clampZoomLevel(3.0)).toBe(ZOOM_LEVEL_MAX)
    expect(clampZoomLevel(100)).toBe(ZOOM_LEVEL_MAX)
  })

  it('NaN / Infinity 回退默认', () => {
    expect(clampZoomLevel(Number.NaN)).toBe(ZOOM_LEVEL_DEFAULT)
    expect(clampZoomLevel(Number.POSITIVE_INFINITY)).toBe(ZOOM_LEVEL_MAX)
    expect(clampZoomLevel(Number.NEGATIVE_INFINITY)).toBe(ZOOM_LEVEL_MIN)
  })
})

describe('editor store setThemeMode / setSystemDarkMode 过渡门控', () => {
  const originalStartViewTransitionDesc = Object.getOwnPropertyDescriptor(document, 'startViewTransition')

  beforeEach(() => {
    setActivePinia(createPinia())
  })

  afterEach(() => {
    document.documentElement.classList.remove('theme-switching')
    if (originalStartViewTransitionDesc) {
      Object.defineProperty(document, 'startViewTransition', originalStartViewTransitionDesc)
    }
    else {
      Reflect.deleteProperty(document, 'startViewTransition')
    }
  })

  it('仅在实际发生明暗翻面时触发 View Transition，无视觉翻面的切换直接更新', () => {
    const startViewTransition = vi.fn((cb: () => void) => {
      cb()
      return { finished: Promise.resolve() }
    })
    Object.defineProperty(document, 'startViewTransition', {
      configurable: true,
      writable: true,
      value: startViewTransition,
    })

    const store = useEditorStore()
    store.themeMode = 'light'
    store.systemDarkMode = false

    // light → system（系统同为浅色）：darkMode 不变，不触发 View Transition
    store.setThemeMode('system')
    expect(store.themeMode).toBe('system')
    expect(store.darkMode).toBe(false)
    expect(startViewTransition).not.toHaveBeenCalled()

    // system 下系统变为深色：darkMode 翻面，触发 View Transition
    store.setSystemDarkMode(true)
    expect(store.darkMode).toBe(true)
    expect(startViewTransition).toHaveBeenCalledTimes(1)

    // system(暗) → dark(暗)：darkMode 不变，不触发 View Transition
    store.setThemeMode('dark')
    expect(store.themeMode).toBe('dark')
    expect(startViewTransition).toHaveBeenCalledTimes(1)

    // dark → light：darkMode 翻面，触发 View Transition
    store.setThemeMode('light')
    expect(store.darkMode).toBe(false)
    expect(startViewTransition).toHaveBeenCalledTimes(2)
  })
})
