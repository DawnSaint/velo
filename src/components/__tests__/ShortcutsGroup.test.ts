import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import ShortcutsGroup from '../settings/groups/ShortcutsGroup.vue'
import { useShortcutsStore } from '@/stores/shortcuts'

describe('ShortcutsGroup', () => {
  let wrapper: VueWrapper | null = null

  beforeEach(() => {
    setActivePinia(createPinia())
    useShortcutsStore().resetAll()
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
  })

  it('filters shortcuts by label, keyword, and key text', async () => {
    wrapper = mount(ShortcutsGroup)
    const input = wrapper.get('[data-testid="shortcuts-search-input"]')

    await input.setValue('快速打开')
    expect(wrapper.find('[data-testid="shortcut-row-workspace.quickOpen"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="shortcut-row-file.save"]').exists()).toBe(false)

    await input.setValue('nonexistent-xyz')
    expect(wrapper.find('[data-testid="shortcuts-empty"]').exists()).toBe(true)
  })

  it('records a new shortcut on pill click and cancels cleanly on Escape', async () => {
    const store = useShortcutsStore()
    wrapper = mount(ShortcutsGroup)

    // Start recording for file.save, then cancel with Escape
    await wrapper.get('[data-testid="shortcut-pill-file.save-0"]').trigger('click')
    expect(store.isRecording).toBe(true)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    await wrapper.vm.$nextTick()
    expect(store.isRecording).toBe(false)
    expect(store.getBindings('file.save')).toEqual(['Mod-s'])

    // Record a non-conflicting key
    await wrapper.get('[data-testid="shortcut-pill-file.save-0"]').trigger('click')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'y', code: 'KeyY', ctrlKey: true, altKey: true, cancelable: true }))
    await wrapper.vm.$nextTick()
    expect(store.isRecording).toBe(false)
    expect(store.getBindings('file.save')).toEqual(['Mod-Alt-y'])
    expect(wrapper.find('[data-testid="shortcuts-reset-all"]').exists()).toBe(true)
  })

  it('shows conflict banner when recording an occupied shortcut and replaces on confirm', async () => {
    const store = useShortcutsStore()
    wrapper = mount(ShortcutsGroup)

    await wrapper.get('[data-testid="shortcut-pill-file.save-0"]').trigger('click')
    // Mod-p is bound to workspace.quickOpen
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', code: 'KeyP', ctrlKey: true, cancelable: true }))
    await wrapper.vm.$nextTick()

    expect(wrapper.find('[data-testid="shortcut-conflict-banner"]').exists()).toBe(true)
    expect(store.getBindings('file.save')).toEqual(['Mod-s'])

    await wrapper.get('[data-testid="shortcut-conflict-replace"]').trigger('click')
    expect(store.getBindings('file.save')).toEqual(['Mod-p'])
    expect(store.getBindings('workspace.quickOpen')).toEqual([])
  })

  it('deletes a binding to show unbound state and resets all to defaults', async () => {
    const store = useShortcutsStore()
    wrapper = mount(ShortcutsGroup)

    await wrapper.get('[data-testid="shortcut-delete-file.save-0"]').trigger('click')
    expect(store.getBindings('file.save')).toEqual([])
    expect(wrapper.find('[data-testid="shortcut-unbound-file.save"]').exists()).toBe(true)

    await wrapper.get('[data-testid="shortcuts-reset-all"]').trigger('click')
    expect(store.getBindings('file.save')).toEqual(['Mod-s'])
    expect(wrapper.find('[data-testid="shortcuts-reset-all"]').exists()).toBe(false)
  })
})
