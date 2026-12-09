import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context, Service } from '@deepseek-ai/cordis'
import { registerCommandDefinitions } from '../lib/commands.js'
import { createHost } from './harness/plugin-host.js'

const DEFINITIONS = [
  { name: 'remote', handler: () => ({ kind: 'success', text: 'ours' }) },
  { name: 'remote-forget-key', handler: () => ({ kind: 'success' }) },
  { name: 'remote-ignore', handler: () => ({ kind: 'success' }) },
]

class CommandRegistry extends Service {
  constructor(ctx, existing = []) {
    super(ctx, 'commands')
    this.entries = new Map(existing.map((command) => [command.name, command]))
  }

  register(command) {
    if (this.entries.has(command.name)) throw new Error(`command "${command.name}" is already registered`)
    this.entries.set(command.name, command)
    return () => {
      if (this.entries.get(command.name) === command) this.entries.delete(command.name)
    }
  }
}

async function mountCommands(ctx, existing = []) {
  const fiber = ctx.plugin(CommandRegistry, existing)
  await fiber
  return { fiber, registry: ctx.get('commands') }
}

test('#386: slash commands follow a late or restarted Commands service', async (t) => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  registerCommandDefinitions(ctx, DEFINITIONS)

  const first = await mountCommands(ctx)
  assert.deepEqual([...first.registry.entries.keys()], DEFINITIONS.map((d) => d.name))
  await first.fiber.dispose()

  const second = await mountCommands(ctx)
  assert.notEqual(second.registry, first.registry)
  assert.deepEqual([...second.registry.entries.keys()], DEFINITIONS.map((d) => d.name))
  assert.equal(second.registry.entries.get('remote').handler().text, 'ours')
})

test('#390: one duplicate slash command warns without blocking the others', async (t) => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  const warnings = []
  registerCommandDefinitions(ctx, DEFINITIONS, { warn: (line) => warnings.push(line) })
  const external = { name: 'remote', handler: () => ({ kind: 'success', text: 'external' }) }
  const { registry } = await mountCommands(ctx, [external])

  assert.equal(registry.entries.get('remote'), external, 'the existing owner is never replaced')
  assert.deepEqual([...registry.entries.keys()].sort(), ['remote', 'remote-forget-key', 'remote-ignore'])
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /command "remote".*already registered/)
})

test('#390: a real plugin apply survives a duplicate /remote command', async () => {
  const external = { name: 'remote', handler: () => ({ kind: 'success', text: 'external' }) }
  const entries = new Map([[external.name, external]])
  const host = await createHost({
    services: {
      commands: {
        register(command) {
          if (entries.has(command.name)) throw new Error(`command "${command.name}" is already registered`)
          entries.set(command.name, command)
          return () => entries.delete(command.name)
        },
      },
    },
  })
  try {
    assert.ok(host.routes.size >= 34, 'route registration must still complete')
    assert.ok(host.tools.size >= 21, 'tool registration must still complete')
    assert.equal(entries.get('remote'), external)
    assert.ok(entries.has('remote-forget-key'))
    assert.ok(entries.has('remote-ignore'))
  } finally {
    await host.dispose()
  }
})
