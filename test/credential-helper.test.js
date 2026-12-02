import {test, mock} from 'node:test'
import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import {syncBuiltinESMExports} from 'node:module'
import {EventEmitter} from 'node:events'
import {PassThrough} from 'node:stream'
import {existsSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {dpapiProtectScript,saveSecret} from '../lib/credential.js'

function useHelper(t, platform, run) {
  const descriptor=Object.getOwnPropertyDescriptor(process,'platform')
  Object.defineProperty(process,'platform',{value:platform})
  mock.method(childProcess,'spawn',(bin,args,options)=>{
    const child=Object.assign(new EventEmitter(),{stdout:new PassThrough(),stderr:new PassThrough(),stdin:options.stdio[0]==='pipe'?new PassThrough():null,kill(){}})
    queueMicrotask(()=>run({child,bin,args,options}))
    return child
  })
  syncBuiltinESMExports()
  t.after(()=>{mock.restoreAll();syncBuiltinESMExports();Object.defineProperty(process,'platform',descriptor)})
}

test('the macOS keychain prompt form gets the password on stdin, never in argv',async t=>{
  const secret='kc-prompt-secret'
  let seen=null
  useHelper(t,'darwin',({child,bin,args,options})=>{
    seen={bin,args,options,stdin:child.stdin?child.stdin.read().toString():null}
    child.emit('close',0)
  })
  assert.deepEqual(await saveSecret('fixture',secret),{ok:true,backend:'keychain',error:''})
  assert.ok(seen,'security must be invoked')
  assert.equal(seen.bin,'security')
  assert.equal(seen.options.stdio[0],'pipe','a prompting helper needs the secret on stdin')
  assert.equal(seen.args[seen.args.length-1],'-w','-w must be last and value-less so security prompts')
  assert.equal(seen.args.includes(secret),false,'the plaintext must never be an argv element')
  // security asks twice: "password data for new item" and "retype password".
  assert.equal(seen.stdin,secret+'\n'+secret+'\n')
})

test('a failed keychain prompt still saves through the argv fallback and records it',async t=>{
  const secret='kc-argv-fallback-secret'
  const calls=[]
  useHelper(t,'darwin',({child,bin,args,options})=>{
    calls.push({bin,args,options,stdin:child.stdin?child.stdin.read().toString():null})
    if(args[0]==='find-generic-password'){child.stdout.write('old-secret');child.emit('close',0);return}
    if(args[args.length-1]==='-w'){
      child.stderr.write('security: could not read password (no tty)')
      child.emit('close',1)
      return
    }
    child.emit('close',0)
  })
  const saved=await saveSecret('fixture',secret)
  assert.equal(calls.length,3,'preferred write, read-back check, argv fallback')
  // The preferred form must be tried first: -w last, secret on stdin.
  assert.equal(calls[0].args[calls[0].args.length-1],'-w')
  assert.equal(calls[0].options.stdio[0],'pipe')
  assert.equal(calls[0].args.includes(secret),false)
  // The argv fallback is the pre-fix form; it exists only because some hosts
  // cannot answer the prompt from a pipe.
  assert.deepEqual(calls[2].args,['add-generic-password','-U','-s','dsh-remote','-a','fixture','-w',secret])
  assert.equal(calls[2].options.stdio[0],'ignore','the argv fallback carries no stdin secret')
  assert.equal(saved.ok,true,'saving must not break when the prompt form is unavailable')
  assert.equal(saved.backend,'keychain')
  assert.match(saved.error,/argv/i)
  assert.match(saved.error,/insecure/i)
  assert.match(saved.error,/no tty/,'the reason the prompt form failed must be recorded')
  assert.equal(saved.error.includes(secret),false,'the recorded fallback must not leak the secret')
})

test('the Windows DPAPI script travels on stdin, never in the powershell argv',async t=>{
  const secret='win-dpapi-secret'
  const dir=mkdtempSync(path.join(tmpdir(),'dsh-remote-dpapi-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  let seen=null
  useHelper(t,'win32',({child,bin,args,options})=>{
    seen={bin,args,options,stdin:child.stdin?child.stdin.read().toString():null}
    child.stdout.write('QUJD')
    child.emit('close',0)
  })
  assert.deepEqual(await saveSecret('fixture',secret,dir),{ok:true,backend:'windows',error:''})
  assert.ok(seen,'powershell must be invoked')
  assert.equal(seen.bin,'powershell')
  assert.equal(seen.options.stdio[0],'pipe')
  assert.deepEqual(seen.args.slice(-2),['-Command','-'],'-Command - must read the script from stdin')
  assert.equal(seen.args.some((a)=>a.includes(secret)),false,'the plaintext must never be an argv element')
  assert.equal(seen.stdin.trim(),dpapiProtectScript(secret),'the stdin script must carry the secret')
})

test('a Windows host that cannot read stdin falls back to argv and says so',async t=>{
  const secret='win-fallback-secret'
  const dir=mkdtempSync(path.join(tmpdir(),'dsh-remote-dpapi-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const calls=[]
  useHelper(t,'win32',({child,args,options})=>{
    calls.push({args,stdio:options.stdio[0]})
    if(calls.length===1){child.stderr.write('Command line is not supported in Constrained Language Mode');child.emit('close',1);return}
    child.stdout.write('QUJD')
    child.emit('close',0)
  })
  const saved=await saveSecret('fixture',secret,dir)
  assert.equal(calls.length,2,'the stdin form is attempted first, then the argv form')
  assert.deepEqual(calls[0].args.slice(-2),['-Command','-'])
  assert.equal(calls[1].stdio,'ignore','the argv fallback carries no stdin secret')
  assert.equal(calls[1].args.at(-1).includes(secret),true,'the fallback necessarily carries the script in argv')
  assert.equal(saved.ok,true,'saving must not break when the stdin form is unavailable')
  assert.equal(saved.backend,'windows')
  assert.match(saved.error,/insecure/i)
  assert.match(saved.error,/argv/i)
  assert.equal(saved.error.includes(secret),false,'the recorded fallback must not leak the secret')
  assert.ok(existsSync(path.join(dir,'fixture.bin')),'the DPAPI blob still lands on disk')
})

test('a helper failure after committing is successful only after reading back the requested secret',async t=>{
  let writes=0,reads=0
  useHelper(t,'darwin',({child,args})=>{
    if(args[0]==='add-generic-password'){writes++;child.stderr.write('helper failed after committing');child.emit('close',1)}
    else {reads++;child.stdout.write('test-only');child.emit('close',0)}
  })
  assert.deepEqual(await saveSecret('fixture','test-only'),{ok:true,backend:'keychain',error:''})
  assert.equal(writes,1);assert.equal(reads,1)
})

test('a failed write and a different old credential remain a refusal with redacted diagnostics',async t=>{
  useHelper(t,'darwin',({child,args})=>{
    if(args[0]==='add-generic-password'){child.stderr.write('denied test-only');child.emit('close',1)}
    else {child.stdout.write('old-secret');child.emit('close',0)}
  })
  const saved=await saveSecret('fixture','test-only')
  assert.equal(saved.ok,false)
  assert.ok(!saved.error.includes('test-only'))
  assert.match(saved.error,/denied/)
})

test('secret-tool still receives the actual secret followed by EOF',async t=>{
  useHelper(t,'linux',({child,bin,options})=>{
    assert.equal(bin,'secret-tool')
    assert.equal(options.stdio[0],'pipe')
    assert.equal(child.stdin.read().toString(),'test-only\n')
    assert.equal(child.stdin.writableEnded,true)
    child.emit('close',0)
  })
  assert.equal((await saveSecret('fixture','test-only')).ok,true)
})
