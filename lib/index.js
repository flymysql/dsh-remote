import { existsSync } from 'node:fs'
import { importWithSelfHeal } from './self-heal.js'

const mainUrl = new URL('./main.js' + new URL(import.meta.url).search, import.meta.url).href
const retryUrl = mainUrl + (mainUrl.includes('?') ? '&' : '?') + 'dsh-heal=' + Date.now()
function loadMain() {
  // A missing require() would cache a failed pool.js evaluation. Detect a
  // partial install before loading the graph so startup repair can retry it.
  const ssh = new URL('./vendor/ssh2/lib/index.js', import.meta.url)
  if (!existsSync(ssh)) {
    throw Object.assign(new Error('Cannot find module ' + ssh.href), { code: 'ERR_MODULE_NOT_FOUND' })
  }
  return import(mainUrl)
}
const { module: main, repaired } = await importWithSelfHeal(loadMain, { retryImporter: () => import(retryUrl) })

if (repaired) {
  console.warn('[dsh-remote] startup self-repair succeeded — the incomplete update has been fully re-applied and this boot is healthy')
}

export const name = main.name
export const DEFAULT_UPDATE_MODE = main.DEFAULT_UPDATE_MODE
export const decodePickStdout = main.decodePickStdout
export const win32FolderPickScript = main.win32FolderPickScript
export const LOCAL_BOOTSTRAP_TOOLS = main.LOCAL_BOOTSTRAP_TOOLS
export const normalizeLocalTools = main.normalizeLocalTools
export const pickWorkspaceNextStep = main.pickWorkspaceNextStep
export const pickWorkspaceRebindNote = main.pickWorkspaceRebindNote
export const attachAutoPushWatcherErrorGuard = main.attachAutoPushWatcherErrorGuard
export const inject = main.inject
export const Config = main.Config
export const apply = main.apply
