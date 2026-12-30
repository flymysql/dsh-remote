// Deterministic decisions for integration tests; this is NOT a real model.
import assert from 'node:assert/strict'

export const broken = '#include <stdio.h>\nint main(void) {\n  puts("REMOTE_BUILD_OK")\n  return 0;\n}\n'
export const fixed = broken.replace('puts("REMOTE_BUILD_OK")', 'puts("REMOTE_BUILD_OK");')

export async function* reply(text, tool, ToolCallId, step, ptc = false) {
  yield { type: 'block-start', index: 0, blockType: 'text' }
  yield { type: 'text-delta', index: 0, text }
  yield { type: 'block-end', index: 0, block: { type: 'text', text } }
  if (tool) {
    if (ptc) tool = { name: 'run_code', args: { description: text, code: 'const result = await tools.' + tool.name + '(' + JSON.stringify(tool.args) + '); console.log(result.text ?? JSON.stringify(result));' } }
    const block = { type: 'tool-call', id: ToolCallId('build-call-' + step), name: tool.name, arguments: JSON.stringify(tool.args) }
    yield { type: 'block-start', index: 1, blockType: 'tool-call' }
    yield { type: 'tool-call-delta', index: 1, id: block.id, name: block.name, argumentsDelta: block.arguments }
    yield { type: 'block-end', index: 1, block }
  }
  yield { type: 'finish', reason: { kind: tool ? 'tool-calls' : 'stop' } }
}

// The same real build through alpha.4's environment-aware built-in tools.
// No rw_* call is made here: disk effects can only come from the official
// selected environment (or, negatively, from an incorrect host fallback).
export function createOfficialBuildAdapter({ LlmAdapter, ToolCallId }, { project, ptc = false, expectSwitch = false, hostPrompt = () => true }) {
  return new class extends LlmAdapter {
    async listModels(provider) { return [{ provider, id: 'deterministic', name: 'Scripted official environment test' }] }
    step = expectSwitch ? -1 : 0
    results = []
    toolsSeen = []
    async *stream(options) {
      if (options.purpose) { yield* reply('官方环境验收', null, ToolCallId, -1); return }
      // An empty deferred session has no conversation header to click.
      if (this.step === -1) {
        yield* reply('等待选择远端执行环境。', null, ToolCallId, this.step++)
        return
      }
      if (!this.toolsSeen.length) this.toolsSeen = (options.tools || []).map(tool => tool.name)
      const last = options.messages.filter((m) => m.role === 'tool').at(-1)
      if (last) this.results.push(last)
      const output = last?.content.map((b) => b.text || '').join('\n') || ''
      const step = this.step++
      const file = project + '/src/main.c'
      const build = { name: 'bash', args: { command: 'mkdir -p dist && gcc -Wall -Werror src/main.c -o dist/app', description: 'Compile source with GCC', workdir: project } }
      if (step === 0) {
        // rc.1 only adds host context when change_host is enabled.
        if (hostPrompt()) assert.match(JSON.stringify(options.messages), /Tool calls run on host/)
        else assert.ok(!this.toolsSeen.includes('change_host'))
        if (ptc) {
          assert.ok(this.toolsSeen.includes('run_code'), JSON.stringify(this.toolsSeen))
          if (expectSwitch) assert.match(JSON.stringify(options.messages), /rw_environment/, 'PTC SDK must retain the independent backend switch')
        } else assert.ok(this.toolsSeen.includes('read') && this.toolsSeen.includes('bash') && this.toolsSeen.includes('edit'), JSON.stringify(this.toolsSeen))
        yield* reply('读取官方环境中的源码。', { name: 'read', args: { file_path: file } }, ToolCallId, step, ptc)
      } else if (step === 1) {
        assert.match(output, /REMOTE_BUILD_OK/)
        yield* reply('在官方环境实际编译。', build, ToolCallId, step, ptc)
      } else if (step === 2) {
        assert.match(output, /main\.c:3:/)
        assert.match(output, /\[exit code: 1\]|"exitCode":1/)
        yield* reply('用官方 edit 修复第 3 行。', { name: 'edit', args: { file_path: file, old_string: 'puts("REMOTE_BUILD_OK")', new_string: 'puts("REMOTE_BUILD_OK");' } }, ToolCallId, step, ptc)
      } else if (step === 3) {
        assert.ok(!last.isError, output)
        yield* reply('重新编译官方环境中的源码。', build, ToolCallId, step, ptc)
      } else if (step === 4) {
        assert.ok(!last.isError, output)
        yield* reply('运行官方环境生成的程序。', { name: 'bash', args: { command: './dist/app', description: 'Run compiled application', workdir: project } }, ToolCallId, step, ptc)
      } else if (step === 5) {
        assert.match(output, /REMOTE_BUILD_OK/)
        assert.ok(!last.isError, output)
        yield* reply('OFFICIAL_ENVIRONMENT_BUILD_OK', null, ToolCallId, step)
      } else if (expectSwitch && step === 6) {
        yield* reply('切回插件后在原工作区写入标记。', { name: 'rw_exec', args: { command: 'printf PLUGIN_RETURN > plugin-return' } }, ToolCallId, step, ptc)
      } else if (expectSwitch && step === 7) {
        assert.ok(!last.isError, output)
        yield* reply('PLUGIN_RETURN_OK', null, ToolCallId, step)
      } else throw new Error('unexpected extra official model call')
    }
  }()
}

export function createOfficialFailureAdapter({ LlmAdapter, ToolCallId }, { project, ptc = false }) {
  return new class extends LlmAdapter {
    async listModels(provider) { return [{ provider, id: 'deterministic', name: 'Scripted official failure test' }] }
    step = 0
    toolsSeen = []
    async *stream(options) {
      if (options.purpose) { yield* reply('官方错误验收', null, ToolCallId, -1); return }
      if (!this.toolsSeen.length) this.toolsSeen = (options.tools || []).map(tool => tool.name)
      const step = this.step++
      if (step === 0) yield* reply('读取官方环境中不存在的文件。', { name: 'read', args: { file_path: project + '/MISSING_OFFICIAL_ONLY' } }, ToolCallId, step, ptc)
      else if (step === 1) {
        const last = options.messages.filter((m) => m.role === 'tool').at(-1)
        assert.ok(last?.isError, JSON.stringify(last))
        assert.match(JSON.stringify(last), /FS_NOT_FOUND|cannot read/)
        yield* reply('OFFICIAL_FAILURE_PRESERVED', null, ToolCallId, step)
      } else throw new Error('unexpected official failure model call')
    }
  }()
}

export function createMismatchAdapter({ LlmAdapter, ToolCallId }, { ptc = false }) {
  return new class extends LlmAdapter {
    async listModels(provider) { return [{ provider, id: 'deterministic', name: 'Scripted coexistence mismatch test' }] }
    step = 0
    toolsSeen = []
    async *stream(options) {
      if (options.purpose) { yield* reply('双后端现状验收', null, ToolCallId, -1); return }
      if (!this.toolsSeen.length) this.toolsSeen = (options.tools || []).map(tool => tool.name)
      const step = this.step++
      if (step === 0) yield* reply('现有 rw 路径写到插件目标。', { name: 'rw_exec', args: { command: 'printf PLUGIN_TARGET > plugin-target' } }, ToolCallId, step, ptc)
      else if (step === 1) yield* reply('官方 bash 写到官方目标。', { name: 'bash', args: { command: 'printf OFFICIAL_TARGET > official-target', description: 'Write official target marker' } }, ToolCallId, step, ptc)
      else if (step === 2) yield* reply('MISMATCH_RECORDED', null, ToolCallId, step)
      else if (step === 3) yield* reply('切回后 rw_exec 应恢复。', { name: 'rw_exec', args: { command: 'printf PLUGIN_RESTORED > plugin-target' } }, ToolCallId, step, ptc)
      else if (step === 4) yield* reply('MISMATCH_RESTORED', null, ToolCallId, step)
      else throw new Error('unexpected mismatch model call')
    }
  }()
}

export function createBuildAdapter({ LlmAdapter, ToolCallId }, { project, reviewFailure = false, reports = false }) {
  return new class extends LlmAdapter {
    async listModels(provider) { return [{ provider, id: 'deterministic', name: 'Scripted integration test' }] }
    step = 0
    results = []
    async *stream(options) {
      if (options.purpose) { yield* reply('远程编译验收', null, ToolCallId, -1); return }
      const ptc = options.tools?.some((tool) => tool.name === 'run_code') && !options.tools.some((tool) => tool.name === 'rw_exec')
      const branch = process.env.IT_STUDIO==='1' && /STUDIO_BRANCH_(alpha|beta)/.exec(JSON.stringify(options.messages))
      if (branch) {
        const done = options.messages.some(m => m.role === 'tool')
        yield* reply('Independent checkout ' + branch[1], done ? null : {
          name: 'rw_exec', args: { command: 'printf ' + branch[1] + ' > branch.txt' },
        }, ToolCallId, 1, ptc)
        return
      }
      const toolResults = options.messages.filter((m) => m.role === 'tool')
      const last = toolResults.at(-1)
      if (last) this.results.push(last)
      const output = last?.content.map((b) => b.text || '').join('\n') || ''
      const step = this.step++
      const phase = reviewFailure && step > 2 ? step - 1 : step
      const file = project + '/src/main.c'
      const build = { name: 'rw_exec', args: { command: 'mkdir -p dist && gcc -Wall -Werror src/main.c -o dist/app' } }
      if (phase === 0) {
        assert.match(JSON.stringify(options.messages), /Remote workspace/)
        assert.ok(ptc || options.tools.some((tool) => tool.name === 'rw_exec'))
        yield* reply('先读取远程源码，再实际编译。', { name: 'rw_read_file', args: { path: file } }, ToolCallId, step, ptc)
      } else if (phase === 1) {
        assert.match(output, /puts\("REMOTE_BUILD_OK"\)/)
        assert.doesNotMatch(output, /LOCAL_MIRROR_MUST_NOT_COMPILE/)
        yield* reply('在远端运行 GCC，检查实际诊断。', build, ToolCallId, step, ptc)
      } else if (phase === 2) {
        if (reviewFailure && step === 3) {
          assert.ok(last.isError, 'the intentionally mismatched edit must fail')
          assert.match(output, /old text not found/)
        } else {
          assert.match(output, /error:/)
          assert.match(output, /main\.c:3:/)
          assert.match(output, /\[exit code: 1\]/)
        }
        if (reviewFailure && step === 2) {
          yield* reply('先验证旧内容不匹配时安全拒绝写入。', { name: 'rw_edit', args: { path: file, old: '__MISSING_EDIT_BASELINE__', new: '__MUST_NOT_APPLY__' } }, ToolCallId, step, ptc)
          return
        }
        yield* reply('编译失败：第 3 行缺少分号，现在修复。', { name: 'rw_edit', args: { path: file, old: 'puts("REMOTE_BUILD_OK")', new: 'puts("REMOTE_BUILD_OK");' } }, ToolCallId, step, ptc)
      } else if (phase === 3) {
        assert.ok(!last.isError, output)
        assert.match(output, /edited .*src\/main\.c: replaced 1 occurrence\(s\)/)
        assert.doesNotMatch(output, /oldText|newText|dsh-remote\.change|\"diffs\"/)
        yield* reply('修改已写入远端，重新编译。', build, ToolCallId, step, ptc)
      } else if (phase === 4) {
        assert.ok(!last.isError, output)
        assert.doesNotMatch(output, /\[exit code: [1-9]/)
        yield* reply('编译成功，运行生成的程序。', { name: 'rw_exec', args: { command: reports ? './dist/app && node --test probe.cjs && python3 sample.py' : './dist/app' } }, ToolCallId, step, ptc)
      } else if (phase === 5) {
        assert.match(output, /REMOTE_BUILD_OK/)
        assert.ok(!last.isError, output)
        assert.doesNotMatch(output, /\[exit code: [1-9]/)
        yield* reply('已修复 src/main.c:3；远端 GCC 编译通过，运行输出为 REMOTE_BUILD_OK。' + (reports ? '\nsequenceDiagram\nRunner->>App: execute\nApp-->>Runner: stdout' : ''), null, ToolCallId, step, ptc)
      } else throw new Error('unexpected extra model call')
    }
  }()
}
