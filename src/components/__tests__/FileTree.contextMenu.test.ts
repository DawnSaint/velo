import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { nextTick } from 'vue'

import { mount } from '@vue/test-utils'

import { createPinia, setActivePinia } from 'pinia'

import { useWorkspaceStore } from '@/stores/workspace'

import { useDocumentStore } from '@/stores/document'

import { useRecentFilesStore } from '@/stores/recentFiles'

import FileTree from '../Sidebar/FileTree.vue'

import { readDir, readTextFile, remove as fsRemove, writeTextFile } from '@tauri-apps/plugin-fs'

import { revealItemInDir } from '@tauri-apps/plugin-opener'

import { writeText } from '@tauri-apps/plugin-clipboard-manager'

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

describe("FileTree: 右键菜单与删除", () => {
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

  /** 拿 [data-inline-row] 当前活动的那一行(同时只会有一个行内编辑)。 */
  function activeInlineRow(): HTMLDivElement | null {
    return document.querySelector('[data-inline-row]') as HTMLDivElement | null
  }

  /** 拿行内 input(input 元素;新行和重命名行都用同一个 selector)。 */
  function activeInlineInput(): HTMLInputElement | null {
    const row = activeInlineRow()
    return row ? row.querySelector('input') as HTMLInputElement : null
  }

  // ── 菜单出现 / 关闭 ──

  it('右键 .md 文件行 → 菜单出现,7 个菜单项(不含新建文件/文件夹,含复制路径/相对路径)', async () => {
    const wrapper = await mountWithEntries([entry('note.md', false)])
    const menu = await openContextMenuOnRow(wrapper, 'note.md')
    expect(menu).toBeTruthy()
    const items = menu.querySelectorAll('button')
    // 在编辑器中打开 / 复制 / 复制路径 / 复制相对路径 / 重命名 / 删除 / 在资源管理器中显示 = 7
    expect(items.length).toBe(7)
    expect(items[0].textContent).toContain('在编辑器中打开')
    expect(items[1].textContent?.trim()).toBe('复制')
    expect(items[2].textContent).toContain('复制路径')
    expect(items[3].textContent).toContain('复制相对路径')
    expect(items[4].textContent).toContain('重命名')
    expect(items[5].textContent).toContain('删除')
    expect(items[6].textContent).toContain('在资源管理器中显示')

    wrapper.unmount()
  })

  it('点击「复制路径」与「复制相对路径」→ 写入剪贴板并关闭菜单', async () => {
    const wrapper = await mountWithDirImpl(
      [entry('sub', true)],
      (p) => p === '/test/root/sub' ? [entry('nested.md', false)] : [],
    )
    await expandDir(wrapper, 'sub')

    // 复制路径
    await openContextMenuOnRow(wrapper, 'nested.md')
    const copyPathBtn = document.body.querySelector('[data-testid="ctx-copy-path"]') as HTMLButtonElement
    expect(copyPathBtn).toBeTruthy()
    await copyPathBtn.click()
    await flushPromises()
    expect(writeText).toHaveBeenCalledWith('/test/root/sub/nested.md')
    expect(document.body.querySelector('[data-tree-context-menu]')).toBeFalsy()

    // 复制相对路径
    await openContextMenuOnRow(wrapper, 'nested.md')
    const copyRelBtn = document.body.querySelector('[data-testid="ctx-copy-relative-path"]') as HTMLButtonElement
    expect(copyRelBtn).toBeTruthy()
    await copyRelBtn.click()
    await flushPromises()
    expect(writeText).toHaveBeenCalledWith('sub/nested.md')
    expect(document.body.querySelector('[data-tree-context-menu]')).toBeFalsy()

    wrapper.unmount()
  })

  it('右键目录行 → 菜单出现,8 个菜单项(含"在新窗口中打开"/"在此文件夹中搜索"和"复制",删除可用)', async () => {
    // 工作区根不进 flatItems 视图(模板注释:不显示根节点本身);
    // 子目录右键应能"在新窗口中打开" + 删除可用(disabled 属性已移除)。
    // v0.6.0 在"在新窗口中打开"之后追加了"在此文件夹中搜索",菜单项 7 → 8。
    const wrapper = await mountWithEntries([entry('sub', true)])
    const menu = await openContextMenuOnRow(wrapper, 'sub')
    const items = menu.querySelectorAll('button')
    expect(items.length).toBe(8)
    expect(items[0].textContent).toContain('在新窗口中打开')
    expect(items[1].textContent).toContain('在此文件夹中搜索')
    expect(items[2].textContent).toContain('新建文件')
    expect(items[3].textContent).toContain('新建文件夹')
    expect(items[4].textContent).toContain('复制')
    expect(items[5].textContent).toContain('重命名')
    const deleteBtn = items[6] as HTMLButtonElement
    expect(deleteBtn.disabled).toBe(false)
    wrapper.unmount()
  })

  it('Escape 关闭菜单', async () => {
    const wrapper = await mountWithEntries([entry('note.md', false)])
    await openContextMenuOnRow(wrapper, 'note.md')
    expect(document.body.querySelector('[data-tree-context-menu]')).toBeTruthy()

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(document.body.querySelector('[data-tree-context-menu]')).toBeFalsy()
    wrapper.unmount()
  })

  // ── 「在资源管理器中显示」 ──

  it('点击「在资源管理器中显示」→ revealItemInDir 调用 + 菜单关闭', async () => {
    const wrapper = await mountWithEntries([entry('note.md', false)])
    await openContextMenuOnRow(wrapper, 'note.md')

    const revealBtn = Array.from(document.body.querySelectorAll('[data-tree-context-menu] button'))
      .find(b => b.textContent?.includes('在资源管理器中显示')) as HTMLButtonElement
    expect(revealBtn).toBeTruthy()
    await revealBtn.click()
    await flushPromises()

    expect(revealItemInDir).toHaveBeenCalledWith('/test/root/note.md')
    expect(document.body.querySelector('[data-tree-context-menu]')).toBeFalsy()
    wrapper.unmount()
  })

  // ── 「删除」必弹 confirm,cancel 不调 fs.remove ──

  it('点击「删除」+ confirm 取消 → remove 未调用,菜单关闭', async () => {
    const wrapper = await mountWithEntries([entry('note.md', false)])
    await openContextMenuOnRow(wrapper, 'note.md')

    confirmAsk.mockResolvedValue(false)
    const deleteBtn = Array.from(document.body.querySelectorAll('[data-tree-context-menu] button'))
      .find(b => b.textContent?.includes('删除')) as HTMLButtonElement
    await deleteBtn.click()
    await flushPromises()

    expect(confirmAsk).toHaveBeenCalledTimes(1)
    expect(fsRemove).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('点击「删除」+ confirm 接受 → remove 调用 + refreshDir(父目录)', async () => {
    const wrapper = await mountWithEntries([entry('note.md', false)])
    await openContextMenuOnRow(wrapper, 'note.md')

    confirmAsk.mockResolvedValue(true)
    const deleteBtn = Array.from(document.body.querySelectorAll('[data-tree-context-menu] button'))
      .find(b => b.textContent?.includes('删除')) as HTMLButtonElement
    await deleteBtn.click()
    await flushPromises()

    expect(confirmAsk).toHaveBeenCalledTimes(1)
    expect(fsRemove).toHaveBeenCalledWith('/test/root/note.md', { recursive: false })
    expect(readDir).toHaveBeenCalledTimes(2) // 1 = initial mount, 2 = refreshDir after delete
    wrapper.unmount()
  })

  it('删除当前打开文件 → loadContent 触发关闭(currentFilePath → null)', async () => {
    const wrapper = await mountWithEntries([entry('note.md', false)])
    const docStore = useDocumentStore()
    // 假装用户已经打开了 note.md 且 dirty
    docStore.loadContent('# hello', '/test/root/note.md')
    docStore.content = '# dirty content'
    expect(docStore.dirty).toBe(true)

    await openContextMenuOnRow(wrapper, 'note.md')

    confirmAsk.mockResolvedValue(true)
    const deleteBtn = Array.from(document.body.querySelectorAll('[data-tree-context-menu] button'))
      .find(b => b.textContent?.includes('删除')) as HTMLButtonElement
    await deleteBtn.click()
    await flushPromises()

    // dirty 删除 → confirm 文案含"未保存" + "将丢失"
    const confirmMsg = confirmAsk.mock.calls[0]?.[0]?.message as string
    expect(confirmMsg).toContain('未保存')
    expect(confirmMsg).toContain('将丢失')
    // 联动:loadContent('', null) → currentFilePath 清空
    expect(docStore.currentFilePath).toBeNull()
    wrapper.unmount()
  })

  it('删除文件后同步清理全局最近文件', async () => {
    const recent = useRecentFilesStore()
    recent.loadFrom({
      version: 1,
      entries: [
        { path: '/test/root/note.md', openedAt: 2 },
        { path: '/test/root/keep.md', openedAt: 1 },
      ],
    })
    const wrapper = await mountWithEntries([entry('note.md', false), entry('keep.md', false)])
    await openContextMenuOnRow(wrapper, 'note.md')

    confirmAsk.mockResolvedValue(true)
    const deleteBtn = Array.from(document.body.querySelectorAll('[data-tree-context-menu] button'))
      .find(b => b.textContent?.includes('删除')) as HTMLButtonElement
    await deleteBtn.click()
    await flushPromises()

    expect(recent.entries.map(e => e.path)).toEqual(['/test/root/keep.md'])
    wrapper.unmount()
  })

  it('靠近视口底部的条目右键 → 菜单向上翻转且底边紧贴点击位置（无二次偏移）', async () => {
    const origInnerHeight = window.innerHeight
    const origInnerWidth = window.innerWidth
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true })
    Object.defineProperty(window, 'innerWidth', { value: 1200, configurable: true })
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.hasAttribute('data-tree-context-menu')) {
        return { top: 0, left: 0, right: 192, bottom: 280, width: 192, height: 280, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
      }
      return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
    })

    try {
      const wrapper = await mountWithEntries([entry('note.md', false)])
      const row = findRowByName(wrapper, 'note.md')!
      triggerContextMenu(row, 120, 760)
      await nextTick()

      const menu = document.body.querySelector('[data-tree-context-menu]') as HTMLElement
      expect(menu).toBeTruthy()
      // 760 + 280 > 800 - 8 → 向上翻转至 760 - 280 = 480px，底边恰好贴齐 760px
      expect(menu.style.top).toBe('480px')
      expect(menu.style.left).toBe('120px')
      wrapper.unmount()
    }
    finally {
      rectSpy.mockRestore()
      Object.defineProperty(window, 'innerHeight', { value: origInnerHeight, configurable: true })
      Object.defineProperty(window, 'innerWidth', { value: origInnerWidth, configurable: true })
    }
  })

  // ── 容器空白处右键 → 根目录上下文菜单(v0.5.1) ──

  it('容器空白处右键 → 菜单显示 4 项(新建文件 / 新建文件夹 / 复制路径 / 在资源管理器中显示,无重命名/删除)', async () => {
    const wrapper = await mountWithEntries([entry('note.md', false)])
    // 容器空白 = FileTree 根 div 内"min-h-0 flex-1 ..."的滚动容器 div,@contextmenu.self 在它上
    // findAll('div').filter 找有 @drop.self 标记的可能脆;直接在 row 之外的 listing 容器派发
    const container = wrapper.find('[class*="overflow-y-auto"]').element as HTMLElement
    const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 20 })
    container.dispatchEvent(ev)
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

  it('容器空白处右键 → 「新建文件」在工作区根目录创建', async () => {
    const wrapper = await mountWithEntries([entry('sub', true)])
    const container = wrapper.find('[class*="overflow-y-auto"]').element as HTMLElement
    const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 20 })
    container.dispatchEvent(ev)
    await nextTick()

    const newFileBtn = Array.from(document.body.querySelectorAll('[data-tree-context-menu] button'))
      .find(b => b.textContent?.includes('新建文件')) as HTMLButtonElement
    await newFileBtn.click()
    await nextTick()

    const input = activeInlineInput()!
    input.value = 'rootfile'
    input.dispatchEvent(new Event('input'))
    await nextTick()
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await flushPromises()

    expect(writeTextFile).toHaveBeenCalledWith('/test/root/rootfile.md', '')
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
})
