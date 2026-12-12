import { describe, expect, it } from 'vitest'
import {
  formatShortcutLabel,
  formatShortcutTokens,
  keyboardEventToKeySpec,
  matchesShortcutEvent,
  normalizeKeySpec,
} from '../shortcuts'

function makeKeyEvent(init: KeyboardEventInit): KeyboardEvent {
  return new KeyboardEvent('keydown', init)
}

describe('utils/shortcuts', () => {
  it('normalizes modifier ordering and trailing hyphen keys', () => {
    expect(normalizeKeySpec('Shift-Mod-P')).toBe('Mod-Shift-p')
    expect(normalizeKeySpec('Alt-Mod-H')).toBe('Mod-Alt-h')
    expect(normalizeKeySpec('Mod--')).toBe('Mod--')
    expect(normalizeKeySpec('Mod-Shift--')).toBe('Mod-Shift--')
    expect(normalizeKeySpec('f8')).toBe('F8')
  })

  it('converts KeyboardEvent to canonical keySpec and rejects bare typing keys', () => {
    // Windows / Linux
    expect(keyboardEventToKeySpec(makeKeyEvent({ key: 'k', code: 'KeyK', ctrlKey: true }), false)).toBe('Mod-k')
    expect(keyboardEventToKeySpec(makeKeyEvent({ key: 'P', code: 'KeyP', ctrlKey: true, shiftKey: true }), false)).toBe('Mod-Shift-p')
    expect(keyboardEventToKeySpec(makeKeyEvent({ key: 'ArrowUp', code: 'ArrowUp', altKey: true }), false)).toBe('Alt-ArrowUp')
    expect(keyboardEventToKeySpec(makeKeyEvent({ key: 'F8', code: 'F8' }), false)).toBe('F8')

    // macOS: Meta -> Mod, Ctrl -> Ctrl
    expect(keyboardEventToKeySpec(makeKeyEvent({ key: 'k', code: 'KeyK', metaKey: true }), true)).toBe('Mod-k')
    expect(keyboardEventToKeySpec(makeKeyEvent({ key: 'k', code: 'KeyK', ctrlKey: true }), true)).toBe('Ctrl-k')

    // Reject pure modifiers, Escape, and bare character keys
    expect(keyboardEventToKeySpec(makeKeyEvent({ key: 'Control', ctrlKey: true }), false)).toBeNull()
    expect(keyboardEventToKeySpec(makeKeyEvent({ key: 'Escape' }), false)).toBeNull()
    expect(keyboardEventToKeySpec(makeKeyEvent({ key: 'a', code: 'KeyA' }), false)).toBeNull()
    expect(keyboardEventToKeySpec(makeKeyEvent({ key: 'A', code: 'KeyA', shiftKey: true }), false)).toBeNull()
  })

  it('matches KeyboardEvent against keySpec including code fallback for shifted symbols', () => {
    expect(matchesShortcutEvent(makeKeyEvent({ key: 's', code: 'KeyS', ctrlKey: true }), 'Mod-s', false)).toBe(true)
    expect(matchesShortcutEvent(makeKeyEvent({ key: 's', code: 'KeyS', ctrlKey: true, shiftKey: true }), 'Mod-s', false)).toBe(false)
    expect(matchesShortcutEvent(makeKeyEvent({ key: '+', code: 'Equal', ctrlKey: true, shiftKey: true }), 'Mod-Shift-=', false)).toBe(true)
    expect(matchesShortcutEvent(makeKeyEvent({ key: '_', code: 'Minus', ctrlKey: true, shiftKey: true }), 'Mod-Shift--', false)).toBe(true)
    expect(matchesShortcutEvent(makeKeyEvent({ key: ')', code: 'Digit0', ctrlKey: true, shiftKey: true }), 'Mod-Shift-0', false)).toBe(true)
    expect(matchesShortcutEvent(makeKeyEvent({ key: 'F8' }), 'F8', false)).toBe(true)
    expect(matchesShortcutEvent(makeKeyEvent({ key: 'k', code: 'KeyK', metaKey: true }), 'Mod-k', true)).toBe(true)
    expect(matchesShortcutEvent(makeKeyEvent({ key: 'k', code: 'KeyK', ctrlKey: true }), 'Mod-k', true)).toBe(false)
  })

  it('formats tokens and compact labels per platform', () => {
    expect(formatShortcutTokens('Mod-Shift-p', false)).toEqual(['Ctrl', 'Shift', 'P'])
    expect(formatShortcutTokens('Mod-Shift-p', true)).toEqual(['⌘', '⇧', 'P'])
    expect(formatShortcutLabel('Alt-ArrowUp', false)).toBe('Alt+↑')
    expect(formatShortcutLabel('Mod-Alt-h', true)).toBe('⌘+⌥+H')
  })
})
