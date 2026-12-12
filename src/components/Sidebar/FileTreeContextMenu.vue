<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from '@/i18n'
import ContextMenuShell from '../ContextMenuShell.vue'
import { MD_EXT_RE, isImageName } from './treeUtils'

const { t } = useI18n()

interface ContextMenuNode {
  name: string
  fullPath: string
  isDir: boolean
}

const props = defineProps<{
  /** 视口坐标(mouseEvent.clientX/Y) */
  x: number
  y: number
  /** 触发菜单的节点;业务参数(操作函数)由父组件捕获。
   *  工作区根行不会弹菜单(由 FileTree 拦掉),组件内不再处理 isRoot 分支。 */
  node: ContextMenuNode
  /** 「根目录 / 空白处右键」:不显示「在编辑器中打开」「在新窗口中打开」「复制」「重命名」「删除」,
   *  保留新建 / 粘贴 / 复制路径 / 在资源管理器中显示。 */
  rootContext?: boolean
  /** 节点右键时「粘贴」是否可用(clipboard 非空);rootContext 下恒显示。 */
  canPaste?: boolean
}>()

const emit = defineEmits<{
  /** .md 文件:在编辑器中打开(顶部新增项,与 onFileClick 同语义) */
  (e: 'open-in-editor'): void
  /** 图片文件:lightbox 预览(与单击图片行同语义) */
  (e: 'preview'): void
  /** 目录:在新窗口中把该目录作为工作区根打开(顶部新增项) */
  (e: 'open-as-workspace'): void
  /** 目录:在该目录子树里打开工作区搜索(把该目录设为 scope)。仅非根目录显示 */
  (e: 'search-in-folder'): void
  (e: 'new-file'): void
  (e: 'new-dir'): void
  /** 复制当前节点(文件 / 目录都可) —— 仅非根节点显示 */
  (e: 'copy'): void
  /** 文件:复制绝对路径 / 相对于工作区根的路径 */
  (e: 'copy-path'): void
  (e: 'copy-relative-path'): void
  /** 把已复制的节点粘贴到当前目标目录 —— rootContext(根目录空白处右键)恒显示;
   *  节点右键仅在 clipboard 非空时显示(由 canPaste prop 控制)。 */
  (e: 'paste'): void
  (e: 'rename'): void
  (e: 'delete'): void
  (e: 'reveal'): void
  (e: 'mouseenter'): void
  (e: 'mouseleave'): void
}>()

/** 是否允许粘贴:需 clipboard 非空(rootContext 与 节点右键一致,都要求 canPaste)。 */
const canPaste = computed(() => !!props.canPaste)

/** .md 文件才显示"在编辑器中打开";图片显示"预览"(lightbox)。 */
const showOpenInEditor = computed(() => !props.rootContext && !props.node.isDir && MD_EXT_RE.test(props.node.name))
const showPreview = computed(() => !props.rootContext && !props.node.isDir && isImageName(props.node.name))
const showOpenAsWorkspace = computed(() => !props.rootContext && props.node.isDir)
const showSearchInFolder = computed(() => !props.rootContext && props.node.isDir)
/** 新建文件 / 新建文件夹仅在目录或空白处/根目录显示,文件行不显示 */
const showNew = computed(() => !!props.rootContext || props.node.isDir)
/** 复制路径 / 复制相对路径仅在文件行显示(根目录在底部组单独提供"复制路径") */
const showCopyPath = computed(() => !props.rootContext && !props.node.isDir)
const showRenameAndDelete = computed(() => !props.rootContext)

/** 父组件(用 defineExpose)拿这个 ref 给 useContextMenu 的 getMenuEl callback。 */
const shellRef = ref<InstanceType<typeof ContextMenuShell> | null>(null)
const rootEl = computed(() => shellRef.value?.rootEl ?? null)
defineExpose({ rootEl })
</script>

<template>
  <ContextMenuShell
    ref="shellRef"
    :x="x"
    :y="y"
    data-tree-context-menu
    @mouseenter="emit('mouseenter')"
    @mouseleave="emit('mouseleave')"
  >
    <!-- 文件:在编辑器中打开 / 图片:预览 / 目录:在新窗口中打开(顶部组) -->
    <template v-if="showOpenInEditor || showPreview || showOpenAsWorkspace">
      <button v-if="showOpenInEditor" class="ctx-menu-item" @click="emit('open-in-editor')">
        {{ t('sidebar.fileTreeMenu.openInEditor') }}
      </button>
      <button v-if="showPreview" class="ctx-menu-item" data-testid="ctx-preview-image" @click="emit('preview')">
        {{ t('sidebar.fileTreeMenu.preview') }}
      </button>
      <button v-if="showOpenAsWorkspace" class="ctx-menu-item" @click="emit('open-as-workspace')">
        {{ t('sidebar.fileTreeMenu.openAsWorkspace') }}
      </button>
      <button v-if="showSearchInFolder" class="ctx-menu-item" data-testid="ctx-search-in-folder" @click="emit('search-in-folder')">
        {{ t('sidebar.fileTreeMenu.searchInFolder') }}
      </button>
      <div class="ctx-menu-separator" />
    </template>

    <template v-if="showNew">
      <button class="ctx-menu-item" @click="emit('new-file')">
        {{ t('sidebar.fileTreeMenu.newFile') }}
      </button>
      <button class="ctx-menu-item" @click="emit('new-dir')">
        {{ t('sidebar.fileTreeMenu.newFolder') }}
      </button>
      <button v-if="canPaste" class="ctx-menu-item" data-testid="ctx-paste" @click="emit('paste')">
        {{ t('sidebar.fileTreeMenu.paste') }}
      </button>
      <div v-if="showRenameAndDelete" class="ctx-menu-separator" />
    </template>
    <!-- 复制 / 粘贴 / 复制路径 / 重命名 / 删除(仅非根节点显示) -->
    <template v-if="showRenameAndDelete">
      <button class="ctx-menu-item" data-testid="ctx-copy" @click="emit('copy')">
        {{ t('sidebar.fileTreeMenu.copy') }}
      </button>
      <button v-if="!showNew && canPaste" class="ctx-menu-item" data-testid="ctx-paste" @click="emit('paste')">
        {{ t('sidebar.fileTreeMenu.paste') }}
      </button>
      <template v-if="showCopyPath">
        <div class="ctx-menu-separator" />
        <button class="ctx-menu-item" data-testid="ctx-copy-path" @click="emit('copy-path')">
          {{ t('sidebar.fileTreeMenu.copyPath') }}
        </button>
        <button class="ctx-menu-item" data-testid="ctx-copy-relative-path" @click="emit('copy-relative-path')">
          {{ t('sidebar.fileTreeMenu.copyRelativePath') }}
        </button>
      </template>
      <div class="ctx-menu-separator" />
      <button class="ctx-menu-item" @click="emit('rename')">
        {{ t('sidebar.fileTreeMenu.rename') }}
      </button>
      <button class="ctx-menu-item ctx-menu-item--danger" @click="emit('delete')">
        {{ t('sidebar.fileTreeMenu.delete') }}
      </button>
    </template>
    <div class="ctx-menu-separator" />
    <button v-if="rootContext" class="ctx-menu-item" data-testid="ctx-copy-path" @click="emit('copy-path')">
      {{ t('sidebar.fileTreeMenu.copyPath') }}
    </button>
    <button class="ctx-menu-item" @click="emit('reveal')">
      {{ t('sidebar.fileTreeMenu.revealInExplorer') }}
    </button>
  </ContextMenuShell>
</template>
