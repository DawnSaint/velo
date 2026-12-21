import { describe, it, expect, beforeEach, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { useWorkspaceStore } from '../workspace'
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import { exists, readTextFile, writeTextFile } from '@tauri-apps/plugin-fs'
import { saveWorkspacePatch } from '../persistence'

describe('workspace store', () => {
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
    vi.resetAllMocks()
  })

  it('初始无工作区,sidebar tab 默认大纲', () => {
    const store = useWorkspaceStore()
    expect(store.activeRoot).toBeNull()
    expect(store.sidebarTab).toBe('outline')
    expect(store.knownRoots).toEqual([])
  })

  it('pickWorkspace 选目录后切到该工作区,knownRoots 收录', async () => {
    vi.mocked(openDialog).mockResolvedValueOnce('/work/proj')
    const store = useWorkspaceStore()
    const picked = await store.pickWorkspace()
    expect(picked).toBe('/work/proj')
    expect(store.activeRoot).toBe('/work/proj')
    expect(store.knownRoots).toContain('/work/proj')
  })

  it('pickWorkspace 用户取消(返回非字符串) → 不改 activeRoot', async () => {
    vi.mocked(openDialog).mockResolvedValueOnce(null)
    const store = useWorkspaceStore()
    const picked = await store.pickWorkspace()
    expect(picked).toBeNull()
    expect(store.activeRoot).toBeNull()
  })

  it('setDirExpanded 维护当前工作区的展开集,折叠后会移除', () => {
    const store = useWorkspaceStore()
    store.setActiveRoot('/root')
    store.setDirExpanded('/root/a', true)
    store.setDirExpanded('/root/b', true)
    expect(store.isDirExpanded('/root/a')).toBe(true)
    expect(store.isDirExpanded('/root/b')).toBe(true)
    store.setDirExpanded('/root/a', false)
    expect(store.isDirExpanded('/root/a')).toBe(false)
    expect(store.isDirExpanded('/root/b')).toBe(true)
  })

  it('无活跃工作区时 setDirExpanded 静默丢弃,不污染状态', () => {
    const store = useWorkspaceStore()
    store.setDirExpanded('/lonely', true)
    expect(store.knownRoots).toEqual([])
  })

  it('切换工作区:每个工作区的展开状态各自维护,不串台', () => {
    const store = useWorkspaceStore()
    store.setActiveRoot('/a')
    store.setDirExpanded('/a/sub', true)
    store.setActiveRoot('/b')
    expect(store.isDirExpanded('/a/sub')).toBe(false)
    store.setDirExpanded('/b/sub', true)
    store.setActiveRoot('/a')
    expect(store.isDirExpanded('/a/sub')).toBe(true)
    expect(store.isDirExpanded('/b/sub')).toBe(false)
  })

  it('setActiveRoot 不强切 sidebarTab,切工作区或关闭工作区时当前 tab 均保留', () => {
    // 设计取舍:用户在"文件" tab 时点"打开文件夹"或"关闭工作区",不应被强制切回大纲
    // (FileTree / WorkspaceSearchPanel 各自有空态展示)。
    // 持久化 tab 偏好只在启动恢复(loadFrom)路径应用,见 snapshot / loadFrom round-trip 用例。
    const store = useWorkspaceStore()
    store.setActiveRoot('/root')
    store.setSidebarTab('files')
    store.setActiveRoot('/other')
    expect(store.sidebarTab).toBe('files') // 切根不动当前 tab
    store.setActiveRoot(null)
    expect(store.sidebarTab).toBe('files') // 关闭工作区保留当前 tab
  })

  it('sidebarTab 写入 localStorage 镜像,新 store 首帧直接恢复避免从大纲跳变', () => {
    const store = useWorkspaceStore()
    store.setSidebarTab('files')

    setActivePinia(createPinia())
    const next = useWorkspaceStore()
    expect(next.sidebarTab).toBe('files')
  })

  it('snapshot / loadFrom round-trip', () => {
    const store = useWorkspaceStore()
    store.setActiveRoot('/x')
    store.setDirExpanded('/x/sub', true)
    store.setLastFile('/x/a.md')
    store.setSidebarTab('files')
    const snap = store.snapshot()

    // 在另一个 pinia 实例里 loadFrom
    setActivePinia(createPinia())
    const next = useWorkspaceStore()
    next.loadFrom(snap)
    expect(next.activeRoot).toBe('/x')
    expect(next.isDirExpanded('/x/sub')).toBe(true)
    expect(next.activeWorkspace.lastFile).toBe('/x/a.md')
    expect(next.sidebarTab).toBe('files')
  })

  it('loadFrom 中 active 指向不存在的 workspace → fallback 到无工作区', () => {
    const store = useWorkspaceStore()
    store.loadFrom({
      version: 5,
      active: '/ghost',
      workspaces: { '/real': { expandedDirs: [], lastFile: null, sidebarTab: 'outline' } },
    })
    expect(store.activeRoot).toBeNull()
  })

  it('loadFrom restoreActive=false 只加载 known roots,不恢复 activeRoot', () => {
    const store = useWorkspaceStore()
    store.loadFrom({
      version: 5,
      active: '/saved',
      workspaces: {
        '/saved': { expandedDirs: ['/saved/sub'], lastFile: '/saved/a.md', sidebarTab: 'files', recentFiles: ['/saved/a.md'] },
      },
    }, { restoreActive: false })
    expect(store.activeRoot).toBeNull()
    expect(store.knownRoots).toContain('/saved')
    expect(store.sidebarTab).toBe('outline')
    store.setActiveRoot('/saved')
    expect(store.activeWorkspace.lastFile).toBe('/saved/a.md')
  })

  it('snapshotActiveForPersistence 只包含当前窗口 active workspace', () => {
    const store = useWorkspaceStore()
    store.setActiveRoot('/a')
    store.setLastFile('/a/a.md')
    store.setActiveRoot('/b')
    store.setLastFile('/b/b.md')
    const patch = store.snapshotActiveForPersistence()
    expect(patch.active).toBe('/b')
    expect(Object.keys(patch.workspaces)).toEqual(['/b'])
    expect(patch.workspaces['/b'].lastFile).toBe('/b/b.md')
  })


  it('saveWorkspacePatch merge 保存时保留磁盘上的其它 workspace roots', async () => {
    vi.mocked(exists).mockResolvedValue(true)
    vi.mocked(readTextFile).mockResolvedValue(JSON.stringify({
      version: 5,
      active: '/old',
      workspaces: {
        '/old': { expandedDirs: ['/old/sub'], lastFile: '/old/a.md', sidebarTab: 'files', recentFiles: ['/old/a.md'] },
      },
    }))
    vi.mocked(writeTextFile).mockResolvedValue()

    await saveWorkspacePatch({
      active: '/new',
      workspaces: {
        '/new': { expandedDirs: [], lastFile: '/new/b.md', sidebarTab: 'outline', recentFiles: ['/new/b.md'] },
      },
    })

    const [, body] = vi.mocked(writeTextFile).mock.calls.at(-1)!
    const saved = JSON.parse(String(body))
    expect(Object.keys(saved.workspaces).sort()).toEqual(['/new', '/old'])
    expect(saved.active).toBe('/new')
    expect(saved.version).toBe(5)
  })

  it('saveWorkspacePatch 连续保存不同 root 不互删', async () => {
    let disk = JSON.stringify({ version: 5, active: null, workspaces: {} })
    vi.mocked(exists).mockResolvedValue(true)
    vi.mocked(readTextFile).mockImplementation(async () => disk)
    vi.mocked(writeTextFile).mockImplementation(async (_path: any, body: any) => {
      disk = String(body)
    })

    await saveWorkspacePatch({
      active: '/a',
      workspaces: { '/a': { expandedDirs: [], lastFile: '/a/a.md', sidebarTab: 'outline', recentFiles: [] } },
    })
    await saveWorkspacePatch({
      active: '/b',
      workspaces: { '/b': { expandedDirs: [], lastFile: '/b/b.md', sidebarTab: 'files', recentFiles: [] } },
    })

    const saved = JSON.parse(disk)
    expect(Object.keys(saved.workspaces).sort()).toEqual(['/a', '/b'])
    expect(saved.active).toBe('/b')
  })

  // ========== 失效工作区清理 ==========

  it('removeRoot 从历史列表移除 root,并让每次 patch 都带上 removedRoots', () => {
    const store = useWorkspaceStore()
    store.setActiveRoot('/gone')
    store.setLastFile('/gone/a.md')
    store.setActiveRoot('/alive')
    store.removeRoot('/gone')

    expect(store.knownRoots).toEqual(['/alive'])
    expect(store.snapshotActiveForPersistence().removedRoots).toEqual(['/gone'])
    // 不清空:debounce save 与 pagehide save 竞态时,任何一次 patch 都能删掉磁盘 key
    expect(store.snapshotActiveForPersistence().removedRoots).toEqual(['/gone'])
  })

  it('removeRoot 移除 active root:清 active hint 并保留当前 sidebarTab', () => {
    const store = useWorkspaceStore()
    store.setActiveRoot('/gone')
    store.setSidebarTab('files')
    store.removeRoot('/gone')

    expect(store.activeRoot).toBeNull()
    expect(store.knownRoots).toEqual([])
    expect(store.sidebarTab).toBe('files')
    // active=null 覆盖磁盘,否则下次冷启动又拿到死路径
    expect(store.snapshotActiveForPersistence().active).toBeNull()
  })

  it('removeRoot 后同会话重新打开同一目录:从 removedRoots 撤回,不再误删', () => {
    const store = useWorkspaceStore()
    store.setActiveRoot('/reopen')
    store.removeRoot('/reopen')
    expect(store.snapshotActiveForPersistence().removedRoots).toEqual(['/reopen'])

    store.setActiveRoot('/reopen')
    expect(store.knownRoots).toEqual(['/reopen'])
    expect(store.snapshotActiveForPersistence().removedRoots).toEqual([])
  })

  it('knownRoots 按最近打开时间降序排序,重开旧目录置顶并可持久化还原', () => {
    const store = useWorkspaceStore()
    store.setActiveRoot('/first')
    store.setActiveRoot('/second')
    store.setActiveRoot('/third')
    expect(store.knownRoots).toEqual(['/third', '/second', '/first'])

    // 重新打开 /first → 排到最前
    store.setActiveRoot('/first')
    expect(store.knownRoots).toEqual(['/first', '/third', '/second'])

    const snap = store.snapshot()
    setActivePinia(createPinia())
    const next = useWorkspaceStore()
    next.loadFrom(snap)
    expect(next.knownRoots).toEqual(['/first', '/third', '/second'])
  })

  it('loadFrom 兼容无 lastOpenedAt 的旧记录:有时间戳的在前,无时间戳的按插入逆序兜底', () => {
    const store = useWorkspaceStore()
    store.loadFrom({
      version: 5,
      active: null,
      workspaces: {
        '/legacy-old': { expandedDirs: [] },
        '/legacy-new': { expandedDirs: [] },
        '/timed': { expandedDirs: [], lastOpenedAt: 1000 },
      },
    })
    expect(store.knownRoots).toEqual(['/timed', '/legacy-new', '/legacy-old'])
  })

  it('loadFrom 重置 removedRoots,不把上一会话的清理带进新会话', () => {
    const store = useWorkspaceStore()
    store.setActiveRoot('/gone')
    store.removeRoot('/gone')
    store.loadFrom({ version: 5, active: null, workspaces: {} })
    expect(store.snapshotActiveForPersistence().removedRoots).toEqual([])
  })

  it('saveWorkspacePatch 按 removedRoots 删磁盘 key 并清掉指向它的 active', async () => {
    let disk = JSON.stringify({
      version: 5,
      active: '/dead',
      workspaces: {
        '/dead': { expandedDirs: [], lastFile: null, sidebarTab: 'outline' },
        '/alive': { expandedDirs: [], lastFile: null, sidebarTab: 'outline' },
      },
    })
    vi.mocked(exists).mockResolvedValue(true)
    vi.mocked(readTextFile).mockImplementation(async () => disk)
    vi.mocked(writeTextFile).mockImplementation(async (_path: any, body: any) => {
      disk = String(body)
    })

    await saveWorkspacePatch({ active: undefined, workspaces: {}, removedRoots: ['/dead'] })

    const saved = JSON.parse(disk)
    expect(Object.keys(saved.workspaces)).toEqual(['/alive'])
    expect(saved.active).toBeNull()
  })

  // ========== recentFiles(v0.5.2,Ctrl+P 双分区"最近打开"段) ==========

  it('setLastFile 自动把路径推入 recentFiles 头部', () => {
    const store = useWorkspaceStore()
    store.setActiveRoot('/r')
    store.setLastFile('/r/a.md')
    store.setLastFile('/r/b.md')
    expect(store.activeWorkspace.recentFiles).toEqual(['/r/b.md', '/r/a.md'])
  })

  it('再次打开已在 recent 里的文件 → 旧位 dedupe,新位在头', () => {
    const store = useWorkspaceStore()
    store.setActiveRoot('/r')
    store.setLastFile('/r/a.md')
    store.setLastFile('/r/b.md')
    store.setLastFile('/r/a.md')
    expect(store.activeWorkspace.recentFiles).toEqual(['/r/a.md', '/r/b.md'])
  })

  it('recentFiles cap 10 条 —— 超出从尾部丢', () => {
    const store = useWorkspaceStore()
    store.setActiveRoot('/r')
    for (let i = 0; i < 15; i++) store.setLastFile(`/r/${i}.md`)
    expect(store.activeWorkspace.recentFiles).toHaveLength(10)
    // 最新的 14.md 在头,最早保留的是 5.md(0..4 已被挤掉)
    expect(store.activeWorkspace.recentFiles?.[0]).toBe('/r/14.md')
    expect(store.activeWorkspace.recentFiles?.[9]).toBe('/r/5.md')
  })

  it('setLastFile(null) 不入 recent —— 关闭文件 / 新建未保存', () => {
    const store = useWorkspaceStore()
    store.setActiveRoot('/r')
    store.setLastFile('/r/a.md')
    store.setLastFile(null)
    expect(store.activeWorkspace.lastFile).toBeNull()
    expect(store.activeWorkspace.recentFiles).toEqual(['/r/a.md'])
  })

  it('renamePathPrefix 同步重写 recentFiles 中的旧前缀项', () => {
    const store = useWorkspaceStore()
    store.setActiveRoot('/r')
    store.setLastFile('/r/old/a.md')
    store.setLastFile('/r/keep.md')
    store.setLastFile('/r/old/sub/b.md')
    store.renamePathPrefix('/r/old', '/r/new')
    expect(store.activeWorkspace.recentFiles).toEqual([
      '/r/old/sub/b.md'.replace('/r/old', '/r/new'),
      '/r/keep.md',
      '/r/old/a.md'.replace('/r/old', '/r/new'),
    ])
  })

  it('recentFiles 走 snapshot/loadFrom round-trip', () => {
    const store = useWorkspaceStore()
    store.setActiveRoot('/x')
    store.setLastFile('/x/a.md')
    store.setLastFile('/x/b.md')
    const snap = store.snapshot()
    setActivePinia(createPinia())
    const next = useWorkspaceStore()
    next.loadFrom(snap)
    expect(next.activeWorkspace.recentFiles).toEqual(['/x/b.md', '/x/a.md'])
  })

  it('loadFrom 兼容 JSON(无 recentFiles 字段)→ 兜底空数组', () => {
    const store = useWorkspaceStore()
    store.loadFrom({
      version: 5,
      active: '/old',
      workspaces: { '/old': { expandedDirs: [], lastFile: '/old/x.md', sidebarTab: 'outline' } },
    })
    expect(store.activeWorkspace.recentFiles).toEqual([])
  })

  it('setLastFile 忽略 activeRoot 外路径,避免全局最近文件污染工作区 recent', () => {
    const store = useWorkspaceStore()
    store.setActiveRoot('/r')
    store.setLastFile('/outside/a.md')
    expect(store.activeWorkspace.lastFile).toBeNull()
    expect(store.activeWorkspace.recentFiles).toEqual([])
  })

  it('removePathPrefix 清理 lastFile / recentFiles / expandedDirs', () => {
    const store = useWorkspaceStore()
    store.setActiveRoot('/r')
    store.setDirExpanded('/r/old', true)
    store.setDirExpanded('/r/old/sub', true)
    store.setLastFile('/r/old/a.md')
    store.setLastFile('/r/keep.md')
    store.setLastFile('/r/old/sub/b.md')
    store.removePathPrefix('/r/old')
    expect(store.activeWorkspace.lastFile).toBeNull()
    expect(store.activeWorkspace.recentFiles).toEqual(['/r/keep.md'])
    expect(store.activeWorkspace.expandedDirs).toEqual([])
  })

  // ========== sidebarWidth(全局粒度) ==========
  //
  // sidebarWidth 走全局 editorStore(velo-settings.json),workspaceStore 是 computed 委托。
  // 旧 per-workspace sidebarWidth 由 migrateWorkspacesIfNeeded 在启动时迁移到 velo-settings.json。

  it('setSidebarWidth clamp 到 [200, 600](委托 editorStore)', () => {
    const store = useWorkspaceStore()
    store.setActiveRoot('/r')
    store.setSidebarWidth(800) // 超出 max
    expect(store.sidebarWidth).toBe(600)
    store.setSidebarWidth(100) // 低于 min(SIDEBAR_WIDTH_MIN = 200)
    expect(store.sidebarWidth).toBe(200)
    store.setSidebarWidth(150) // 死区内的值,store 层只 clamp 不 snap
    expect(store.sidebarWidth).toBe(200) // 死区 snap 由 App.vue onCommit 负责
    store.setSidebarWidth(350)
    expect(store.sidebarWidth).toBe(350)
  })

  it('setSidebarWidth 在无工作区时仍然生效(全局粒度,不依赖 workspace)', () => {
    const store = useWorkspaceStore()
    store.setSidebarWidth(400)
    expect(store.sidebarWidth).toBe(400)
  })

  it('sidebarWidth 全局粒度:切 workspace 不变', () => {
    const store = useWorkspaceStore()
    store.setActiveRoot('/a')
    store.setSidebarWidth(320)
    store.setActiveRoot('/b')
    // 全局粒度:切到 b 后 sidebarWidth 仍是 320,不回退默认
    expect(store.sidebarWidth).toBe(320)
    store.setSidebarWidth(480)
    // 切回 a,sidebarWidth 是全局的,仍是 480
    store.setActiveRoot('/a')
    expect(store.sidebarWidth).toBe(480)
  })

  // ========== openTabs + activeTab(v0.6.x 标签持久化)==========
  //
  // 配套写入公式来自 App.vue 的 watcher:`setOpenTabsForActiveWorkspace` 接收
  // 当前 window 的 openFilePaths + active doc 路径,内部按 activeRoot 过滤跨
  // 工作区路径后落盘。配合 renamePathPrefix / removePathPrefix 在 move /
  // delete 链路自动收敛。

  it('setOpenTabsForActiveWorkspace:有 activeRoot 时写入并快照可还原', () => {
    const store = useWorkspaceStore()
    store.setActiveRoot('/proj')
    store.setOpenTabsForActiveWorkspace(['/proj/a.md', '/proj/b.md'], '/proj/a.md')
    expect(store.activeWorkspace.openTabs).toEqual(['/proj/a.md', '/proj/b.md'])
    expect(store.activeWorkspace.activeTab).toBe('/proj/a.md')

    const snap = store.snapshot()
    setActivePinia(createPinia())
    const next = useWorkspaceStore()
    next.loadFrom(snap)
    expect(next.activeWorkspace.openTabs).toEqual(['/proj/a.md', '/proj/b.md'])
    expect(next.activeWorkspace.activeTab).toBe('/proj/a.md')
  })

  it('setOpenTabsForActiveWorkspace:无 activeRoot 时 no-op,不污染状态', () => {
    const store = useWorkspaceStore()
    store.setOpenTabsForActiveWorkspace(['/a.md', '/b.md'], '/a.md')
    // 无活跃工作区 → 不写;快照里也没 workspaces
    const snap = store.snapshot()
    expect(snap.active).toBeNull()
    expect(snap.workspaces).toEqual({})
  })

  it('setOpenTabsForActiveWorkspace:跨 root 路径自动过滤,不污染新工作区', () => {
    // 用户从 /old 工作区切到 /new:documents 里 /old/a.md 没被关(切工作区不关文档);
    // watcher 把所有 openFilePaths 传过来,/old/a.md 必须被过滤,否则
    // 写在 /new.workspaces.openTabs 里是错的(它不属于 /new)。
    const store = useWorkspaceStore()
    store.setActiveRoot('/new')
    store.setOpenTabsForActiveWorkspace(['/old/a.md', '/new/x.md'], '/old/a.md')
    expect(store.activeWorkspace.openTabs).toEqual(['/new/x.md'])
    expect(store.activeWorkspace.activeTab).toBeNull()
  })

  it('renamePathPrefix 重写 openTabs + activeTab 的旧前缀', () => {
    const store = useWorkspaceStore()
    store.setActiveRoot('/proj')
    store.setOpenTabsForActiveWorkspace(
      ['/proj/old/a.md', '/proj/keep.md', '/proj/old/sub/b.md'],
      '/proj/old/a.md',
    )
    store.renamePathPrefix('/proj/old', '/proj/new')
    expect(store.activeWorkspace.openTabs).toEqual([
      '/proj/new/a.md',
      '/proj/keep.md',
      '/proj/new/sub/b.md',
    ])
    expect(store.activeWorkspace.activeTab).toBe('/proj/new/a.md')
  })

  it('removePathPrefix 清掉 openTabs 中落在 prefix 下的路径,activeTab 同步置空', () => {
    const store = useWorkspaceStore()
    store.setActiveRoot('/proj')
    store.setOpenTabsForActiveWorkspace(
      ['/proj/old/a.md', '/proj/keep.md', '/proj/old/sub/b.md'],
      '/proj/old/a.md',
    )
    store.removePathPrefix('/proj/old')
    expect(store.activeWorkspace.openTabs).toEqual(['/proj/keep.md'])
    expect(store.activeWorkspace.activeTab).toBeNull()
  })

  it('loadFrom 兼容 JSON(无 openTabs 字段)→ 兜底空数组', () => {
    const store = useWorkspaceStore()
    store.loadFrom({
      version: 5,
      active: '/old',
      workspaces: { '/old': { expandedDirs: [], lastFile: '/old/x.md', sidebarTab: 'outline' } },
    })
    expect(store.activeWorkspace.openTabs).toEqual([])
    expect(store.activeWorkspace.activeTab).toBeNull()
  })

  it('snapshotActiveForPersistence 包含 openTabs + activeTab', () => {
    const store = useWorkspaceStore()
    store.setActiveRoot('/proj')
    store.setOpenTabsForActiveWorkspace(['/proj/a.md', '/proj/b.md'], '/proj/b.md')
    const patch = store.snapshotActiveForPersistence()
    expect(patch.workspaces['/proj'].openTabs).toEqual(['/proj/a.md', '/proj/b.md'])
    expect(patch.workspaces['/proj'].activeTab).toBe('/proj/b.md')
  })

  // ========== openTabs dedupe + cap(v0.6.x 修复)==========
  //
  // 现象:历史 v4 velo-workspaces.json 的 openTabs 含同 path 重复项(中键狂点 / 旧版
  // 不 dedupe),启动时 openPathsInTabs 把每条都 createTab → 主线程被 TabBar 渲染拖死。
  // 修法:setOpenTabsForActiveWorkspace 写盘前 dedupe + cap;normalize 加载时也走兜底。

  it('setOpenTabsForActiveWorkspace:dedupe 同 path 重复项(保插入序),不再落盘污染 velo-workspaces.json', () => {
    const store = useWorkspaceStore()
    store.setActiveRoot('/proj')
    store.setOpenTabsForActiveWorkspace(
      ['/proj/a.md', '/proj/b.md', '/proj/a.md', '/proj/c.md', '/proj/a.md'],
      '/proj/b.md',
    )
    expect(store.activeWorkspace.openTabs).toEqual(['/proj/a.md', '/proj/b.md', '/proj/c.md'])
  })

  it('setOpenTabsForActiveWorkspace:cap 兜底,极端 case 不会让 openTabs 无界增长', () => {
    const store = useWorkspaceStore()
    store.setActiveRoot('/proj')
    const many: string[] = []
    for (let i = 0; i < 200; i++) many.push(`/proj/file-${i}.md`)
    store.setOpenTabsForActiveWorkspace(many, '/proj/file-0.md')
    const tabs = store.activeWorkspace.openTabs ?? []
    expect(tabs.length).toBe(50)
    expect(tabs[0]).toBe('/proj/file-0.md')
    expect(tabs[49]).toBe('/proj/file-49.md')
  })

  it('normalize:脏数据(v.openTabs 含重复项)→ 加载后自动 dedupe + cap,保护启动恢复', () => {
    const store = useWorkspaceStore()
    const dirty: string[] = []
    for (let i = 0; i < 80; i++) dirty.push('/old/x.md')  // 同 path 重复 80 次
    store.loadFrom({
      version: 5,
      active: '/old',
      workspaces: { '/old': { expandedDirs: [], sidebarTab: 'outline', openTabs: dirty, activeTab: '/old/x.md' } },
    })
    expect(store.activeWorkspace.openTabs).toEqual(['/old/x.md'])  // dedupe 后只剩 1 条
    const restoredTabs = store.activeWorkspace.openTabs ?? []
    expect(restoredTabs.length).toBeLessThanOrEqual(50)
  })

  it('setOpenTabsForActiveWorkspace:跨 root dedupe 同时过滤 —— 不属于 active root 的 path 直接被丢', () => {
    const store = useWorkspaceStore()
    store.setActiveRoot('/new')
    store.setOpenTabsForActiveWorkspace(
      ['/old/a.md', '/new/x.md', '/old/a.md', '/new/x.md', '/new/y.md'],
      '/new/x.md',
    )
    expect(store.activeWorkspace.openTabs).toEqual(['/new/x.md', '/new/y.md'])
    expect(store.activeWorkspace.activeTab).toBe('/new/x.md')
  })

  it('removeRecentFiles 精确清理 Ctrl+P 最近段死路径,不误伤其它记录', () => {
    const store = useWorkspaceStore()
    store.setActiveRoot('/root')
    store.setLastFile('/root/keep.md')
    store.setLastFile('/root/gone.md')
    store.setLastFile('/root/keep2.md')
    expect(store.activeWorkspace.recentFiles).toEqual([
      '/root/keep2.md', '/root/gone.md', '/root/keep.md',
    ])

    store.removeRecentFiles(['/root/gone.md'])

    expect(store.activeWorkspace.recentFiles).toEqual(['/root/keep2.md', '/root/keep.md'])
  })

  it('removeRecentFiles 无活跃工作区时 no-op(不写临时空对象)', () => {
    const store = useWorkspaceStore()
    store.removeRecentFiles(['/x.md'])
    expect(store.knownRoots).toEqual([])
  })
})
