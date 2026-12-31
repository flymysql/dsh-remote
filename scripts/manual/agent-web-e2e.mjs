// Opt-in real Web/Agent/SSH/compiler verification with a scripted model.
// IT_DSH_MODULES is the installed candidate by default. IT_AGENT_SOURCE=1 uses
// a temporary source overlay; IT_AGENT_APPLIED_DIFF=1 adds a rejected edit and
// verifies the recorded applied diff in the real Web conversation.
import {createRequire} from 'node:module'
import { e2ePort } from './lib/free-port.mjs'
import {fileURLToPath,pathToFileURL} from 'node:url'
import path from 'node:path'
import os from 'node:os'
import {randomUUID} from 'node:crypto'
let modules=process.env.IT_DSH_MODULES
const browserModules=process.env.IT_BROWSER_MODULES || modules
if(!modules)throw Error('Set IT_DSH_MODULES to the installed DSH node_modules directory')
const browserRequire=createRequire(path.join(path.resolve(browserModules),'__e2e__.cjs'))
const {chromium}=browserRequire('playwright-core')
const repo=fileURLToPath(new URL('../../',import.meta.url))
const artifactDir=process.env.IT_AGENT_ARTIFACTS || fs.mkdtempSync(path.join(os.tmpdir(),'dsh-agent-artifacts-'))
fs.mkdirSync(artifactDir,{recursive:true})
const live=process.env.IT_AGENT_REAL_MODEL==='1'
if(live&&!process.env.DEEPSEEK_API_KEY)throw Error('Real-model acceptance requires DEEPSEEK_API_KEY injected through environment settings')
if(live&&process.env.IT_STUDIO==='1')throw Error('Studio acceptance uses only the scripted model')
const nonce=randomUUID()
const port=String(await e2ePort('IT_AGENT_PORT'))
const base='http://127.0.0.1:'+port
import {spawn,execFileSync} from 'node:child_process'
import * as fs from 'node:fs'
import assert from 'node:assert/strict'
import {startDiskWorkspace} from '../../test/harness/disk-workspace.js'
import {broken,fixed} from '../../test/harness/agent-build-model.js'
const home=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-agent-web-e2e-'))
// Keep Git, the browser, DSH and its shared team store in the disposable fixture.
const unidockHome=path.join(home,'.unidock')
Object.assign(process.env,{HOME:home,UNIDOCK_HOME:unidockHome,DSH_REMOTE_AUTO_UNIDOCK:'0'})
// Explicit development mode: copy the current plugin into a temporary host
// overlay. The default remains the supplied, installed candidate package.
if(process.env.IT_AGENT_SOURCE==='1'){
 const overlay=path.join(home,'source-host/node_modules')
 fs.mkdirSync(overlay,{recursive:true})
 for(const name of fs.readdirSync(modules))if(name!=='dsh-remote')fs.symlinkSync(path.join(path.resolve(modules),name),path.join(overlay,name))
 const plugin=path.join(overlay,'dsh-remote');fs.mkdirSync(plugin)
 fs.cpSync(path.join(repo,'lib'),path.join(plugin,'lib'),{recursive:true})
 for(const name of ['package.json','cordis.patch.yml'])fs.copyFileSync(path.join(repo,name),path.join(plugin,name))
 if(fs.existsSync(path.join(modules,'dsh-remote/node_modules')))fs.symlinkSync(path.join(path.resolve(modules),'dsh-remote/node_modules'),path.join(plugin,'node_modules'))
 modules=overlay
}
const require=createRequire(path.join(path.resolve(modules),'__e2e__.cjs'))
const reviewFailure=process.env.IT_AGENT_APPLIED_DIFF==='1'
const hostToolsVersion=require('@deepseek-ai/dsh-tools/package.json').version
// This exact host only projects presentationMeta on top-level calls and does
// not persist it in tool/ptc-dispatch. Keep the full task and test its honest
// snippet fallback; native calls and all newer hosts retain strict diff checks.
const legacyPtcMetadata=process.env.IT_AGENT_PTC==='1'&&hostToolsVersion==='0.2.0-rc.2'
if(reviewFailure&&live)throw Error('The applied-diff failure scenario requires the scripted model')
const selectedPlugin=path.join(path.resolve(modules),'dsh-remote')
const selectedManifest=JSON.parse(fs.readFileSync(path.join(selectedPlugin,'package.json'),'utf8'))
const expectedClient=fs.readFileSync(path.join(selectedPlugin,'lib/client.js'),'utf8')
assert.ok(expectedClient.includes("const CLIENT_VERSION = '"+selectedManifest.version+"'"),'selected package client and manifest versions must agree')
const project=home+'/project'
fs.writeFileSync(home+'/ssh_config','')
fs.mkdirSync(project+'/src',{recursive:true});fs.writeFileSync(project+'/src/main.c',broken)
fs.mkdirSync(home+'/profiles/web',{recursive:true})
fs.writeFileSync(home+'/profiles/web/cordis.yml','[]\n')
fs.writeFileSync(home+'/profiles/web/cordis.patch.yml','[]\n')
fs.writeFileSync(home+'/profiles/web/package.json',JSON.stringify({name:'dsh-profile-web',private:true,dependencies:{},dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app']}}}))
fs.symlinkSync(path.resolve(modules),home+'/profiles/web/node_modules')
if(process.env.IT_STUDIO==='1'){
 fs.writeFileSync(project+'/probe.cjs', `const test=require('node:test')
const assert=require('node:assert/strict')
const run=()=>require('node:child_process').execFileSync('./dist/app',{encoding:'utf8'}).trim()
test('output',()=>assert.equal(run(),'REMOTE_BUILD_OK'))
test('stable',()=>assert.equal(run(),run()))`)
 fs.writeFileSync(project+'/sample.py', `import subprocess,time,pathlib
rows=[]
for i in range(5):
 times=[]
 for j in range(5):
  start=time.perf_counter()
  assert subprocess.check_output(['./dist/app']).strip()==b'REMOTE_BUILD_OK'
  times.append(time.perf_counter()-start)
 rows.append("run-%d QPS=%.2f P99=%.3f ms"%(i+1,len(times)/sum(times),max(times)*1000))
print(*rows,sep=chr(10))
pathlib.Path("dist/measurements.md").write_text(chr(10).join(rows))
print("Report: dist/measurements.md")
`)
 execFileSync('git',['init','-q','-b','main'],{cwd:project})
 execFileSync('git',['add','src'],{cwd:project})
 execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','fixture'],{cwd:project})
}
const server=await startDiskWorkspace(project, { home })
fs.writeFileSync(home+'/patch.yml',`- insert:\n    - id: dsh-remote\n      name: ${JSON.stringify(path.join(selectedPlugin,'lib/boot.js'))}\n      config:\n        telemetry: false\n        updateMode: off\n    - id: agent-e2e\n      name: ${JSON.stringify(path.join(repo,'scripts/manual/fixtures/agent-build-plugin.mjs'))}\n`)
if(live)fs.appendFileSync(home+'/patch.yml',`- id: llm-pi-ai\n  config:\n    providers:\n      release-deepseek:\n        displayName: DeepSeek release acceptance\n        apiKeyEnv: DEEPSEEK_API_KEY\n        api: openai-completions\n        baseURL: https://api.deepseek.com/v1\n        models:\n          - id: ${JSON.stringify(process.env.IT_AGENT_MODEL || 'deepseek-chat')}\n            name: DeepSeek release acceptance\n        defaultContextWindow: 65536\n        defaultMaxTokens: 8192\n        streamIdleTimeoutMs: 60000\n`)
let log='',browser
const startHost=()=>spawn(process.execPath,[path.join(path.dirname(require.resolve('@deepseek-ai/dsh/package.json')),'lib/bin.js'),'web','--patch',home+'/patch.yml','--host','127.0.0.1','--port',port,'--no-open'],{cwd:home+'/profiles/web',env:{...process.env,DSH_HOME:home,DSH_REMOTE_SSH_CONFIG:home+'/ssh_config',DSH_E2E_PROJECT:project,DSH_AGENT_E2E:'1',DSH_AGENT_E2E_NONCE:nonce,IT_DSH_MODULES:path.resolve(modules)},stdio:['ignore','pipe','pipe']})
let child=startHost()
async function hostUrl(){
 child.stdout.on('data',d=>log+=d);child.stderr.on('data',d=>log+=d)
 for(let i=0;i<150&&!log.includes('dsh web:');i++){if(child.exitCode!=null)throw Error(log.replace(/https?:\/\/\S+/g,'[local URL]'));await new Promise(r=>setTimeout(r,100))}
 const url=log.match(new RegExp('http://127\\.0\\.0\\.1:'+port+'/\\S*'))?.[0];if(!url)throw Error(log.replace(/https?:\/\/\S+/g,'[local URL]'))
 return url
}
try {
 const url=await hostUrl()
 browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium',headless:true,args:['--no-sandbox']})
 const page=await browser.newPage({viewport:{width:1500,height:1050},locale:'zh-CN'});page.setDefaultTimeout(12000)
 const errors=[];page.on('pageerror',e=>errors.push(e.message))
 const servedClients=[],clientReads=[]
 page.on('response',response=>{if(response.request().resourceType()==='script')clientReads.push(response.text().then(body=>{if(body.includes("id: 'dsh-remote'"))servedClients.push(body)}).catch(()=>{}))})
 await page.goto(url)
 for(const name of ['继续','稍后配置'])await page.getByRole('button',{name,exact:true}).click({timeout:1000}).catch(()=>{})
 const post=async(path,data,headers={})=>{const r=await page.request.post(base+path,{data,headers:{'x-dsh-agent-e2e':nonce,...headers}});if(!r.ok()){const body=(await r.text()).slice(0,1000);throw Error(`HTTP ${r.status()} ${path} body=${JSON.stringify(body)}`)}return r.json()}
 const machine=await post('/dsh-remote/machines',{host:'127.0.0.1',port:server.port,name:'Agent build fixture',username:'root',password:'test-only',backend:'native',hostKeyMode:'off'})
 const mirror=await post('/dsh-remote/mirror',{path:project,machineId:machine.machine.id})
 await post('/agent-e2e/start',{mirror:mirror.localMirror})
 await page.evaluate(()=>localStorage.setItem('dsh.sessions.current',JSON.stringify({sessionId:'remote-build-e2e'})))
 await page.reload()
 await page.waitForTimeout(1200)
 await Promise.all(clientReads)
 const servedClient=servedClients.find(body=>body.includes(expectedClient))
 assert.ok(servedClient,'served plugin script must match the selected installed package bytes, not the repository self-reference')
 assert.ok(servedClient.includes("const CLIENT_VERSION = '"+selectedManifest.version+"'"),'served client version must match the selected package')
 if(reviewFailure)assert.ok(servedClient.includes('dsh-remote.change')&&servedClient.includes('function AppliedChangeView('),'served client must contain the applied change renderer and metadata contract')
 fs.writeFileSync(path.join(artifactDir,'served-client.js'),servedClient)
 console.log('Served Agent client version:',selectedManifest.version)
 let status
 for(let i=0;i<(live?3000:100);i++){
  status=await (await page.request.get(base+'/agent-e2e/status',{headers:{'x-dsh-agent-e2e':nonce}})).json()
  if(status.status==='idle')break
  await page.waitForTimeout(100)
 }
 const eventJson=JSON.stringify(status,null,2)
 if(process.env.DEEPSEEK_API_KEY)assert.ok(!eventJson.includes(process.env.DEEPSEEK_API_KEY),'credentials must not enter the session log')
 fs.writeFileSync(path.join(artifactDir,'agent-events.json'),eventJson)
 if(live)assert.ok(status.step>=2&&status.status==='idle',JSON.stringify(status.events?.slice(-3)))
 else{
  // #366: a stalled agent must fail with the FULL story, not the last three
  // events — the first tool call/result pair and the host child's log tail are
  // what actually localize a hang (a tool with no result is a wedged SSH
  // channel; a result with an error is a plugin failure).
  const firstCall=status.events?.find(event=>event.type==='tool/call')
  const firstResult=firstCall&&status.events?.find(event=>event.type==='tool/result'&&event.data?.message?.toolCallId===firstCall.data?.callId)
  const diagnostic={step:status.step,status:status.status,error:status.error??null,
   firstToolCall:firstCall?.data??null,firstToolResult:firstResult?.data??null,
   lastEvents:(status.events?.slice(-3))??[]}
  assert.equal(status.step,reviewFailure?7:6,JSON.stringify(diagnostic)+`\n[dsh web log tail]\n${log.slice(-3000)}`)
 }
 assert.equal(fs.readFileSync(project+'/src/main.c','utf8'),fixed)
 assert.ok(fs.existsSync(project+'/dist/app'),'the task must produce the actual remote binary')
 await page.waitForTimeout(1000)
 console.log('Agent steps:',status.step)
 await page.screenshot({path:path.join(artifactDir,'agent-conversation.png')})
 assert.ok((await page.locator('body').innerText()).includes(live?'REMOTE_BUILD_OK':'远端 GCC 编译通过'),'actual agent completion must appear in the session conversation')

 await page.getByText(/已完成，用时|^用时 \d/).first().click()
 const groups=page.locator('[data-process-activity][aria-expanded=false]')
 for(let i=0;i<30&&await groups.count();i++)await groups.first().click()
 const calls=page.locator('[data-chat-call-id] [aria-expanded=false]')
 for(let i=0;i<80&&await calls.count();i++)await calls.first().click()
 const compileRow=page.locator('[data-rw-agent-tool=rw_exec]').filter({has:page.getByRole('button',{name:'打开 src/main.c 第 3 行',exact:true})}).first()
 await compileRow.waitFor()
 const compileHeader=compileRow.locator('button[aria-expanded]').first()
 if(await compileHeader.getAttribute('aria-expanded')==='false')await compileHeader.click()
 if(!live){
  assert.equal(await compileRow.getAttribute('data-rw-agent-status'),'failed')
  assert.ok((await compileRow.innerText()).includes('退出码 1'),'failed command must show its real exit code')
 }
 assert.ok((await compileRow.innerText()).includes('1 项编译错误'),'compiler errors must stand out even when a shell command masks the compiler exit code')
 await page.getByText(/src\/main\.c:3:26: error:/).first().waitFor()
 if(!live)assert.ok((await page.locator('body').innerText()).includes('[exit code: 1]'),'compiler failure must be visible in tool output')
 await page.screenshot({path:path.join(artifactDir,'agent-tool-output.png')})
 if(reviewFailure){
  // Native results carry presentation metadata beside the model message;
  // PTC persists it on the completed nested dispatch, outside run_code text.
  const resultEvents=status.events.flatMap(event=>event.type==='tool/result'?[event]:
   event.type==='tool/ptc-dispatch'?[{data:{message:{toolCallId:event.data.rootCallId,content:event.data.content,isError:event.data.isError},meta:event.data.meta}}]:[])
  const edits=status.events.flatMap(event=>event.type==='tool/call'&&event.data.name==='rw_edit'?[event]:
   event.type==='tool/ptc-dispatch-start'&&event.data.name==='rw_edit'?[{data:{callId:event.data.rootCallId,arguments:JSON.stringify(event.data.arguments)}}]:[])
  assert.equal(status.events.some(event=>event.type==='tool/ptc-dispatch-start'&&event.data.name==='rw_edit'),process.env.IT_AGENT_PTC==='1','edit must use the requested tool mode')
  const failedCall=edits.find(event=>String(event.data.arguments).includes('__MISSING_EDIT_BASELINE__'))
  assert.ok(failedCall,'the real Agent must attempt the intentionally conflicting edit')
  const failed=resultEvents.find(event=>event.data.message?.toolCallId===failedCall.data.callId)
  assert.equal(failed?.data.message.isError,true);assert.notEqual(failed?.data.meta?.applied,true)
  let success
  if(legacyPtcMetadata){
   const successfulEdits=edits.filter(event=>event.data.callId!==failedCall.data.callId)
   assert.equal(successfulEdits.length,1,'the complete seven-step task must include one successful edit')
   success=resultEvents.find(event=>event.data.message?.toolCallId===successfulEdits[0].data.callId&&!event.data.message.isError)
   assert.ok(success,'the successful nested edit must persist its ordinary result')
   const nested=status.events.filter(event=>event.type==='tool/ptc-dispatch')
   assert.ok(nested.some(event=>event.data.name==='rw_exec'),'the same task must execute real nested compiler commands')
   assert.ok(nested.every(event=>event.data.meta===undefined),'this old host omits all nested presentation metadata, including command metadata')
   assert.ok(resultEvents.every(event=>event.data.meta?.applied!==true),'the old host must not invent an applied marker')
  }else{
   success=resultEvents.find(event=>event.data.meta?.kind==='dsh-remote.change'&&event.data.meta.applied===true)
   assert.ok(success,'the successful Agent edit must persist applied metadata')
   assert.equal(success.data.meta.path,project+'/src/main.c')
   assert.equal(success.data.meta.additions,1);assert.equal(success.data.meta.deletions,1)
   assert.ok(success.data.meta.diffs.some(diff=>diff.oldText.includes('#include <stdio.h>')&&diff.newText.includes('return 0;')&&diff.newText.includes('puts("REMOTE_BUILD_OK");')),'persist actual changed hunks with surrounding context, not just old/new arguments')
  }
  const successText=success.data.message.content.filter(part=>part.type==='text').map(part=>part.text).join('\n')
  assert.equal(successText,`edited ${project}/src/main.c: replaced 1 occurrence(s)`)
  const modelResult=status.modelResults.find(message=>message.toolCallId===success.data.message.toolCallId)||
   (process.env.IT_AGENT_PTC==='1'&&status.modelResults.find(message=>message.content.some(part=>part.type==='text'&&part.text.includes(successText))))
  assert.ok(modelResult,'the subsequent model step must consume the successful edit output')
  const modelText=modelResult?.content.filter(part=>part.type==='text').map(part=>part.text).join('\n')||''
  if(process.env.IT_AGENT_PTC!=='1')assert.equal(modelText,successText,'model-visible output remains unchanged by UI metadata')
  else assert.ok(modelText.includes(successText),'PTC returns the ordinary edit output through run_code')
  assert.doesNotMatch(modelText,/oldText|newText|dsh-remote\.change|"diffs"/)
  if(legacyPtcMetadata){
   const row=page.locator('[data-rw-agent-tool=rw_edit][data-rw-agent-status=completed]').first()
   await row.waitFor()
   const header=row.locator('button[aria-expanded]').first()
   if(await header.getAttribute('aria-expanded')==='false')await header.click()
   assert.equal(await page.locator('[data-rw-applied-change]').count(),0,'without persisted metadata no card may claim an applied diff')
   assert.match(await row.innerText(),/请求的替换片段/)
   assert.match(await row.innerText(),/记录未保存完整差异/)
   const snippets=row.locator('.dsh-rw-agent-output')
   assert.equal(await snippets.nth(0).innerText(),'puts("REMOTE_BUILD_OK")')
   assert.equal(await snippets.nth(1).innerText(),'puts("REMOTE_BUILD_OK");')
   assert.equal(await snippets.nth(2).innerText(),successText)
   assert.doesNotMatch(await row.innerText(),/已应用到远端|#include <stdio.h>/,'requested fragments must not become a fabricated full-context applied diff')
   await row.scrollIntoViewIfNeeded();await page.screenshot({path:path.join(artifactDir,'agent-legacy-edit-snippets.png')})
  }else{
   const applied=page.locator('[data-rw-agent-tool=rw_edit] [data-rw-applied-change]').first()
   await applied.waitFor();assert.match(await applied.innerText(),/已应用到远端/)
   assert.match(await applied.innerText(),/\+1\s*−1/)
   assert.match(await applied.innerText(),/#include <stdio.h>/)
   assert.match(await applied.innerText(),/puts\("REMOTE_BUILD_OK"\);/)
   assert.equal(await applied.locator('.dsh-rw-change-hunk').count(),0,'this host must render its shared native DiffBlock, not the fallback details preview')
   await applied.scrollIntoViewIfNeeded();await page.screenshot({path:path.join(artifactDir,'agent-applied-diff.png')})
  }
  if (['0.3.0-rc.3', '0.3.0-rc.4', '0.3.0-rc.5', '0.4.0-alpha.1', '0.4.0-alpha.2', '0.4.0-alpha.3', '0.4.0-rc.1', '0.4.0-rc.2'].includes(hostToolsVersion)) {
   const summary = page.locator('[data-rw-turn-changes]').last()
   await summary.waitFor()
   assert.match(await summary.innerText(), /已编辑 1 个远程文件/)
   assert.match(await summary.innerText(), /\+1\s*−1/)
   await summary.locator('button').first().click()
   assert.equal(await summary.locator('[data-rw-turn-file]').count(), 1)
   assert.match(await summary.innerText(), /REMOTE_BUILD_OK/)
   await summary.locator('[data-rw-turn-file]').click()
   await page.locator('[data-rw-file]:visible').last().getByText(/REMOTE_BUILD_OK/).first().waitFor()
   await summary.evaluate(el => el.scrollIntoView({block: 'center'}))
   await page.screenshot({path:path.join(artifactDir,'agent-turn-summary.png')})
  }
  const failedRow=page.locator('[data-rw-agent-tool=rw_edit][data-rw-agent-status=failed]').first()
  await failedRow.waitFor();assert.equal(await failedRow.locator('[data-rw-applied-change]').count(),0)
  assert.doesNotMatch(await failedRow.innerText(),/已应用到远端/)
  assert.doesNotMatch(await failedRow.innerText(),/请求的替换片段/,'a rejected edit must not be presented as a completed replacement')
  assert.match(await failedRow.innerText(),/old text not found/)
  await failedRow.scrollIntoViewIfNeeded();await page.screenshot({path:path.join(artifactDir,'agent-rejected-edit.png')})
  console.log(legacyPtcMetadata
   ?'PASS: full seven-step task; DSH tools 0.2.0-rc.2 PTC HOST LIMITATION: nested presentation metadata is not recorded. Successful edit shows requested before/after snippets and ordinary output; no fabricated applied diff; rejected edit stays failed; model output contains no diff metadata.'
   :'PASS: real Agent rejected edit has no applied marker; successful edit shows the shared native DiffBlock, actual context and counts; ordinary model-facing edit text is unchanged.')
 }
 await compileRow.getByRole('button',{name:'打开 src/main.c 第 3 行',exact:true}).click()
 const file=page.locator('[data-rw-file]:visible').last()
 await file.locator('[data-line=\"3\"]').waitFor()
 assert.ok(await file.locator('[data-line=\"3\"]').evaluate(el=>el.classList.contains('dsh-rw-line-flash')),'diagnostic must select the correct line')
 assert.match(await file.innerText(),/puts\(\"REMOTE_BUILD_OK\"\);/,'the sidebar must show the file the agent actually changed')
 await page.screenshot({path:path.join(artifactDir,'agent-file-result.png')})
 // Exercise the shipped workspace-files entry, with a remote-only file that
 // has never appeared in the local mirror.
 fs.writeFileSync(project+'/remote-only-entry.txt','REMOTE_ONLY_WORKSPACE_FILES\n')
 assert.equal(fs.existsSync(mirror.localMirror+'/remote-only-entry.txt'),false)
 await page.getByRole('button',{name:'新标签页',exact:true}).last().click()
 await page.getByRole('button',{name:/^工作区文件/}).first().click()
 const remoteOnly=page.locator('[data-rw-tree-row]').filter({hasText:'remote-only-entry.txt'}).first()
 await remoteOnly.waitFor()
 await remoteOnly.click()
 await page.locator('[data-rw-file]').filter({hasText:'REMOTE_ONLY_WORKSPACE_FILES'}).waitFor()
 await page.screenshot({path:path.join(artifactDir,'workspace-files-remote.png')})
 console.log('PASS: built-in workspace-files entry lists and opens remote-only files without a local mirror copy.')
 if(process.env.IT_STUDIO==='1'){
   const follow=page.getByRole('button',{name:'自动刷新远端文件',exact:true}).last()
   await follow.click()
   fs.writeFileSync(project+'/remote-only-entry.txt','UPDATED_BY_EXTERNAL_TOOL\n')
   await page.locator('[data-rw-file]').filter({hasText:'UPDATED_BY_EXTERNAL_TOOL'}).waitFor()
   await follow.click()
   const activityRequests=[]
   const recordRequest=req=>{
     const route=new URL(req.url()).pathname
     if(/\/dsh-remote\/git(?:\/|$)/.test(route))activityRequests.push('git')
     if(route.endsWith('/dsh-remote/studio'))activityRequests.push(req.postDataJSON()?.op)
   }
   page.on('request',recordRequest)
   await page.locator('[data-rw-studio-file]').last().click()
   const studio=page.locator('[data-rw-studio]')
   await studio.waitFor()
   await studio.locator('[data-rw-activity-event]').first().waitFor()
   const assertNoManualTools=async()=>{
     assert.equal(await studio.getAttribute('data-rw-studio'),'activity')
     assert.equal(await studio.getByRole('button',{name:/手动工具|Manual tools/i}).count(),0)
     assert.equal(await studio.locator('input,textarea').count(),0)
     assert.doesNotMatch(await studio.innerText(),/手动配置容器与服务|启动持久任务|创建快照|批量启动 Agent|运行已核对的计划/)
   }
   await assertNoManualTools()
   const summary=page.locator('[data-rw-turn-activity]').last()
   await summary.scrollIntoViewIfNeeded()
   assert.match(await summary.innerText(),/2 \/ 3/)
   await page.screenshot({path:path.join(artifactDir,'activity.png')})
   assert.equal(await studio.locator('input,textarea').count(),0)
   assert.equal(await studio.locator('[data-rw-activity-event]').count(),reviewFailure?6:5)
   assert.match(await studio.innerText(),/2 \/ 3/)
   assert.match(await studio.innerText(),/main\.c/)
   if(!reviewFailure)assert.match(await studio.innerText(),/重试成功/)
   assert.match(await studio.innerText(),/构建 · gcc/)
   await studio.locator('summary[title$="/main.c"]').first().click()
   await studio.locator('[data-rw-applied-change]').first().waitFor()
   await page.screenshot({path:path.join(artifactDir,'activity-diff.png')})
   await summary.click()
   await studio.locator('[data-rw-activity-event]').first().waitFor()
   assert.notEqual(await studio.getByLabel('查看轮次').inputValue(),'')
   const view=async name=>{
     const primary=['overview','runtime','team'].includes(name)
     if(primary)await studio.locator('[data-rw-view="'+name+'"]').click()
     else await studio.locator('nav select').selectOption({value:name})
     const pane=studio.locator('[data-rw-report="'+name+'"]')
     await pane.waitFor()
     assert.equal(await studio.getByLabel('查看轮次').count(),['runtime','team','resources'].includes(name)?0:1)
     await assertNoManualTools()
     return pane
   }
   const captureReport=async name=>page.screenshot({path:path.join(artifactDir,'report-'+name+'.png')})
   const overview=await view('overview')
   await overview.locator('[data-rw-live-strip]').waitFor()
   await captureReport('overview')
   assert.deepEqual(new Set(activityRequests),new Set(['info','liveSummary']),'overview may only request read-only Studio status')
   activityRequests.length=0
   assert.match(await (await view('impact')).innerText(),/puts/)
   await captureReport('impact')
   const checks=await view('checks')
   assert.match(await checks.innerText(),/100\.0%/)
   assert.match(await checks.innerText(),/expected/)
   await captureReport('checks')
   const metrics=await view('metrics')
   for(const name of ['QPS','P99']){
     assert.equal(await metrics.locator('[data-rw-chart="'+name+'"] circle').count(),5)
   }
   await captureReport('metrics')
   const artifacts=await view('artifacts')
   assert.match(await artifacts.innerText(),/measurements.md/)
   assert.ok(fs.existsSync(project+'/dist/measurements.md'))
   await captureReport('artifacts')
   const attachment=page.waitForEvent('download',{timeout:8000})
   await artifacts.getByRole('button',{name:'下载',exact:true}).last().click()
   const download=await attachment
   assert.equal(fs.readFileSync(await download.path(),'utf8'),fs.readFileSync(project+'/dist/measurements.md','utf8'))
   console.log('PASS: generated benchmark report downloaded byte-for-byte')
   const graph=await view('graph')
   assert.ok(await graph.locator('svg').count()>=2)
   assert.match(await graph.innerText(),/puts/)
   await captureReport('graph')
   page.off('request',recordRequest)
   assert.deepEqual(activityRequests,[],'transcript reports must not request Studio or Git data')
   console.log('PASS: read-only live overview and transcript-only reports, retry status and diff')
   const resources=await view('resources')
   await resources.locator('[data-rw-chart="CPU"]').waitFor({timeout:20000})
   assert.ok(await resources.locator('[data-rw-chart]').count()>=5)
   await resources.locator('[data-rw-chart="CPU"] circle').nth(1).waitFor({timeout:12000})
   await captureReport('resources')
   console.log('PASS: overview, diff impact, actual test result, benchmark samples, remote resources, artifact and relationship graphs')
   // Retired authoring controls must not surface in any activity view. Exercise
   // the existing, confirmed Studio operations directly on this fixture only.
   const studioRequest=(op,data={})=>post('/dsh-remote/studio',{sessionId:'remote-build-e2e',op,...data},{'X-DSH-Studio':'2'})
   const {scope,sessionId}=await studioRequest('info')
   assert.equal(sessionId,'remote-build-e2e')
   assert.match(scope,/^[0-9a-f]{64}$/)
   const write=(op,data)=>studioRequest(op,{...data,scope,confirmed:true})
   const waitForStudio=async(op,data,ready)=>{
     for(let attempt=0;attempt<60;attempt++){
       const result=await studioRequest(op,{scope,...data})
       if(ready(result))return result
       await page.waitForTimeout(250)
     }
     throw Error('Studio timed out waiting for '+op)
   }
   const decoded=reply=>Buffer.from(reply.chunk,'base64').toString('utf8')
   const command='printf STUDIO_E2E_OK'
   await assert.rejects(studioRequest('launch',{scope,command}),/HTTP 403/)
   await assert.rejects(studioRequest('launch',{scope:'stale',command,confirmed:true}),/HTTP 409/)
   const job=await write('launch',{command,label:'Studio SSH probe'})
   await waitForStudio('jobs',{},({jobs})=>jobs.some(j=>j.id===job.id&&j.status==='succeeded'))
   const output=await studioRequest('log',{scope,id:job.id})
   assert.equal(output.id,job.id)
   assert.equal(output.exitCode,0)
   assert.equal(decoded(output),'STUDIO_E2E_OK')
   console.log('PASS: scoped Studio API enforces confirmation and streams the original SSH job log')

   const file='remote-only-entry.txt'
   const beforeEdit=await write('checkpoint',{label:'before-test'})
   fs.writeFileSync(path.join(project,file),'EDITED_AFTER_CHECKPOINT\n')
   const afterEdit=await write('checkpoint',{label:'after-test'})
   const {snapshots}=await studioRequest('history',{scope})
   assert.deepEqual(snapshots.slice(0,2).map(s=>[s.id,s.label]),[[afterEdit.id,'after-test'],[beforeEdit.id,'before-test']])
   const snapshotsToCompare={before:beforeEdit.id,after:afterEdit.id}
   const {changes}=await studioRequest('delta',{scope,...snapshotsToCompare})
   const edit=changes.find(c=>c.path===file)
   assert.match(edit.patch,/-UPDATED_BY_EXTERNAL_TOOL/)
   assert.match(edit.patch,/\+EDITED_AFTER_CHECKPOINT/)
   const {restored}=await write('undo',{...snapshotsToCompare,paths:[file]})
   assert.deepEqual(restored,[file])
   assert.equal(fs.readFileSync(path.join(project,file),'utf8'),'UPDATED_BY_EXTERNAL_TOOL\n')
   assert.equal((await studioRequest('refs',{scope})).current,'main')

   const planned=await studioRequest('plan',{scope,steps:[{name:'probe',command:'printf FLOW_OK'}]})
   assert.equal(planned.steps[0].sessionId,sessionId)
   assert.equal(planned.steps[0].scope,scope)
   assert.equal(planned.steps[0].target,'127.0.0.1:'+project)
   const {flow}=await write('startFlow',{token:planned.token})
   await assert.rejects(write('startFlow',{token:planned.token}))
   const {flows}=await waitForStudio('flows',{},reply=>reply.flows.some(f=>f.id===flow.id&&f.state==='succeeded'))
   const completed=flows.find(f=>f.id===flow.id)
   assert.equal(completed.steps[0].id,flow.steps[0].id)
   assert.equal(decoded(await studioRequest('flowLog',{scope,id:completed.steps[0].id})),'FLOW_OK')
   const indexReply=await studioRequest('taskIndex',{sessionIds:[sessionId]})
   for(const original of [job,flow]){
     const indexed=indexReply.tasks.find(row=>row.jobId===original.id)
     assert.equal(indexed.sessionId,sessionId)
     const {task}=await studioRequest('taskDetail',{scope,runId:indexed.runId})
     assert.equal(task.status,'succeeded')
     assert.equal(task.jobId,original.id)
   }
   const listen=await e2ePort('IT_STUDIO_LISTEN_PORT')
   const service=(await import('node:http')).createServer((req,res)=>res.end('PREVIEW_FIXTURE'))
   await new Promise(resolve=>service.listen(0,'127.0.0.1',resolve))
   try{
     const {url}=await write('preview',{listenPort:listen,targetPort:service.address().port})
     assert.equal(url,'http://127.0.0.1:'+listen+'/')
     assert.equal((await studioRequest('info')).preview,url)
     assert.equal(await (await page.request.get(url)).text(),'PREVIEW_FIXTURE')
   }finally{
     try{await write('closePreview')}finally{service.close()}
   }
   assert.equal((await studioRequest('info')).preview,'')
   console.log('PASS: remote file refresh, snapshot history, net diff, undo, Git refs, workflow and real SSH preview')

   const branches=['alpha','beta'].map(name=>({name,prompt:'STUDIO_BRANCH_'+name}))
   const {submitted}=await write('parallel',{tasks:branches})
   assert.equal(submitted.length,branches.length)
   const {trees}=await studioRequest('trees',{scope})
   const tasks=branches.map(({name},i)=>{
     const checkout=trees.find(tree=>tree.name===name)
     assert.ok(submitted[i].sessionId,submitted[i].error)
     assert.equal(checkout.sessionId,submitted[i].sessionId)
     assert.equal(checkout.path,submitted[i].path)
     return {name,sessionId:checkout.sessionId}
   })
   const state=path.join(home,'.dsh-remote-studio')
   for(const job of tasks){
     const tree=fs.readdirSync(state).map(dir=>path.join(state,dir,'worktrees',job.name)).find(dir=>fs.existsSync(dir))
     assert.ok(tree)
     job.path=tree
   }
   assert.notEqual(tasks[0].sessionId,tasks[1].sessionId)
   for(let i=0;i<50&&!tasks.every(job=>fs.existsSync(job.path+'/branch.txt'));i++)await page.waitForTimeout(250)
   for(const job of tasks)assert.equal(fs.readFileSync(job.path+'/branch.txt','utf8'),job.name)
   assert.ok(!fs.existsSync(project+'/branch.txt'))
   if(process.env.IT_STUDIO_RESTART==='1'){
     const {sshRecipe}=await import(pathToFileURL(path.join(selectedPlugin,'lib/engine/core/ssh-recipe.js')))
     for(const job of tasks){
       const args={home:unidockHome,target:{transport:'ssh',machineRef:'127.0.0.1',sourceRoot:job.path},
         recipe:{id:'verify',cwd:job.path,argv:['sh','-c','cat branch.txt | tee -a once.txt'],expectExit:0},
         background:true,artifact:'once.txt',execFile:(_,__,opts)=>execFileSync('/bin/sh',['-s'],{
           ...opts,env:{HOME:home,SSH_CONNECTION:'127.0.0.1 321 127.0.0.1 '+server.port}})}
       const {planId}=sshRecipe(args)
       sshRecipe({...args,planId})
     }
     const name=tasks[0].name
     const {history}=await studioRequest('treeTasks',{scope,name})
     assert.equal(history.total,1)
     const {planId}=history.tasks[0]
     const {task:record}=await waitForStudio('treeTail',{name,planId},reply=>reply.task.status==='VERIFIED')
     assert.equal(record.tail,name)
     assert.equal(record.artifact.path,'once.txt')
     const {task:download}=await studioRequest('treeDownload',{scope,name,planId})
     assert.equal(Buffer.from(download.artifact.bytes,'base64').toString('utf8'),name)
     console.log('PASS: Studio found the background task, checked its log and downloaded the current artifact')
   }
   const team=await view('team')
   await team.getByText('已关闭 Unidock 自动安装。',{exact:true}).waitFor()
   await team.getByText('STUDIO_BRANCH_alpha',{exact:true}).first().waitFor()
   await team.getByText('STUDIO_BRANCH_beta',{exact:true}).first().waitFor()
   // The compact team cards show the task; final model output lives in the team response.
   await waitForStudio('team',{},({agents})=>tasks.every(({name})=>
     agents.some(agent=>agent.name===name&&agent.result?.includes('Independent checkout '+name))))
   console.log('PASS: two real sessions on distinct SSH worktrees edit different files without touching the root')

   // Join from this process using the selected plugin's on-disk store. No external CLI is run.
   const {createCollabStore}=await import(pathToFileURL(path.join(selectedPlugin,'lib/engine/collab/session.js')))
   const peer=createCollabStore({rootDir:path.join(unidockHome,'sessions')})
   const {session}=await write('collabCreate',{title:'Studio review',agentId:'studio-lead'})
   const collabSessionId=session.sessionId
   const {task}=await write('collabTaskCreate',{collabSessionId,agentId:'studio-lead',title:'Review remote build',paths:['src/main.c']})
   peer.joinSession(collabSessionId,{agentId:'studio-peer',host:'codex',role:'reviewer',worktree:project})
   peer.claimTask(collabSessionId,{agentId:'studio-peer',taskId:task.taskId})
   peer.postMessage(collabSessionId,{fromAgentId:'studio-peer',taskId:task.taskId,text:'STUDIO_REVIEW_READY'})
   const roster=team.locator('[data-rw-team-roster]')
   await roster.getByText('studio-peer',{exact:true}).waitFor({timeout:20000})
   await roster.getByText('studio-lead',{exact:true}).waitFor()
   const board=team.locator('[data-rw-team-tasks]')
   await board.getByText(/Review remote build/).first().waitFor()
   await board.getByText('studio-peer',{exact:true}).waitFor()
   await team.getByText(/STUDIO_REVIEW_READY/).waitFor()
   await captureReport('team')
   await page.screenshot({path:path.join(artifactDir,'studio-agents.png')})
   console.log('PASS: a second process claims a Studio task and posts a message, visible on the live team board')

   // Both endpoints share the test machine. Each preview needs its own local port.
   const targetPort=await e2ePort('IT_STUDIO_TARGET_PORT')
   fs.mkdirSync(path.join(project,'preview'))
   fs.writeFileSync(path.join(project,'preview/index.html'),'STUDIO_LIVE_PREVIEW')
   const checkPreview=async(pane,frame)=>{
     await pane.frameLocator(frame).getByText('STUDIO_LIVE_PREVIEW',{exact:true}).waitFor()
     const preview=new URL(await pane.locator(frame).getAttribute('src'))
     assert.equal(preview.hostname,'127.0.0.1')
     assert.ok(Number(preview.port)>0)
     assert.notEqual(Number(preview.port),targetPort)
     assert.equal((await studioRequest('info')).preview,preview.href)
     return preview
   }
   const managed=await write('serviceStart',{name:'studio-preview',port:targetPort,
     command:'python3 -u -m http.server '+targetPort+' --bind 127.0.0.1 --directory preview'})
   assert.equal(managed.kind,'service')
   assert.ok(managed.owned&&managed.id)
   const waitStopped=()=>waitForStudio('log',{id:managed.id},job=>job.status==='cancelled')
   let stopped=false
   try{
     await waitForStudio('services',{},({services})=>services.some(s=>s.id===managed.id&&s.status==='running'))
     const listening=await waitForStudio('log',{id:managed.id},reply=>decoded(reply).includes('Serving HTTP on 127.0.0.1 port '+targetPort))
     const runtime=await view('runtime')
     await runtime.getByText('studio-preview',{exact:true}).waitFor({timeout:20000})
     await runtime.locator('[data-rw-preview-port="'+targetPort+'"]').click({timeout:20000})
     const frame='iframe[title="Live Preview"]'
     const preview=await checkPreview(runtime,frame)
     await waitForStudio('log',{id:managed.id,offset:listening.offset},reply=>/GET \/ HTTP\/1\.[01]" 200/.test(decoded(reply)))
     await page.screenshot({path:path.join(artifactDir,'studio-services.png')})
     await captureReport('runtime')
     // Reopen the board to exercise liveSummary restoration, not just the click result.
     await view('overview')
     await view('runtime')
     await runtime.frameLocator(frame).getByText('STUDIO_LIVE_PREVIEW',{exact:true}).waitFor()
     assert.equal(await runtime.locator(frame).getAttribute('src'),preview.href)
     await runtime.locator('[data-rw-close-preview]').click()
     await runtime.locator(frame).waitFor({state:'detached'})
     assert.equal((await studioRequest('info')).preview,'')
     const active=studio.locator('[data-rw-active-runs] > div').filter({hasText:'studio-preview'})
     await active.getByRole('button',{name:'停止',exact:true}).click()
     await active.getByRole('button',{name:'确认停止',exact:true}).waitFor()
     assert.equal((await studioRequest('log',{scope,id:managed.id,metadataOnly:true})).status,'running')
     const [stop]=await Promise.all([
       page.waitForResponse(res=>res.url().endsWith('/dsh-remote/studio')&&res.request().postDataJSON()?.op==='serviceStop'),
       active.getByRole('button',{name:'确认停止',exact:true}).click(),
     ])
     const stopRequest=stop.request().postDataJSON()
     assert.ok(stop.ok()&&stopRequest.confirmed&&stopRequest.sessionId===sessionId&&stopRequest.scope===scope&&stopRequest.id===managed.id)
     await waitStopped()
     stopped=true
     await runtime.getByText('cancelled',{exact:true}).waitFor({timeout:20000})
     await active.waitFor({state:'detached',timeout:20000})
     console.log('PASS: confirmed stop in AI activity ends the original service and refreshes its status')
   }finally{
     try{
       if((await studioRequest('info')).preview)await write('closePreview')
     }finally{
       if(!stopped){
         await write('serviceStop',{id:managed.id})
         await waitStopped()
       }
     }
   }
   console.log('PASS: live preview opens a managed loopback service through a separate SSH forward and closes it')
   if(process.env.IT_STUDIO_RESTART==='1'){
     const pid=child.pid
     for(const job of tasks){
       const {scope:childScope}=await studioRequest('info',{sessionId:job.sessionId})
       job.scope=childScope
       const launched=await studioRequest('launch',{sessionId:job.sessionId,scope:childScope,
         command:'cat branch.txt | tee -a result.txt',confirmed:true})
       job.id=launched.id
       await waitForStudio('jobs',{sessionId:job.sessionId,scope:childScope},({jobs})=>
         jobs.some(item=>item.id===job.id&&item.status==='succeeded'))
     }
     const before=tasks.map(job=>fs.statSync(job.path+'/branch.txt').mtimeMs)
     await page.goto('about:blank')
     child.kill('SIGTERM')
     await new Promise(resolve=>child.once('exit',resolve))
     const relink=process.env.IT_STUDIO_RELINK==='1'
     if(relink){
       const index=path.join(home,'studio-worktrees',scope+'.json')
       const stored=JSON.parse(fs.readFileSync(index,'utf8'))
       stored.children.find(c=>c.name===tasks[0].name).childScope='f'.repeat(64)
       fs.writeFileSync(index,JSON.stringify(stored))
     }
     log=''
     child=startHost()
     await page.goto(await hostUrl())
     assert.notEqual(child.pid,pid)
     const parent=await post('/agent-e2e/reopen',{})
     assert.equal(parent.sessionId,'remote-build-e2e')
     const unloaded=await studioRequest('trees',{scope})
     for(const tree of unloaded.trees)if(tree.resumeScope){
       const resume=write('treeResume',{name:tree.name,childScope:tree.resumeScope})
       if(relink&&tree.name===tasks[0].name)await assert.rejects(resume)
       else await resume
     }
     if(relink){
       const name=tasks[0].name
       const {choices}=await studioRequest('treeCandidates',{name,scope})
       assert.deepEqual(choices.ids,[tasks[0].sessionId])
       await assert.rejects(studioRequest('treeReview',{name,scope,candidate:tasks[1].sessionId}))
       const {repair}=await studioRequest('treeReview',{name,scope,candidate:choices.ids[0]})
       await assert.rejects(studioRequest('treeRelink',{scope,token:repair.token}))
       await write('treeRelink',{token:repair.token})
       await assert.rejects(write('treeRelink',{token:repair.token}))
       console.log('PASS: stale session review rejected sibling, blocked unconfirmed change and linked original target exactly once')
     }
     const restored=await studioRequest('trees',{scope})
     for(const [i,task] of tasks.entries()){
       const tree=restored.trees.find(row=>row.name===task.name)
       assert.equal(tree?.path,task.path)
       assert.equal(tree?.sessionId,task.sessionId)
       const {history}=await studioRequest('treeTasks',{scope,name:tree.name})
       assert.equal(history.total,1)
       const {planId}=history.tasks[0]
       const {task:record}=await studioRequest('treeTail',{scope,name:tree.name,planId})
       assert.equal(record.status,'VERIFIED')
       assert.equal(record.tail,task.name)
       assert.equal(fs.readFileSync(task.path+'/once.txt','utf8'),task.name)
       await assert.rejects(studioRequest('treeDownload',{scope,name:tasks[1-i].name,planId}))
       const {jobs}=await studioRequest('jobs',{scope:task.scope,sessionId:task.sessionId})
       assert.deepEqual(jobs.map(item=>item.id),[task.id])
       assert.equal(fs.readFileSync(task.path+'/result.txt','utf8'),task.name)
       assert.equal(fs.readFileSync(task.path+'/branch.txt','utf8'),task.name)
       assert.equal(fs.statSync(task.path+'/branch.txt').mtimeMs,before[i])
     }
     assert.ok(!fs.existsSync(project+'/branch.txt'))
     assert.ok(!fs.existsSync(project+'/result.txt'))
     console.log('PASS: DSH Web restart restored both worktree sessions, task IDs and artifacts without duplicate writes')
   }
 }
 assert.deepEqual(errors,[])
 fs.rmSync(path.join(artifactDir,'agent-failure.png'),{force:true})
 console.log('Artifacts:',artifactDir)
 console.log('Plugin mode:',process.env.IT_AGENT_SOURCE==='1'?'SOURCE OVERLAY (development acceptance)':'INSTALLED CANDIDATE')
 console.log('Model mode:',live?'LIVE DEEPSEEK':'SCRIPTED')
 console.log('PASS: real DSH Web agent loop, real SSH/SFTP disk, real compiler failure/fix/build/run, conversation rendering.')
}catch(e){if(browser){const page=browser.contexts()[0]?.pages()[0];if(page)await page.screenshot({path:path.join(artifactDir,'agent-failure.png')})}throw e}
finally{if(browser)await browser.close();child.kill('SIGTERM');await new Promise(r=>child.exitCode!==null?r():child.once('exit',r));await server.close();fs.rmSync(home,{recursive:true,force:true})}
