import { ref, provide, type Ref } from 'vue'
import { useDocumentStore } from '@/stores/document'
import type { WysiwygEditorHandle } from '@/components/editor/types'
import { createCmBackend } from '@/components/editor/findreplace/cmBackend'
import { findIntentKey } from '@/components/editor/findreplace/findIntent'
import type SourceModeEditor from '@/components/SourceModeEditor.vue'

interface UseFindStateOptions {
  editorRef: Ref<WysiwygEditorHandle | null>
  srcRef: Ref<InstanceType<typeof SourceModeEditor> | null>
  settingsOpen: Ref<boolean>
}

export function useFindState({ editorRef, srcRef, settingsOpen }: UseFindStateOptions) {
  const documentStore = useDocumentStore()

  const findOpen = ref(false)
  const findQuery = ref('')
  const findReplacement = ref('')
  const findCaseSensitive = ref(false)
  const findWholeWord = ref(false)
  const findRegex = ref(false)
  const findShowReplace = ref(false)

  provide(findIntentKey, {
    query: findQuery,
    replacement: findReplacement,
    caseSensitive: findCaseSensitive,
    wholeWord: findWholeWord,
    regex: findRegex,
    showReplace: findShowReplace,
  })

  function activeBackend() {
    if (documentStore.sourceMode) {
      const v = srcRef.value?.view
      return v ? createCmBackend(v) : null
    }
    return editorRef.value?.getFindBackend() ?? null
  }

  function currentSelectionText(): string {
    const be = activeBackend()
    return be ? be.getSelectionText() : ''
  }

  function openFindPanel(showReplace: boolean) {
    if (settingsOpen.value) {
      document.querySelector<HTMLInputElement>('[data-settings-search-input]')?.focus()
      return
    }
    const sel = currentSelectionText()
    if (!findOpen.value) {
      findQuery.value = sel
      findReplacement.value = ''
      findCaseSensitive.value = false
      findWholeWord.value = false
      findRegex.value = false
      findShowReplace.value = showReplace
      findOpen.value = true
    } else {
      findQuery.value = sel
    }
  }

  function openFind() {
    openFindPanel(false)
  }

  function openReplace() {
    openFindPanel(true)
  }

  return {
    findOpen,
    activeBackend,
    currentSelectionText,
    openFind,
    openReplace,
  }
}
