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

  it('hides a tab when the store marks it hidden', () => {
    const store = useEditorStore()
    store.toggleActivityBarHidden('outline')
    const wrapper = mountNav('files')

    expect(wrapper.find('[aria-label="大纲"]').exists()).toBe(false)
    expect(wrapper.find('[aria-label="工作区"]').exists()).toBe(true)
    expect(wrapper.find('[aria-label="全局搜索"]').exists()).toBe(true)
    expect(wrapper.find('[aria-label="资产"]').exists()).toBe(false)
    expect(wrapper.find('[aria-label="版本历史"]').exists()).toBe(true)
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
})
