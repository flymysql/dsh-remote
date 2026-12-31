// Standalone minimalist live workbench server (`unidock ui`).
//
// Zero external dependencies. Binds strictly to loopback (`127.0.0.1`), serves a
// calm, zero-form real-time board for any coding agent host (Codex, Claude Code,
// Cursor, OpenCode, or DSH) reading the shared ~/.unidock/ store.
import http from 'node:http'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

const { version: cliVersion } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const engine = new URL(existsSync(new URL('../engine/', import.meta.url)) ? '../engine/' : '../../../lib/engine/', import.meta.url)
const { createCollabStore } = await import(new URL('collab/session.js', engine))
const { assessCollabOpportunity, createCollabDispatcher } = await import(new URL('collab/dispatch.js', engine))
const { createTaskHandoffStore, defaultUnidockHome } = await import(new URL('core/task-ref.js', engine))

const CSP = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'"

function rejectUntrustedUiRequest(req, port) {
  const p = String(port)
  const allowedHosts = new Set([`127.0.0.1:${p}`, `localhost:${p}`, `[::1]:${p}`])
  const host = String(req.headers.host || '').trim().toLowerCase()
  if (!host || !allowedHosts.has(host)) return 'Untrusted Host header'
  const secFetchSite = String(req.headers['sec-fetch-site'] || '').trim().toLowerCase()
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    return 'Cross-site request blocked'
  }
  const origin = String(req.headers.origin || '').trim()
  if (origin) {
    let originHost = ''
    try {
      const parsed = new URL(origin)
      if (parsed.protocol === 'http:') originHost = parsed.host.toLowerCase()
    } catch {}
    if (!originHost || !allowedHosts.has(originHost)) return 'Untrusted Origin header'
  }
  return ''
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(body)
}

function readJsonBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > maxBytes) {
        reject(Object.assign(new Error('Body too large'), { status: 413 }))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim()
        resolve(raw ? JSON.parse(raw) : {})
      } catch {
        reject(Object.assign(new Error('Invalid JSON'), { status: 400 }))
      }
    })
    req.on('error', reject)
  })
}

function listBindingsSummary(unidockHome) {
  const dir = path.join(unidockHome, 'bindings')
  if (!existsSync(dir)) return []
  const items = []
  for (const file of readdirSync(dir)) {
    if (!file.endsWith('.json')) continue
    try {
      const data = JSON.parse(readFileSync(path.join(dir, file), 'utf8'))
      items.push({
        name: data.bundleName || file.slice(0, -5),
        transport: data.target?.transport || 'local',
        target: data.target?.machineRef || 'local',
        sourceRoot: data.target?.sourceRoot || '',
        container: data.target?.container || null,
        slots: Object.keys(data.slots || {}),
        updatedAt: data.updatedAt || null,
      })
    } catch {}
  }
  return items.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
}

function renderHtml(version) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Unidock · Live Agent Board</title>
<style>
  :root {
    --bg: #0f1117;
    --panel: #151821;
    --card: rgba(255,255,255,0.035);
    --hover: rgba(255,255,255,0.065);
    --border: rgba(255,255,255,0.09);
    --text: #eceef4;
    --muted: #8b94a6;
    --primary: #3b82f6;
    --green: #3ecf8e;
    --blue: #4c8ef7;
    --purple: #9d7bff;
    --amber: #f5b942;
    --red: #f06a72;
  }
  @media (prefers-color-scheme: light) {
    :root {
      --bg: #f6f7fa;
      --panel: #ffffff;
      --card: rgba(15,23,42,0.025);
      --hover: rgba(15,23,42,0.05);
      --border: rgba(15,23,42,0.1);
      --text: #111827;
      --muted: #6b7280;
      --primary: #2563eb;
      --green: #16a34a;
      --blue: #2563eb;
      --purple: #7c3aed;
      --amber: #d97706;
      --red: #dc2626;
    }
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--text);
    font: 13.5px/1.6 -apple-system, BlinkMacSystemFont, "PingFang SC", "Inter", system-ui, sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  .wrap { max-width: 960px; margin: 0 auto; padding: 26px 22px 48px; }
  header {
    display: flex; align-items: center; justify-content: space-between;
    gap: 12px; flex-wrap: wrap; padding-bottom: 16px;
    border-bottom: 1px solid var(--border); margin-bottom: 18px;
  }
  .brand { display: flex; align-items: center; gap: 10px; }
  .brand h1 { margin: 0; font-size: 17px; font-weight: 650; letter-spacing: -0.01em; }
  .ver { font-size: 11.5px; color: var(--muted); }
  .drivers { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; font-size: 12px; color: var(--muted); }
  .tabs { display: flex; gap: 6px; margin-bottom: 16px; }
  .tab {
    border: 0; background: transparent; color: var(--muted); cursor: pointer;
    padding: 6px 13px; border-radius: 8px; font: inherit; font-size: 13px;
  }
  .tab[aria-pressed="true"] { background: var(--primary); color: #fff; font-weight: 600; }
  .dot { width: 7px; height: 7px; border-radius: 50%; display: inline-block; flex-shrink: 0; }
  .dot.pulse { box-shadow: 0 0 0 3px color-mix(in srgb, var(--green) 24%, transparent); }
  .inline { display: inline-flex; align-items: center; gap: 6px; }
  .grid { display: grid; gap: 14px; }
  .card {
    background: var(--panel); border: 1px solid var(--border); border-radius: 13px;
    padding: 16px 18px; display: grid; gap: 12px;
  }
  .spread { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; }
  .muted { font-size: 12px; color: var(--muted); }
  .bar { height: 5px; border-radius: 5px; background: var(--hover); overflow: hidden; }
  .bar > span { display: block; height: 100%; background: var(--green); border-radius: 5px; transition: width .25s ease; }
  .roster { display: flex; flex-wrap: wrap; gap: 14px; font-size: 12.5px; }
  .callout { background: var(--hover); border-radius: 9px; padding: 9px 12px; font-size: 12.5px; }
  .rows { display: grid; }
  .row {
    display: flex; justify-content: space-between; align-items: center; gap: 10px;
    padding: 9px 0; border-top: 1px solid var(--border);
  }
  .row:first-child { border-top: 0; padding-top: 2px; }
  .row:last-child { padding-bottom: 2px; }
  .btn-stop {
    border: 1px solid var(--border); background: transparent; color: var(--red);
    border-radius: 7px; padding: 3px 10px; font-size: 11.5px; cursor: pointer;
  }
  .btn-stop:hover { background: color-mix(in srgb, var(--red) 10%, transparent); }
  details summary { cursor: pointer; color: var(--muted); font-size: 12px; user-select: none; }
  pre {
    margin: 8px 0 0; padding: 10px 12px; border-radius: 8px;
    background: var(--card); border: 1px solid var(--border);
    font: 11.5px/1.55 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    overflow: auto; max-height: 220px; white-space: pre-wrap; word-break: break-word;
  }
  .empty { padding: 28px 20px; text-align: center; color: var(--muted); }
</style>
</head>
<body>
  <div class="wrap">
    <header>
      <div class="brand">
        <span class="dot pulse" style="background:var(--green)"></span>
        <h1>Unidock</h1>
        <span class="ver">v${String(version).replace(/[<>&"]/g, '')}</span>
      </div>
      <div id="drivers" class="drivers">正在同步…</div>
    </header>
    <nav class="tabs" aria-label="视图">
      <button type="button" class="tab" data-tab="teams" aria-pressed="true">协作</button>
      <button type="button" class="tab" data-tab="bundles" aria-pressed="false">环境包</button>
    </nav>
    <main id="root" class="grid"></main>
  </div>
<script>
(() => {
  const root = document.getElementById('root');
  const driversEl = document.getElementById('drivers');
  let activeTab = 'teams';
  let latestState = null;

  const hostColor = (h) => ({ dsh: 'var(--green)', codex: 'var(--blue)', claude: 'var(--amber)', cursor: 'var(--purple)', opencode: '#0891b2', gemini: '#06b6d4' }[h] || 'var(--muted)');
  const taskMark = (s) => ({
    done: ['✓', 'var(--green)'], review: ['◎', 'var(--blue)'], in_progress: ['▶', 'var(--blue)'],
    claimed: ['●', 'var(--amber)'], blocked: ['!', 'var(--red)'], failed: ['✕', 'var(--red)'], open: ['○', 'var(--muted)'],
  }[s] || ['·', 'var(--muted)']);
  const esc = (s) => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');

  for (const btn of document.querySelectorAll('.tab')) {
    btn.addEventListener('click', () => {
      activeTab = btn.dataset.tab;
      for (const b of document.querySelectorAll('.tab')) b.setAttribute('aria-pressed', String(b === btn));
      if (latestState) render(latestState);
    });
  }

  async function stopRun(sessionId, runId) {
    const response = await fetch('/api/cancel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Unidock-UI': '1' },
      body: JSON.stringify({ sessionId, runId }),
    });
    const result = await response.json();
    if (result.error) window.alert(result.error);
    await refresh();
  }
  window.__unidockStop = stopRun;

  function render(state) {
    const avail = (state.drivers || []).filter(d => d.available);
    driversEl.innerHTML = avail.length
      ? avail.map(d => '<span class="inline" style="color:var(--text)"><span class="dot" style="background:' + hostColor(d.host) + '"></span>' + esc(d.label) + '</span>').join('') +
        '<span class="muted">自动刷新</span>'
      : '<span class="muted">未检测到外部 Agent CLI</span>';

    if (activeTab === 'teams') {
      const sessions = state.sessions || [];
      if (!sessions.length) {
        const hint = avail.length
          ? '本机已检测到 ' + avail.map(d => esc(d.label)).join(' / ') + ' —— 在 Codex、DSH 或 Claude 中开始多 Agent 协作后，进度会自动出现在这里。'
          : '暂无进行中的协作。让 AI 用 Unidock 创建协作组后，进度会自动显示在这里。';
        root.innerHTML = '<div class="card empty"><div><strong>多 Agent 实时看板</strong></div><div style="margin-top:6px">' + hint + '</div></div>';
        return;
      }
      root.innerHTML = sessions.map(s => {
        const tasks = s.tasks || [];
        const done = tasks.filter(t => t.status === 'done').length;
        const pct = tasks.length ? Math.round(done * 100 / tasks.length) : 0;
        const runs = s.runs || [];
        const runningSet = new Set(runs.filter(r => r.status === 'running').map(r => r.agentId));
        const handoff = (s.handoffs || []).filter(h => h.status === 'pending' && h.expiresAt > Date.now()).at(-1);
        const lastMsg = (s.messages || []).at(-1);
        return '<section class="card">' +
          '<div class="spread"><strong>' + esc(s.title) + '</strong><span class="muted">' +
            (runningSet.size ? runningSet.size + ' 个运行中 · ' : '') + done + ' / ' + tasks.length + ' 完成</span></div>' +
          (tasks.length ? '<div class="bar"><span style="width:' + pct + '%"></span></div>' : '') +
          '<div class="roster">' + (s.members || []).map(m =>
            '<span class="inline"><span class="dot' + (runningSet.has(m.agentId) ? ' pulse' : '') + '" style="background:' + hostColor(m.host) + '"></span>' +
            esc(m.agentId) + (runningSet.has(m.agentId) ? ' <span style="font-size:11px;color:var(--green)">运行中</span>' : '') + '</span>'
          ).join('') + '</div>' +
          (handoff ? '<div class="callout"><strong>' + esc(handoff.fromAgentId) + ' → ' + esc(handoff.toAgentId) + '</strong> ' + esc(handoff.summary) + '</div>' : '') +
          (tasks.length ? '<div class="rows">' + tasks.map(t => {
            const [icon, color] = taskMark(t.status);
            return '<div class="row"><span><span style="color:' + color + ';margin-right:8px">' + icon + '</span>' + esc(t.title) + '</span>' +
              '<span class="muted">' + esc(t.owner || '') + '</span></div>';
          }).join('') + '</div>' : '') +
          (runs.length ? '<div class="rows">' + runs.slice(0, 4).map(r =>
            '<div class="row"><span class="inline"><span class="dot' + (r.status === 'running' ? ' pulse' : '') + '" style="background:' +
              (r.status === 'running' ? 'var(--green)' : r.status === 'completed' ? 'var(--blue)' : 'var(--red)') + '"></span>' +
              esc(r.agentId) + ' <span class="muted">(' + esc(r.host) + ' · ' + esc(r.status) + ')</span></span>' +
              (r.status === 'running'
                ? '<button class="btn-stop" onclick="window.__unidockStop(\\'' + esc(s.sessionId) + '\\',\\'' + esc(r.runId) + '\\')">停止</button>'
                : '<span class="muted">' + esc((r.summary || '').split('\\n')[0].slice(0, 48)) + '</span>') +
            '</div>'
          ).join('') + '</div>' : '') +
          (runs[0]?.logTail ? '<details><summary>查看最近执行输出</summary><pre>' + esc(runs[0].logTail) + '</pre></details>' : '') +
          (lastMsg ? '<div class="muted">' + esc(lastMsg.fromAgentId) + '：' + esc(lastMsg.text) + '</div>' : '') +
        '</section>';
      }).join('');
      return;
    }

    const bindings = state.bindings || [];
    const grants = state.grants || [];
    if (!bindings.length && !grants.length) {
      root.innerHTML = '<div class="card empty"><div><strong>可移植环境包（Unidock Bundles）</strong></div><div style="margin-top:6px">使用 <code>unidock pack</code> 与 <code>unidock bind</code> 后，已绑定的目标环境与限时授权会自动显示在这里。</div></div>';
      return;
    }
    root.innerHTML =
      (bindings.length ? '<section class="card"><div class="spread"><strong>已绑定的目标环境</strong><span class="muted">' + bindings.length + ' 项</span></div><div class="rows">' +
        bindings.map(b => '<div class="row"><span class="inline"><span class="dot" style="background:var(--green)"></span><strong>' + esc(b.name) + '</strong> <span class="muted">' + esc(b.transport + ' · ' + b.target) + '</span></span><span class="muted">' + esc(b.sourceRoot) + '</span></div>').join('') +
      '</div></section>' : '') +
      (grants.length ? '<section class="card"><div class="spread"><strong>限时只读共享授权</strong><span class="muted">' + grants.length + ' 项活跃</span></div><div class="rows">' +
        grants.map(g => '<div class="row"><span>' + esc(g.label) + '</span><span class="muted">' + esc(g.status) + '</span></div>').join('') +
      '</div></section>' : '');
  }

  async function refresh() {
    try {
      const res = await fetch('/api/state', { cache: 'no-store' });
      if (!res.ok) return;
      latestState = await res.json();
      render(latestState);
    } catch {}
  }

  refresh();
  if (!location.search.includes('once=1')) {
    setInterval(() => { if (!document.hidden) refresh(); }, 2000);
  }
})();
</script>
</body>
</html>`
}

/**
 * Start the loopback-only minimalist Unidock live board HTTP server.
 */
export async function startUiServer({
  unidockHome = defaultUnidockHome(),
  port = 0,
  version,
  env = process.env,
} = {}) {
  version ||= cliVersion
  const home = path.resolve(unidockHome)
  const sessionsDir = path.join(home, 'sessions')
  const team = createCollabStore({ rootDir: sessionsDir })
  const dispatcher = createCollabDispatcher({ collabStore: team, rootDir: sessionsDir, unidockHome: home, env })
  const grants = createTaskHandoffStore({ grantsDir: path.join(home, 'grants') })
  const html = renderHtml(version)

  const snapshot = () => {
    const drivers = dispatcher.listDrivers()
    const summaries = team.listSessions()
    const sessions = summaries.slice(0, 12).map((item) => {
      try {
        const full = team.getSessionState(item.sessionId)
        const runs = dispatcher.listRuns(item.sessionId).slice(0, 6).map((r, idx) => {
          if (idx === 0) {
            try { return dispatcher.getRun(item.sessionId, r.runId, { tailChars: 2400 }) } catch {}
          }
          return r
        })
        return { ...full, runs }
      } catch {
        return null
      }
    }).filter(Boolean)
    const opportunity = assessCollabOpportunity({
      detectedDrivers: drivers,
      activeSessions: summaries,
      workspaceKind: 'local',
      policy: 'workspace-write',
    })
    return {
      version,
      unidockHome: home,
      drivers,
      opportunity,
      sessions,
      bindings: listBindingsSummary(home),
      grants: grants.listActive(),
    }
  }

  let actualPort = Number(port) || 0

  const server = http.createServer(async (req, res) => {
    try {
      const rejection = rejectUntrustedUiRequest(req, actualPort)
      if (rejection) {
        sendJson(res, 403, { ok: false, error: rejection })
        return
      }
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Content-Security-Policy': CSP,
          'X-Content-Type-Options': 'nosniff',
        })
        res.end(html)
        return
      }
      if (req.method === 'GET' && url.pathname === '/api/state') {
        sendJson(res, 200, snapshot())
        return
      }
      if (req.method === 'POST' && url.pathname === '/api/cancel') {
        if (req.headers['x-unidock-ui'] !== '1') {
          sendJson(res, 403, { ok: false, error: 'Missing X-Unidock-UI header' })
          return
        }
        const body = await readJsonBody(req)
        const result = dispatcher.cancel(body.sessionId, body.runId)
        sendJson(res, 200, { ok: true, ...result })
        return
      }
      sendJson(res, 404, { ok: false, error: 'Not found' })
    } catch (err) {
      sendJson(res, err.status || 400, { ok: false, error: String(err.message || err) })
    }
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(Number(port) || 0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })

  const address = server.address()
  actualPort = typeof address === 'object' && address ? address.port : Number(port)
  const url = `http://127.0.0.1:${actualPort}/`

  return {
    server,
    port: actualPort,
    url,
    snapshot,
    close: () => new Promise((resolve) => {
      dispatcher.dispose()
      server.close(() => resolve())
    }),
  }
}
