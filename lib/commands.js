/** Register slash commands with the lifetime of the optional Commands service.
 *
 * A service restart creates a fresh registry, so registrations made only during
 * plugin apply would otherwise disappear. Each command is also isolated: a
 * third-party plugin may already own a name, but that conflict must not abort
 * this plugin's remaining commands, routes, or tools.
 */
export function registerCommandDefinitions(ctx, definitions, logger = console) {
  const register = (inner) => {
    const commands = typeof inner.get === 'function' ? inner.get('commands') : inner.commands
    if (typeof commands?.register !== 'function') return
    const disposers = []
    for (const definition of definitions) {
      try {
        const dispose = commands.register(definition)
        if (typeof dispose === 'function') disposers.push(dispose)
      } catch (error) {
        logger?.warn?.(`[dsh-remote] command "${definition.name}" did not register: ${(error && error.message) || error}`)
      }
    }
    inner.effect(() => () => {
      for (const dispose of disposers.splice(0)) {
        try { dispose() } catch { /* the owning service may already be gone */ }
      }
    }, 'dsh-remote.commands')
  }
  if (typeof ctx.inject === 'function') return ctx.inject(['commands'], register)
  register(ctx)
}
