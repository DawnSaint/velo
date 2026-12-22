import { watch, onBeforeUnmount } from 'vue'
import { useEditorStore } from '@/stores/editor'
import { ensureTheme } from '@/lib/codeHighlight/codeBlockLangs'
import { writeThemeModeMirror } from '@/utils/themeBoot'
import { isThemeTransitionActive, suppressThemeTransitions } from '@/utils/themeTransition'

export function useThemeSync() {
  const store = useEditorStore()

  watch(
    () => store.themeMode,
    (mode) => writeThemeModeMirror(mode),
    { immediate: true, flush: 'sync' },
  )

  watch(
    () => store.darkMode,
    (val, oldVal) => {
      if (oldVal === undefined || isThemeTransitionActive()) {
        document.documentElement.classList.toggle('dark', val)
        return
      }
      suppressThemeTransitions(() => {
        document.documentElement.classList.toggle('dark', val)
      })
    },
    { immediate: true, flush: 'sync' },
  )

  watch(
    () => store.primaryColor,
    (color) => {
      document.documentElement.style.setProperty('--md-primary-color', color)
    },
    { immediate: true },
  )

  watch(
    [() => store.primaryColor, () => store.themeColorAffectsDoc],
    ([color, affects]) => {
      if (affects) document.documentElement.style.setProperty('--md-doc-primary-color', color)
      else document.documentElement.style.removeProperty('--md-doc-primary-color')
    },
    { immediate: true },
  )

  const darkMediaQuery = window.matchMedia('(prefers-color-scheme: dark)')
  store.systemDarkMode = darkMediaQuery.matches
  const onSystemThemeChange = (e: MediaQueryListEvent) => {
    store.setSystemDarkMode(e.matches)
  }
  darkMediaQuery.addEventListener('change', onSystemThemeChange)

  watch(
    () => store.fontSize,
    () => window.dispatchEvent(new CustomEvent('velo:font-size-change')),
  )

  watch(
    [() => store.fontFamily, () => store.fontMono],
    ([sans, mono]) => {
      document.documentElement.style.setProperty('--md-font-family', sans)
      document.documentElement.style.setProperty('--font-mono', mono)
    },
    { immediate: true },
  )

  function watchCodeThemes() {
    watch(
      () => [store.codeLightTheme, store.codeDarkTheme] as const,
      async ([light, dark]) => {
        await ensureTheme(light)
        await ensureTheme(dark)
      },
    )
  }

  onBeforeUnmount(() => {
    darkMediaQuery.removeEventListener('change', onSystemThemeChange)
  })

  return { watchCodeThemes }
}
