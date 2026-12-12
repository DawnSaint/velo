import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { getActiveShortcutOverrides, useShortcutsStore } from '../shortcuts'

describe('stores/shortcuts', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    useShortcutsStore().resetAll()
  })

  it('returns default bindings and tracks overrides on replace/add/remove/reset', () => {
    const store = useShortcutsStore()
    expect(store.getBindings('file.save')).toEqual(['Mod-s'])
    expect(store.hasCustomizations).toBe(false)

    store.replaceBinding('file.save', 0, 'Mod-Shift-s')
    expect(store.getBindings('file.save')).toEqual(['Mod-Shift-s'])
    expect(store.isModified('file.save')).toBe(true)
    expect(store.hasCustomizations).toBe(true)
    expect(getActiveShortcutOverrides()['file.save']).toEqual(['Mod-Shift-s'])

    store.addBinding('file.save', 'Mod-Alt-s')
    expect(store.getBindings('file.save')).toEqual(['Mod-Shift-s', 'Mod-Alt-s'])

    store.removeBinding('file.save', 0)
    expect(store.getBindings('file.save')).toEqual(['Mod-Alt-s'])

    store.removeBinding('file.save', 0)
    expect(store.getBindings('file.save')).toEqual([])
    expect(store.formatPrimaryShortcut('file.save')).toBeUndefined()

    store.resetAction('file.save')
    expect(store.getBindings('file.save')).toEqual(['Mod-s'])
    expect(store.isModified('file.save')).toBe(false)
    expect(store.hasCustomizations).toBe(false)
  })

  it('detects conflicts across actions and supports unbinding conflicting key', () => {
    const store = useShortcutsStore()
    const conflict = store.findConflict('Mod-p', 'file.new')
    expect(conflict?.id).toBe('workspace.quickOpen')
    expect(store.findConflict('Mod-p', 'workspace.quickOpen')).toBeNull()

    store.unbindKey('workspace.quickOpen', 'Mod-p')
    expect(store.getBindings('workspace.quickOpen')).toEqual([])
    expect(store.findConflict('Mod-p', 'file.new')).toBeNull()
  })

  it('hydrates and snapshots overrides defensively', () => {
    const store = useShortcutsStore()
    store.hydrateSettings({
      'file.save': ['Mod-Alt-s', 'Mod-Alt-s'],
      'file.open': ['Mod-o'], // equals default -> pruned
      'unknown.action': ['Mod-q'], // unknown -> ignored
      'workspace.quickOpen': [], // explicit unbind -> preserved
    })

    expect(store.getBindings('file.save')).toEqual(['Mod-Alt-s'])
    expect(store.isModified('file.open')).toBe(false)
    expect(store.getBindings('workspace.quickOpen')).toEqual([])

    expect(store.snapshotSettings()).toEqual({
      'file.save': ['Mod-Alt-s'],
      'workspace.quickOpen': [],
    })

    store.resetAll()
    expect(store.snapshotSettings()).toBeUndefined()
  })
})
