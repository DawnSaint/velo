import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { nextTick } from 'vue'

import { mount } from '@vue/test-utils'

import { createPinia, setActivePinia } from 'pinia'

import { useWorkspaceStore } from '@/stores/workspace'

import { useNotifyStore } from '@/stores/notify'

import FileTree from '../Sidebar/FileTree.vue'

import { vVeloScroll } from '@/directives/veloScroll'

import { copyFile, readDir, readTextFile } from '@tauri-apps/plugin-fs'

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

/** 按 title(全路径)精确匹配行 —— 同名文件/目录在不同层级时,按 text 包含匹配会误中。 */
function findRowByTitle(wrapper: ReturnType<typeof mount>, title: string) {
  const row = wrapper.findAll('.group').find(r => r.attributes('title') === title)
  if (!row) throw new Error(`row not found by title=${title}`)
  return row
}

describe("FileTree: 复制粘贴与滚动交互", () => {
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

  /** 在指定 row 上右键,触发菜单;return 菜单 div(已 querySelector 出来)。
   *  rowName = 行名字符串,按 text 包含匹配(单层场景够用)。 */
  async function openContextMenuOnRow(wrapper: ReturnType<typeof mount>, rowName: string) {
    const row = findRowByName(wrapper, rowName)
    expect(row).toBeTruthy()
    triggerContextMenu(row!)
    await nextTick()
    return document.body.querySelector('[data-tree-context-menu]') as HTMLDivElement
  }

  /** 在指定 .group 行 wrapper 上右键(精确,同名多层级时用)。 */
  async function openContextMenuOnRowEl(row: ReturnType<typeof findRowByName>) {
    triggerContextMenu(row)
    await nextTick()
    return document.body.querySelector('[data-tree-context-menu]') as HTMLDivElement
  }

  /** 拿 [data-inline-row] 当前活动的那一行(同时只会有一个行内编辑)。 */
  function activeInlineRow(): HTMLDivElement | null {
    return document.querySelector('[data-inline-row]') as HTMLDivElement | null
  }

  /** 拿行内 input(input 元素;新行和重命名行都用同一个 selector)。 */
  function activeInlineInput(): HTMLInputElement | null {
    const row = activeInlineRow()
    return row ? row.querySelector('input') as HTMLInputElement : null
  }

  // ── 复制 / 粘贴(v0.5.x) ──

  it('点击「复制」→ 剪贴板记录源路径(菜单「粘贴」随后可见)', async () => {
    const wrapper = await mountWithEntries([entry('note.md', false), entry('other.md', false)])
    // 初始:菜单无「粘贴」(clipboard 空)
    let menu = await openContextMenuOnRow(wrapper, 'other.md')
    expect(Array.from(menu.querySelectorAll('button')).some(b => b.textContent?.includes('粘贴'))).toBe(false)

    // 右键 note.md → 复制
    menu = await openContextMenuOnRow(wrapper, 'note.md')
    const copyBtn = Array.from(menu.querySelectorAll('button'))
      .find(b => b.textContent?.includes('复制')) as HTMLButtonElement
    expect(copyBtn).toBeTruthy()
    await copyBtn.click()
    await nextTick()

    // 再右键 other.md → 菜单出现「粘贴」
    menu = await openContextMenuOnRow(wrapper, 'other.md')
    const pasteBtn = Array.from(menu.querySelectorAll('button'))
      .find(b => b.textContent?.includes('粘贴')) as HTMLButtonElement
    expect(pasteBtn).toBeTruthy()
    wrapper.unmount()
  })

  // 展开目录(走真实路径:点击展开箭头,让 loadDirChildren 跑起来)。
  async function expandDir(wrapper: ReturnType<typeof mount>, dirName: string) {
    const row = findRowByName(wrapper, dirName)!
    await row.trigger('click')
    await flushPromises()
    await nextTick()
    await flushPromises()
    await nextTick()
  }

  /** 手动挂载:先设 readDir mock 实现(path 分发),再 mount;避免 mountWithEntries 的 mockResolvedValue 覆盖。 */
  async function mountWithDirImpl(rootEntries: DirEntry[], dirImpl: (path: string) => DirEntry[]): Promise<ReturnType<typeof mount>> {
    const workspace = useWorkspaceStore()
    workspace.activeRoot = '/test/root'
    vi.mocked(readDir).mockImplementation(async (p: unknown) => {
      const path = typeof p === 'string' ? p : p?.toString() ?? ''
      if (path === '/test/root') return rootEntries
      return dirImpl(path)
    })
    const w = mount(FileTree, { attachTo: document.body })
    await flushPromises()
    await nextTick()
    return w
  }

  it('复制文件 → 粘贴到兄弟目录 → fs.copyFile 调用 + 刷新目标', async () => {
    const w = await mountWithDirImpl(
      [entry('a.md', false), entry('sub', true)],
      () => [],
    )
    await expandDir(w, 'sub')

    // 复制根级 a.md(用 title 精确匹配,避免误中 sub 下的同名文件)
    let menu = await openContextMenuOnRowEl(findRowByTitle(w, '/test/root/a.md'))
    const copyBtn = Array.from(menu.querySelectorAll('button'))
      .find(b => b.textContent?.includes('复制')) as HTMLButtonElement
    await copyBtn.click()
    await nextTick()

    // 右键 sub 目录 → 粘贴
    menu = await openContextMenuOnRow(w, 'sub')
    const pasteBtn = Array.from(menu.querySelectorAll('button'))
      .find(b => b.textContent?.includes('粘贴')) as HTMLButtonElement
    expect(pasteBtn).toBeTruthy()
    await pasteBtn.click()
    await flushPromises()

    expect(copyFile).toHaveBeenCalledWith('/test/root/a.md', '/test/root/sub/a.md')
    w.unmount()
  })

  it('粘贴时目标已有同名项 → uniqueName 自动重命名(加" 副本")', async () => {
    const w = await mountWithDirImpl(
      [entry('a.md', false), entry('sub', true)],
      (path) => path === '/test/root/sub' ? [entry('a.md', false)] : [],
    )
    await expandDir(w, 'sub')

    let menu = await openContextMenuOnRowEl(findRowByTitle(w, '/test/root/a.md'))
    const copyBtn = Array.from(menu.querySelectorAll('button'))
      .find(b => b.textContent?.includes('复制')) as HTMLButtonElement
    await copyBtn.click()
    await nextTick()

    menu = await openContextMenuOnRow(w, 'sub')
    const pasteBtn = Array.from(menu.querySelectorAll('button'))
      .find(b => b.textContent?.includes('粘贴')) as HTMLButtonElement
    await pasteBtn.click()
    await flushPromises()

    expect(copyFile).toHaveBeenCalledWith('/test/root/a.md', '/test/root/sub/a 副本.md')
    w.unmount()
  })

  it('粘贴目录到自身子目录 → 拒绝 + 弹 Toast warning', async () => {
    const notify = useNotifyStore()
    const warnSpy = vi.spyOn(notify, 'warning')
    const w = await mountWithDirImpl(
      [entry('parent', true)],
      (path) => path === '/test/root/parent' ? [entry('child', true)] : [],
    )
    await expandDir(w, 'parent')

    // 复制 parent
    let menu = await openContextMenuOnRow(w, 'parent')
    const copyBtn = Array.from(menu.querySelectorAll('button'))
      .find(b => b.textContent?.includes('复制')) as HTMLButtonElement
    await copyBtn.click()
    await nextTick()

    // 右键 child → 粘贴
    menu = await openContextMenuOnRow(w, 'child')
    const pasteBtn = Array.from(menu.querySelectorAll('button'))
      .find(b => b.textContent?.includes('粘贴')) as HTMLButtonElement
    await pasteBtn.click()
    await flushPromises()

    expect(copyFile).not.toHaveBeenCalled()
    expect(warnSpy).toHaveBeenCalledWith('不能将目录粘贴到自身或其子目录')
    w.unmount()
  })

  it('吸附的目录头右键 → 阻止原生菜单并弹出文件树右键菜单', async () => {
    const w = await mountWithDirImpl(
      [entry('docs', true), entry('a.md', false), entry('b.md', false), entry('c.md', false)],
      (path) => path === '/test/root/docs' ? [entry('doc1.md', false), entry('doc2.md', false)] : [],
    )
    await expandDir(w, 'docs')

    const scrollContainer = w.find('.overflow-y-auto').element as HTMLElement
    Object.defineProperty(scrollContainer, 'clientHeight', { value: 120, configurable: true })
    scrollContainer.scrollTop = 60
    scrollContainer.dispatchEvent(new Event('scroll'))
    await new Promise(resolve => requestAnimationFrame(resolve))
    await nextTick()

    const stickyRows = w.findAll('.sticky-row > div')
    expect(stickyRows.length).toBeGreaterThanOrEqual(2)

    // 吸附的根行右键 → 弹根上下文菜单(新建文件 / 新建文件夹)
    const rootPrevented = triggerContextMenu(stickyRows[0])
    await nextTick()
    expect(rootPrevented).toBe(true)
    let menu = document.body.querySelector('[data-tree-context-menu]') as HTMLDivElement
    expect(menu).toBeTruthy()
    expect(menu.textContent).toContain('新建文件')
    expect(menu.textContent).not.toContain('重命名')

    // 吸附的子目录行右键 → 弹完整目录上下文菜单
    const subPrevented = triggerContextMenu(stickyRows[1])
    await nextTick()
    expect(subPrevented).toBe(true)
    menu = document.body.querySelector('[data-tree-context-menu]') as HTMLDivElement
    expect(menu).toBeTruthy()
    expect(menu.textContent).toContain('在新窗口中打开')
    expect(menu.textContent).toContain('重命名')

    w.unmount()
  })

  it('hover 右键菜单时视作 hover 工作面板:根行快捷按钮与浮动滚动条保持显示', async () => {
    const workspace = useWorkspaceStore()
    workspace.activeRoot = '/test/root'
    vi.mocked(readDir).mockResolvedValue([entry('note.md', false)])

    const w = mount(FileTree, {
      attachTo: document.body,
      global: { directives: { 'velo-scroll': vVeloScroll } },
    })
    await flushPromises()
    await nextTick()

    const scrollEl = w.find('.overflow-y-auto').element as HTMLElement
    Object.defineProperty(scrollEl, 'scrollHeight', { value: 400, configurable: true })
    Object.defineProperty(scrollEl, 'clientHeight', { value: 120, configurable: true })
    const thumb = scrollEl.querySelector('.velo-scroll-thumb') as HTMLDivElement
    expect(thumb).toBeTruthy()

    const treeRoot = w.find('div')

    // 先 hover 工作面板与滚动容器 → 快捷按钮与滚动条显示
    await treeRoot.trigger('mouseenter')
    scrollEl.dispatchEvent(new MouseEvent('mouseenter'))
    await nextTick()
    const actionsEl = w.find('[data-testid="root-action-new-file"]').element.parentElement!
    expect(actionsEl.classList.contains('opacity-100')).toBe(true)
    expect(thumb.classList.contains('velo-scroll-thumb-visible')).toBe(true)

    // 打开右键菜单,鼠标离开工作面板进入右键菜单 → 快捷按钮与滚动条仍保持显示
    const menu = await openContextMenuOnRow(w, 'note.md')
    await treeRoot.trigger('mouseleave')
    scrollEl.dispatchEvent(new MouseEvent('mouseleave'))
    menu.dispatchEvent(new MouseEvent('mouseenter'))
    await nextTick()
    expect(actionsEl.classList.contains('opacity-100')).toBe(true)
    expect(thumb.classList.contains('velo-scroll-thumb-visible')).toBe(true)

    // 鼠标离开右键菜单 → 两者恢复隐藏
    menu.dispatchEvent(new MouseEvent('mouseleave'))
    await nextTick()
    expect(actionsEl.classList.contains('opacity-100')).toBe(false)
    expect(thumb.classList.contains('velo-scroll-thumb-visible')).toBe(false)

    w.unmount()
  })

  it('根节点折叠时点击新增文件夹 → 自动展开并显示带 placeholder 的行内输入框', async () => {
    const w = await mountWithEntries([entry('a.md', false)])

    // 点击根行折叠
    const rootRow = w.findAll('.group')[0]
    await rootRow.trigger('click')
    await flushPromises()
    await nextTick()
    expect(w.findAll('.group').length).toBe(1)

    // 点击根行「新建文件夹」快捷按钮
    const newDirBtn = w.find('[data-testid="root-action-new-dir"]')
    await newDirBtn.trigger('click')
    await flushPromises()
    await nextTick()
    await nextTick()

    // 根节点已自动展开,子项与新建输入框均可见
    expect(w.findAll('.group').length).toBe(2)
    const input = activeInlineInput()
    expect(input).toBeTruthy()
    expect(input!.placeholder).toBe('未命名文件夹')
    expect(document.activeElement).toBe(input)
    w.unmount()
  })

  it('虚拟滚动下新建行超出视口 → 自动滚动到新建输入框并聚焦', async () => {
    const many = Array.from({ length: 30 }, (_, i) => entry(`doc-${String(i).padStart(2, '0')}.md`, false))
    const w = await mountWithEntries(many)

    const scrollContainer = w.find('.overflow-y-auto').element as HTMLElement
    Object.defineProperty(scrollContainer, 'clientHeight', { value: 120, configurable: true })
    scrollContainer.scrollTop = 0
    scrollContainer.dispatchEvent(new Event('scroll'))
    await new Promise(resolve => requestAnimationFrame(resolve))
    await nextTick()

    // 点击根行「新建文件」快捷按钮 → 新建行追加在 30 个文件之后(远超 120px 视口)
    await w.find('[data-testid="root-action-new-file"]').trigger('click')
    await flushPromises()
    await nextTick()
    await nextTick()

    expect(scrollContainer.scrollTop).toBeGreaterThan(0)
    const input = activeInlineInput()
    expect(input).toBeTruthy()
    expect(input!.placeholder).toBe('未命名')
    expect(document.activeElement).toBe(input)
    w.unmount()
  })
})
