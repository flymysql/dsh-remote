import assert from 'node:assert/strict'
import path from 'node:path'
import { existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { describe, test } from 'node:test'
import { sandbox } from './fixture.js'

describe('Unidock editor setup', { concurrency: 3 }, () => {
  test('setup previews are read-only and apply preserves other MCP servers', async t => {
    const { cwd, env, run } = sandbox(t)
    const codex = path.join(env.CODEX_HOME, 'config.toml')
    const claude = path.join(cwd, '.mcp.json')
    await run(['setup', 'codex'])
    await run(['setup', 'claude', '--dry-run'])
    assert.ok(!existsSync(codex) && !existsSync(claude))
    mkdirSync(env.CODEX_HOME)
    const original = '[mcp_servers.other]\ncommand = "other"\n'
    writeFileSync(codex, original)
    const config = { other: true, mcpServers: { existing: { command: 'keep' } } }
    const oldConfig = JSON.stringify(config, null, 4)
    writeFileSync(claude, oldConfig)
    for (const client of ['codex', 'claude']) {
      await run(['setup', client, '--apply'])
      assert.match(await run(['setup', client, '--apply']), /Already configured/)
    }
    assert.ok(readFileSync(codex, 'utf8').startsWith(original))
    assert.match(readFileSync(codex, 'utf8'), /\[mcp_servers\.unidock\]/)
    config.mcpServers.unidock = { command: 'unidock', args: ['mcp'] }
    assert.deepEqual(JSON.parse(readFileSync(claude)), config)
    assert.ok(readFileSync(claude, 'utf8').endsWith(oldConfig.slice(oldConfig.indexOf('"existing"'))))
    for (const [client, file, custom] of [
      ['codex', codex, '[mcp_servers.unidock]\ncommand="custom"'],
      ['claude', claude, '{"mcpServers":{"unidock":{"command":"custom"}}}'],
      ['claude', claude, '{"mcpServers":{}, "mcpServers":{}}'],
    ]) {
      writeFileSync(file, custom)
      await run(['setup', client, '--apply'], 2)
      assert.equal(readFileSync(file, 'utf8'), custom)
    }
  })

  for (const { client, dir, variable, name, key, server, conflicts } of [
    {
      client: 'cursor', dir: '.cursor', variable: 'CURSOR_HOME', name: 'mcp.json', key: 'mcpServers',
      server: { command: 'unidock', args: ['mcp'] },
      conflicts: [{ command: 'custom' }, { args: ['other'] }],
    },
    {
      client: 'opencode', dir: '.config/opencode', variable: 'OPENCODE_CONFIG_DIR', name: 'opencode.json', key: 'mcp',
      server: { type: 'local', command: ['unidock', 'mcp'], enabled: true },
      conflicts: [{ type: 'remote' }, { command: ['mcp', 'unidock'] }, { enabled: false }, { enabled: undefined }],
    },
  ]) {
    test('setup ' + client + ' previews without writes, creates the default config and is idempotent', async t => {
      const { cwd, json } = sandbox(t)
      const file = path.join(cwd, dir, name)
      const config = { [key]: { unidock: server } }
      const preview = JSON.stringify(config, null, 2)
      assert.deepEqual(await json('setup', client), { file, changed: true, applied: false, preview })
      assert.ok(!existsSync(path.dirname(file)))
      assert.deepEqual(await json('setup', client, '--apply'), { file, changed: true, applied: true, preview })
      assert.deepEqual(JSON.parse(readFileSync(file)), config)
      assert.deepEqual(await json('setup', client, '--apply'), { file, changed: false, applied: false, preview: '' })
    })

    test('setup ' + client + ' honors ' + variable + ' and preserves unrelated JSON bytes', async t => {
      const { cwd, env, json } = sandbox(t)
      env[variable] = path.join(cwd, 'custom config')
      mkdirSync(env[variable])
      const file = path.join(env[variable], name)
      const prefix = '{\r\n  "id": 9007199254740993,\r\n  "' + key + '" : {'
      const suffix = '\r\n    "other" : {"command":"k\\u0065ep"}\r\n  }, "theme": "深色"\r\n}\r\n'
      writeFileSync(file, prefix + suffix)
      assert.equal((await json('setup', client, '--dry-run')).file, file)
      assert.equal(readFileSync(file, 'utf8'), prefix + suffix)
      assert.ok((await json('setup', client, '--apply')).applied)
      const expected = prefix + '"unidock":' + JSON.stringify(server) + ',' + suffix
      assert.equal(readFileSync(file, 'utf8'), expected)
      assert.equal((await json('setup', client, '--apply')).changed, false)
      assert.equal(readFileSync(file, 'utf8'), expected)
      assert.ok(!existsSync(path.join(cwd, dir)))
    })

    test('setup ' + client + ' refuses ambiguous or conflicting entries without overwriting them', async t => {
      const { cwd, run } = sandbox(t)
      const file = path.join(cwd, dir, name)
      mkdirSync(path.dirname(file), { recursive: true })
      for (const source of [
        '{"' + key + '":{},"' + key + '":{}}',
        JSON.stringify({ [key]: [] }),
        ...conflicts.map(fields => JSON.stringify({ [key]: { unidock: { ...server, ...fields } } })),
      ]) {
        writeFileSync(file, source)
        assert.equal(JSON.parse(await run(['setup', client, '--apply', '--json'], 2)).code, 'CONFIG_CONFLICT')
        assert.equal(readFileSync(file, 'utf8'), source)
      }
    })
  }

  test('setup refuses config symlinks both individually and in all', async t => {
    const { cwd, env, run, json } = sandbox(t)
    const target = path.join(cwd, 'target')
    writeFileSync(target, '{}')
    const files = {
      codex: path.join(env.CODEX_HOME, 'config.toml'),
      claude: path.join(cwd, '.mcp.json'),
      cursor: path.join(cwd, '.cursor', 'mcp.json'),
      opencode: path.join(cwd, '.config', 'opencode', 'opencode.json'),
    }
    for (const [client, file] of Object.entries(files)) {
      mkdirSync(path.dirname(file), { recursive: true })
      try { symlinkSync(target, file) } catch (err) {
        if (process.platform === 'win32' && err.code === 'EPERM') return t.skip('File symlinks require additional privileges')
        throw err
      }
      assert.equal(JSON.parse(await run(['setup', client, '--apply', '--json'], 2)).code, 'CONFIG_CONFLICT')
    }
    assert.equal(readFileSync(target, 'utf8'), '{}')
    rmSync(target)
    const result = await json('setup', 'all', '--apply')
    assert.deepEqual(result.results, Object.keys(files).map(client => ({ client, error: 'CONFIG_CONFLICT' })))
    assert.equal(result.changed, false)
    assert.equal(result.applied, false)
    for (const file of Object.values(files)) assert.equal(readlinkSync(file), target)
    assert.ok(!existsSync(target))
  })

  test('setup all defaults to Codex and Claude only when no host is detected', async t => {
    const { cwd, env, json } = sandbox(t)
    const preview = await json('setup', 'all')
    assert.equal(preview.client, 'all')
    assert.deepEqual(preview.results.map(r => r.client), ['codex', 'claude'])
    assert.ok(preview.changed && !preview.applied)
    for (const r of preview.results) assert.ok(r.changed && !r.applied && preview.preview.includes(r.preview))
    assert.deepEqual(readdirSync(cwd), [])

    env.CURSOR_HOME = path.join(cwd, 'editor')
    mkdirSync(env.CURSOR_HOME)
    const applied = await json('setup', 'all', '--apply')
    assert.deepEqual(applied.results.map(r => r.client), ['cursor'])
    assert.ok(applied.changed && applied.applied && existsSync(path.join(env.CURSOR_HOME, 'mcp.json')))
    assert.deepEqual(readdirSync(cwd), ['editor'])
    const again = await json('setup', 'all', '--apply')
    assert.ok(!again.changed && !again.applied)
    assert.equal(again.preview, '')
  })

  test('setup all preserves other servers and continues past an individual conflict', async t => {
    const { cwd, env, json } = sandbox(t)
    env.OPENCODE_CONFIG_DIR = path.join(cwd, 'custom-opencode')
    const files = [
      [path.join(env.CODEX_HOME, 'config.toml'), '[mcp_servers.other]\ncommand = "keep"\n'],
      [path.join(cwd, '.mcp.json'), '{"mcpServers":{"existing":{"command":"keep"}}}'],
      [path.join(cwd, '.cursor', 'mcp.json'), '{"mcpServers":{"unidock":{"command":"custom"}}}'],
      [path.join(env.OPENCODE_CONFIG_DIR, 'opencode.json'), '{"mcp":{"existing":{"command":["keep"]}}}'],
    ]
    for (const [file, source] of files) {
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(file, source)
    }
    const preview = await json('setup', 'all', '--dry-run')
    assert.deepEqual(preview.results.map(r => r.client), ['codex', 'claude', 'cursor', 'opencode'])
    assert.deepEqual(preview.results[2], { client: 'cursor', error: 'CONFIG_CONFLICT' })
    assert.ok(preview.changed && !preview.applied)
    for (const [file, source] of files) assert.equal(readFileSync(file, 'utf8'), source)
    const result = await json('setup', 'all', '--apply')
    assert.ok(result.changed && result.applied)
    assert.deepEqual(result.results[2], preview.results[2])
    assert.deepEqual(result.results.filter(r => r.applied).map(r => r.client), ['codex', 'claude', 'opencode'])
    const [codex, claude, cursor, opencode] = files.map(([file]) => readFileSync(file, 'utf8'))
    assert.ok(codex.startsWith(files[0][1]) && codex.includes('[mcp_servers.unidock]'))
    assert.equal(JSON.parse(claude).mcpServers.existing.command, 'keep')
    assert.equal(cursor, files[2][1])
    assert.deepEqual(JSON.parse(opencode).mcp.existing.command, ['keep'])
    const again = await json('setup', 'all', '--apply')
    assert.ok(!again.changed && !again.applied)
    assert.deepEqual(again.results[2], preview.results[2])
  })
})
