// dsh-remote — single-flight async task manager for long-running operations
// (rw_sync / rw_push / rw_search with async:true). Tasks run one at a time
// (the SSH pool is shared), report progress, and can be cancelled cooperatively.

/** Keep a finished async task (and its result) long enough for a follow-up poll. */
const TASK_RETENTION_MS = 30 * 60 * 1000
/** Hard cap on the process-lifetime registry; running tasks are never evicted. */
const TASK_MAX_RETAINED = 200

export class TaskManager {
  constructor({ retentionMs = TASK_RETENTION_MS, maxRetained = TASK_MAX_RETAINED } = {}) {
    this.tasks = new Map()
    this.nextId = 1
    this.queue = []
    this.running = false
    this.retentionMs = retentionMs
    this.maxRetained = maxRetained
  }

  /**
   * Retire old finished tasks. The registry lives as long as the plugin, so
   * without this every async rw_sync / rw_push keeps its task object and result
   * forever and the map grows with use.
   * @param {number} [now] - clock injection for tests.
   */
  prune(now = Date.now()) {
    for (const [id, task] of this.tasks) {
      if (task.finishedAt && now - Date.parse(task.finishedAt) > this.retentionMs) this.tasks.delete(id)
    }
    for (const [id, task] of this.tasks) {
      if (this.tasks.size <= this.maxRetained) break
      if (task.finishedAt) this.tasks.delete(id)
    }
  }

  /** Start a task. `fn(ctx)` where ctx = { progress(partial), cancelled }.
   * The task must poll ctx.cancelled between batches and return a result. */
  start(kind, label, fn) {
    this.prune()
    const id = 'task-' + this.nextId++
    const task = {
      id,
      kind,
      label,
      status: 'queued',
      progress: {},
      result: null,
      error: null,
      startedAt: null,
      finishedAt: null,
    }
    this.tasks.set(id, task)
    this.queue.push({ task, fn })
    this.prune()
    this._pump()
    return task
  }

  get(id) {
    return this.tasks.get(id) || null
  }

  list() {
    return [...this.tasks.values()].map((t) => ({
      id: t.id,
      kind: t.kind,
      label: t.label,
      status: t.status,
      progress: t.progress,
      error: t.error,
      startedAt: t.startedAt,
      finishedAt: t.finishedAt,
    }))
  }

  cancel(id) {
    const t = this.tasks.get(id)
    if (!t) return false
    if (t.status === 'queued') {
      t.status = 'cancelled'
      t.finishedAt = new Date().toISOString()
      const qi = this.queue.findIndex((q) => q.task === t)
      if (qi >= 0) this.queue.splice(qi, 1)
      return true
    }
    if (t.status === 'running') {
      t.cancelled = true
      return true
    }
    return false
  }

  async _pump() {
    if (this.running) return
    this.running = true
    try {
      while (this.queue.length) {
        const { task, fn } = this.queue.shift()
        if (task.status === 'cancelled') continue
        task.status = 'running'
        task.startedAt = new Date().toISOString()
        const ctx = {
          progress: (p) => { task.progress = { ...task.progress, ...p } },
          get cancelled() { return !!task.cancelled },
        }
        try {
          task.result = await fn(ctx)
          if (task.cancelled) task.status = 'cancelled'
          else task.status = 'done'
        } catch (err) {
          if (task.cancelled) task.status = 'cancelled'
          else { task.status = 'failed'; task.error = String((err && err.message) || err) }
        }
        task.finishedAt = new Date().toISOString()
      }
    } finally {
      this.running = false
    }
  }
}
