import type { MessageSchema } from '../../types'
import common from './common'
import shell from './shell'
import sidebar from './sidebar'
import editor from './editor'
import settings from './settings'
import commands from './commands'
import exportMsgs from './export'
import updater from './updater'

export default {
  common,
  shell,
  sidebar,
  editor,
  settings,
  commands,
  export: exportMsgs,
  updater,
} as const satisfies MessageSchema
