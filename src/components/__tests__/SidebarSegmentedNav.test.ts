import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, getActivePinia, setActivePinia, type Pinia } from 'pinia'
import SidebarSegmentedNav from '../Sidebar/SidebarSegmentedNav.vue'
import { useEditorStore } from '@/stores/editor'
import type { SidebarTab } from '@/stores/persistence'

function mountNav(active: SidebarTab | null = 'files') {
  return mount(SidebarSegmentedNav, {
    props: { active },
    global: {
      plugins: [getActivePinia() as Pinia],
    },
  })
}

describe('SidebarSegmentedNav', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('emits select with the clicked tab key', async () => {
    const wrapper = mountNav('files')

    await wrapper.get('[aria-label="工作区"]').trigger('click')
    await wrapper.get('[aria-label="大纲"]').trigger('click')
    await wrapper.get('[aria-label="全局搜索"]').trigger('click')
    await wrapper.get('[aria-label="版本历史"]').trigger('click')

    expect(wrapper.emitted('select')).toEqual([
      ['files'],
      ['outline'],
      ['search'],
      ['history'],
    ])
  })

  it('hides assets tab temporarily', () => {
    const wrapper = mountNav('files')

    expect(wrapper.find('[aria-label="资产"]').exists()).toBe(false)
  })

  it('marks the active tab as pressed', () => {
    const wrapper = mountNav('outline')

    expect(wrapper.get('[aria-label="大纲"]').attributes('aria-pressed')).toBe('true')
    expect(wrapper.get('[aria-label="工作区"]').attributes('aria-pressed')).toBe('false')
  })

  it('does not open a context menu on right-click', async () => {
    const wrapper = mountNav('files')

    await wrapper.get('nav').trigger('contextmenu')

    expect(wrapper.find('[role="menu"]').exists()).toBe(false)
    expect(wrapper.find('[role="menuitemcheckbox"]').exists()).toBe(false)
  })

  it('renders view items in the stored order', () => {
    const store = useEditorStore()
    store.reorderActivityBar('outline', 'files', 'before')
    const wrapper = mountNav('files')

    const labels = wrapper
      .findAll('[draggable="true"]')
      .map(b => b.attributes('aria-label'))
    expect(labels).toEqual(['大纲', '工作区', '全局搜索', '版本历史'])
  })

  it('allows drop on the nav gap (insertion line) without showing forbidden cursor', async () => {
    const store = useEditorStore()
    const wrapper = mountNav('files')
    const historyBtn = wrapper.get('[aria-label="版本历史"]')
    const outlineBtn = wrapper.get('[aria-label="大纲"]')
    const nav = wrapper.get('nav')

    const dataTransfer = {
      setData: () => {},
      effectAllowed: '',
      dropEffect: '',
    }

    await historyBtn.trigger('dragstart', { dataTransfer })
    await outlineBtn.trigger('dragover', { dataTransfer, clientX: 0 })

    // Hover directly on the <nav> gap where the blue insertion indicator sits
    const navDragEnterEvent = new Event('dragenter', { bubbles: true, cancelable: true })
    Object.defineProperty(navDragEnterEvent, 'dataTransfer', { value: dataTransfer })
    nav.element.dispatchEvent(navDragEnterEvent)

    expect(navDragEnterEvent.defaultPrevented).toBe(true)
    expect(dataTransfer.dropEffect).toBe('move')

    const navDragOverEvent = new Event('dragover', { bubbles: true, cancelable: true })
    Object.defineProperty(navDragOverEvent, 'dataTransfer', { value: dataTransfer })
    nav.element.dispatchEvent(navDragOverEvent)

    expect(navDragOverEvent.defaultPrevented).toBe(true)
    expect(dataTransfer.dropEffect).toBe('move')

    await nav.trigger('drop', { dataTransfer })
    expect(store.activityBarOrder).toEqual(['files', 'history', 'outline', 'search', 'assets'])
  })
})
