import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { nextTick } from 'vue'

import { mount } from '@vue/test-utils'

import { createPinia, setActivePinia } from 'pinia'

import { useWorkspaceStore } from '@/stores/workspace'

import FileTree from '../Sidebar/FileTree.vue'

import { TREE_PATH_MIME } from '@/components/editor/treeDrop'

import { readDir, readTextFile } from '@tauri-apps/plugin-fs'

import type { DirEntry } from '@tauri-apps/plugin-fs'

// 自绘确认框在单测里没有 VeloConfirmDialog 挂载,用 ask 桩结算;默认「取消」。
const { confirmAsk } = vi.hoisted(() => ({ confirmAsk: vi.fn() }))

vi.mock('@/stores/confirm', () => ({
  useConfirmStore: () => ({ ask: confirmAsk }),
}))

function flushPromises() {
  return new Promise(resolve => setTimeout(resolve, 0))
}

/** 生成 DirEntry 的快捷工厂。 */
function entry(name: string, isDir: boolean): DirEntry {
  return {
    name,
    isDirectory: isDir,
    isFile: !isDir,
    isSymlink: false,
  } as DirEntry
}

/** 在挂载好的 FileTree wrapper 里找到名字对应的 .group 行(原生点击 / 右键场景)。
 *  v0.5.1 起根节点 row 也是 .group;按 name 精确匹配过滤,避免误中根。 */
function findRowByName(wrapper: ReturnType<typeof mount>, name: string) {
  const items = wrapper.findAll('.group')
  return items.find(i => i.text().includes(name))
}

/** 取所有非根的 .group 行 —— v0.5.1 根 row 进入 flatItems 后,关心子项的断言用这个。 */
function nonRootRows(wrapper: ReturnType<typeof mount>) {
  // 根 row 文本 = workspace 的 basename;用 title 属性区分:根的 title 是工作区根全路径
  return wrapper.findAll('.group').filter(r => r.attributes('title') !== '/test/root')
}

describe("FileTree: 渲染 / 过滤 / 排序 / 根节点", () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.resetAllMocks()
    // 新建文件后会自动打开,openPathInTab 读到空文件
    vi.mocked(readTextFile).mockResolvedValue('')
  })

  afterEach(() => {
    // 全局 mount 留在 body 的 DOM 清理
    document.body.innerHTML = ''
  })

  // ── 空态与启动骨架屏 ──

  it('无工作区时渲染空态按钮', () => {
    const wrapper = mount(FileTree)
    expect(wrapper.text()).toContain('打开文件夹')
  })

  it('启动恢复期（hydrating=true）直接显示纯骨架屏，不闪空态按钮，恢复后无缝衔接至文件树', async () => {
    const workspace = useWorkspaceStore()
    workspace.setHydrating(true)

    let resolveReadDir!: (entries: DirEntry[]) => void
    vi.mocked(readDir).mockImplementation(
      () => new Promise<DirEntry[]>((resolve) => { resolveReadDir = resolve }),
    )

    const wrapper = mount(FileTree)
    // 阶段 1：尚未拿到 activeRoot，直接显示骨架屏且不出现「打开文件夹」
    expect(wrapper.find('[role="status"]').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('打开文件夹')

    // 阶段 2：loadWorkspaces 恢复出 activeRoot 并结束 hydrating，此时 readDir 仍在路上
    workspace.setActiveRoot('/test/root')
    workspace.setHydrating(false)
    await nextTick()
    // 仍停留在骨架屏，不闪出 1 行空根
    expect(wrapper.find('[role="status"]').exists()).toBe(true)
    expect(wrapper.findAll('.group').length).toBe(0)

    // 阶段 3：readDir 完成，骨架屏切为真实文件树
    resolveReadDir([entry('README.md', false)])
    await flushPromises()
    await nextTick()
    expect(wrapper.find('[role="status"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('README.md')
  })

  it('启动恢复期结束且确认无工作区后，从骨架屏切为空态按钮', async () => {
    const workspace = useWorkspaceStore()
    workspace.setHydrating(true)

    const wrapper = mount(FileTree)
    expect(wrapper.find('[role="status"]').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('打开文件夹')

    workspace.setHydrating(false)
    await nextTick()
    expect(wrapper.find('[role="status"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('打开文件夹')
  })

  // ── 过滤规则 ──

  it('隐藏目录(.git/.vscode 等)不显示;保留 .md/.markdown/.mdown + 图片文件,过滤其它', async () => {
    const workspace = useWorkspaceStore()
    workspace.activeRoot = '/test/root'

    vi.mocked(readDir).mockResolvedValue([
      entry('.git', true),
      entry('node_modules', true),
      entry('.vscode', true),
      entry('README.md', false),
      entry('index.ts', false),
      entry('.env', false),
      entry('CHANGELOG.markdown', false),
      entry('TODO.mdown', false),
      entry('cover.png', false),
      entry('photo.JPG', false), // 大小写不敏感
      entry('icon.svg', false),
      entry('build.log', false),
    ])

    const wrapper = mount(FileTree)
    await flushPromises()
    await nextTick()

    const text = wrapper.text()
    // .md 系列应该可见
    expect(text).toContain('README.md')
    // 非 .md 后缀以大写无点标签显示在主名右侧
    expect(text).toContain('CHANGELOGMARKDOWN')
    expect(text).toContain('TODOMDOWN')
    // 图片应该可见(v0.5.1 起树里也展示图片,以便拖入编辑器)
    expect(text).toContain('coverPNG')
    expect(text).toContain('photoJPG')
    expect(text).toContain('iconSVG')
    // 非隐藏目录可见
    expect(text).toContain('node_modules')
    // 应该过滤
    expect(text).not.toContain('.git')
    expect(text).not.toContain('.vscode')
    expect(text).not.toContain('.env')
    expect(text).not.toContain('index.ts')
    expect(text).not.toContain('build.log')
  })

  // ── v0.5.1 拖拽源 ──

  it('行 draggable=true(文件 + 目录都可拖,v0.5.1 起目录支持内部 move)', async () => {
    const workspace = useWorkspaceStore()
    workspace.activeRoot = '/test/root'

    vi.mocked(readDir).mockResolvedValue([
      entry('subdir', true),
      entry('note.md', false),
      entry('pic.png', false),
    ])

    const wrapper = mount(FileTree)
    await flushPromises()
    await nextTick()

    // 根 row 也是 .group,但本测试只关心子项 → 用 nonRootRows
    const items = nonRootRows(wrapper)
    expect(items.length).toBe(3)
    // v0.5.1 起目录也可拖(内部 move 语义),不再区分目录 / 文件
    expect(items[0].attributes('draggable')).toBe('true')
    expect(items[1].attributes('draggable')).toBe('true')
    expect(items[2].attributes('draggable')).toBe('true')
  })

  it('拖拽经过条目边界与列表缝隙时 dragenter/dragover 均阻止默认行为并置 dropEffect=move（不闪禁用光标）', async () => {
    const wrapper = await mountWithEntries([
      entry('subdir', true),
      entry('note.md', false),
    ])

    const row = findRowByName(wrapper, 'subdir')!
    const listWrapper = row.element.parentElement as HTMLElement

    function makeDragEvent(type: 'dragenter' | 'dragover') {
      const dt = { types: [TREE_PATH_MIME], dropEffect: 'none' }
      const ev = new Event(type, { bubbles: true, cancelable: true })
      Object.defineProperty(ev, 'dataTransfer', { value: dt })
      return { ev, dt }
    }

    // 1. 进入目标行（row dragenter）
    const rowEnter = makeDragEvent('dragenter')
    row.element.dispatchEvent(rowEnter.ev)
    expect(rowEnter.ev.defaultPrevented).toBe(true)
    expect(rowEnter.dt.dropEffect).toBe('move')

    // 2. 经过两行之间的圆角缝隙 / 左右边距（事件落在内层列表容器 div 上，冒泡到滚动容器）
    const gapEnter = makeDragEvent('dragenter')
    listWrapper.dispatchEvent(gapEnter.ev)
    expect(gapEnter.ev.defaultPrevented).toBe(true)
    expect(gapEnter.dt.dropEffect).toBe('move')

    const gapOver = makeDragEvent('dragover')
    listWrapper.dispatchEvent(gapOver.ev)
    expect(gapOver.ev.defaultPrevented).toBe(true)
    expect(gapOver.dt.dropEffect).toBe('move')

    wrapper.unmount()
  })

  // ── 排序 ──

  it('目录在前文件在后,中文按拼音排序', async () => {
    const workspace = useWorkspaceStore()
    workspace.activeRoot = '/test/root'

    vi.mocked(readDir).mockResolvedValue([
      entry('读完.md', false),
      entry('资料', true),
      entry('笔记', true),
    ])

    const wrapper = mount(FileTree)
    await flushPromises()
    await nextTick()

    const items = nonRootRows(wrapper)
    expect(items.length).toBe(3)
    // 目录在前:笔记(bi3) → 资料(zi1) → 读完(du2).md
    expect(items[0].text()).toContain('笔记')
    expect(items[1].text()).toContain('资料')
    expect(items[2].text()).toContain('读完')
  })

  // ── 空目录显示 ──

  it('所有可见项都被过滤后不显示子项,也不渲染"空目录"占位', async () => {
    const workspace = useWorkspaceStore()
    workspace.activeRoot = '/test/root'

    // readDir 返回一堆非 .md 文件 → sortEntries 全过滤 → 子项为空,
    // 根 row 仍渲染(v0.5.1 根并入树);不再额外渲染"空目录"占位
    vi.mocked(readDir).mockResolvedValue([
      entry('.git', true),
      entry('build.js', false),
    ])

    const wrapper = mount(FileTree)
    await flushPromises()
    await nextTick()

    expect(nonRootRows(wrapper).length).toBe(0)
    expect(wrapper.text()).not.toContain('空目录')
  })

  it('空目录下(无子项)不渲染"空目录"占位', async () => {
    const workspace = useWorkspaceStore()
    workspace.activeRoot = '/test/root'

    vi.mocked(readDir).mockResolvedValue([])

    const wrapper = mount(FileTree)
    await flushPromises()
    await nextTick()

    // 根 row 仍在,只是没有子项
    expect(wrapper.findAll('.group').length).toBe(1)
    expect(nonRootRows(wrapper).length).toBe(0)
    expect(wrapper.text()).not.toContain('空目录')
  })

  // ── 错误态 ──

  it('读目录失败时显示"读取目录失败"', async () => {
    const workspace = useWorkspaceStore()
    workspace.activeRoot = '/test/root'

    vi.mocked(readDir).mockRejectedValue(new Error('permission denied'))

    const wrapper = mount(FileTree)
    await flushPromises()
    await nextTick()

    expect(wrapper.text()).toContain('读取目录失败')
  })

  // ════════════════════════════════════════════
  // ── v0.5.1 右键菜单 CRUD(行内 input 模型) ──
  // ════════════════════════════════════════════
  //
  // v0.5.1 调整:新建 / 重命名走行内 input,不再用 modal。
  //   - 新建:目标目录末尾追加一行 input(.md 文件带 ".md" 静态后缀)
  //   - 重命名:把原行换成 input
  //   - Enter 提交、Esc 取消、点外部提交
  //
  // Teleport 把菜单挂到 body,行内 input 在树内。find 用 `document.body` +
  // querySelector;行内 input 用 [data-inline-row] selector。

  /** 在 jsdom 里触发 DOM 节点上的 contextmenu 事件;return 默认是否被 preventDefault。
   *  入参兼容 Element(原生)和 @vue/test-utils 的 DOMWrapper / VueWrapper(走 .element)。 */
  function triggerContextMenu(target: unknown, clientX = 10, clientY = 20): boolean {
    const el = (target as { element?: Element }).element ?? (target as Element)
    const ev = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX,
      clientY,
    })
    el.dispatchEvent(ev)
    return ev.defaultPrevented
  }

  /** 准备一个挂好的 FileTree,工作区根 = '/test/root',给定 entries,挂载后等待 readDir 完成。 */
  async function mountWithEntries(entries: DirEntry[]): Promise<ReturnType<typeof mount>> {
    const workspace = useWorkspaceStore()
    workspace.activeRoot = '/test/root'
    vi.mocked(readDir).mockResolvedValue(entries)
    const w = mount(FileTree, { attachTo: document.body })
    await flushPromises()
    await nextTick()
    return w
  }

  // ── 展开箭头:空目录也显示(v0.5.2) ──

  it('已加载且为空的子目录 → 仍显示展开箭头', async () => {
    // 根 = sub(目录) + note.md(过滤后剩 sub),并先展开 sub → readDir 返回空。
    // 期望:sub row 的箭头 SVG 仍渲染(空目录也保留展开 affordance)。
    const workspace = useWorkspaceStore()
    workspace.activeRoot = '/test/root'
    workspace.setDirExpanded('/test/root/sub', true)
    vi.mocked(readDir).mockImplementation(async (p) => {
      const path = typeof p === 'string' ? p : p.toString()
      if (path === '/test/root') return [entry('sub', true)]
      if (path === '/test/root/sub') return []
      return []
    })

    const wrapper = mount(FileTree, { attachTo: document.body })
    await flushPromises()
    await nextTick()
    await flushPromises()
    await nextTick()

    const subRow = findRowByName(wrapper, 'sub')!
    // 空目录(children = []) → 箭头 SVG 仍存在
    const arrowSvgs = subRow.element.querySelectorAll('span.size-4 > svg')
    expect(arrowSvgs.length).toBe(1)
    wrapper.unmount()
  })

  // ── v0.5.1 根节点纳入树 ──
  //
  // 之前根目录显示成 FileTree 顶部独立 label(不在树里),v0.5.1 改为 flatItems 第一行,
  // 可右键(走 rootContext 菜单)。其他子节点的行为完全没变。

  it('根节点作为 flatItems 第一行渲染(.group, 显示 workspace basename)', async () => {
    const wrapper = await mountWithEntries([entry('a.md', false)])
    const rows = wrapper.findAll('.group')
    // 根 row + a.md = 2
    expect(rows.length).toBe(2)
    // 根 row 排第一,text 含 workspace basename ("root")
    expect(rows[0].text()).toContain('root')
    expect(rows[0].attributes('title')).toBe('/test/root')
    wrapper.unmount()
  })

  it('右键根节点 → 根上下文菜单(4 项:新建文件 / 新建文件夹 / 复制路径 / 在资源管理器中显示)', async () => {
    const wrapper = await mountWithEntries([entry('a.md', false)])
    const rows = wrapper.findAll('.group')
    const rootRow = rows[0]
    triggerContextMenu(rootRow)
    await nextTick()

    const menu = document.body.querySelector('[data-tree-context-menu]')
    expect(menu).toBeTruthy()
    const items = menu!.querySelectorAll('button')
    expect(items.length).toBe(4)
    expect(items[0].textContent).toContain('新建文件')
    expect(items[1].textContent).toContain('新建文件夹')
    expect(items[2].textContent).toContain('复制路径')
    expect(items[3].textContent).toContain('在资源管理器中显示')
    wrapper.unmount()
  })

  it('点根节点 → 折叠 / 再点 → 展开(根可折叠,v0.5.1)', async () => {
    const wrapper = await mountWithEntries([entry('a.md', false)])
    // 默认展开:根 row + a.md = 2
    expect(wrapper.findAll('.group').length).toBe(2)

    const rootRow = wrapper.findAll('.group')[0]
    await rootRow.trigger('click')
    await flushPromises()
    // 折叠后:只剩根 row,a.md 不再渲染
    expect(wrapper.findAll('.group').length).toBe(1)

    await rootRow.trigger('click')
    await flushPromises()
    // 再次展开:回到 2 行
    expect(wrapper.findAll('.group').length).toBe(2)
    wrapper.unmount()
  })
})
