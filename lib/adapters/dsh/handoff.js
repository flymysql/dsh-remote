// DSH Studio adapter for cross-agent task handoffs and shared team sessions.
//
// Bridges DSH's session-scoped Studio actions onto the host-neutral
// `task-ref.js` (grant store) and `collab/session.js` (shared team board).
import path from 'node:path'
import { createTaskHandoffStore, defaultUnidockHome } from '../../engine/core/task-ref.js'
import { createCollabStore } from '../../engine/collab/session.js'
import { createCollabDispatcher } from '../../engine/collab/dispatch.js'

export function createDshHandoffBridge({ unidockHome = defaultUnidockHome(), dispatchOptions = {} } = {}) {
  const base = path.resolve(unidockHome)
  const sessionsDir = path.join(base, 'sessions')
  const grants = createTaskHandoffStore({ grantsDir: path.join(base, 'grants') })
  const collab = createCollabStore({ rootDir: sessionsDir })
  const dispatcher = createCollabDispatcher({
    collabStore: collab,
    rootDir: sessionsDir,
    unidockHome: base,
    ...dispatchOptions,
  })

  return {
    grants,
    collab,
    dispatcher,

    shareTask({ descriptor, taskMeta, logTail = '', ttlMinutes = 15, collabSessionId = null }) {
      if (!descriptor?.workspaceId) throw new Error('Workspace descriptor required to share task')
      if (!taskMeta?.id) throw new Error('Task metadata required')
      return grants.issue({
        workspaceId: descriptor.workspaceId,
        targetRevision: descriptor.targetRevision || '',
        taskId: taskMeta.id,
        label: taskMeta.label || 'Task',
        status: taskMeta.status || 'unknown',
        exitCode: Number.isInteger(taskMeta.exitCode) ? taskMeta.exitCode : null,
        logTail,
        truncated: Boolean(taskMeta.truncated),
        ttlMinutes,
        collabSessionId,
      })
    },

    refreshSharedTask(grantId, { descriptor, taskMeta, logTail = '' }) {
      return grants.refresh(grantId, {
        targetRevision: descriptor?.targetRevision || '',
        status: taskMeta?.status,
        exitCode: Number.isInteger(taskMeta?.exitCode) ? taskMeta.exitCode : null,
        logTail,
        truncated: Boolean(taskMeta?.truncated),
      })
    },

    revokeSharedTask(grantId) {
      return grants.revoke(grantId)
    },

    listSharedTasks(workspaceId) {
      return grants.listActive({ workspaceId })
    },
  }
}
