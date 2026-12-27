import { test } from 'node:test'
import A from 'node:assert/strict'
import { buildDesktop, terminalPermissions } from '../desktop.mjs'
import { Store } from '../store.mjs'
import { spawnSync } from 'node:child_process'
import { git } from '../workspace.mjs'
import { plan } from '../engine.mjs'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'

test('Desktop assigns matching slots independently', () => {
  const jobs = plan(
    {
      members: [{ role: 'QA' }, { role: 'QA' }],
      team: ['default', 'default'],
      protected: [],
    },
    {
      tasks: ['a', 'b'].map((id) => ({
        id,
        role: 'QA',
        needs: [],
        goal: 'test',
        files: [id],
      })),
    },
  )
  A.deepEqual(
    jobs.map((t) => t.slot),
    [0, 1],
  )
})
test('Akses server: origin dan token wajib', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-desk-'))
  const app = buildDesktop({ home, connected: () => true, probe: async () => null })
  const url = new URL(await app.listen())
  t.after(() => app.shutdown())
  const call = (origin, tok = url.hash.slice(1)) =>
    fetch(url.origin + '/action', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Astra': tok },
      body: JSON.stringify({ op: 'refresh' }),
    })
  A.equal((await call('https://example.org')).status, 403)
  A.equal((await call(url.origin, 'salah')).status, 403)
  A.equal((await call(url.origin)).status, 200)
  A.equal((await (await call(url.origin)).json()).error, undefined)
  await (await fetch(url.origin + '/action', {
    method: 'POST',
    headers: { Origin: url.origin, 'Content-Type': 'application/json', 'X-Astra': url.hash.slice(1) },
    body: JSON.stringify({ op: 'rename', name: 'default', label: 'Kantor' }),
  })).json()
  A.equal(app.state().labels.default, 'Kantor')
})

test('Pindah akun dan model bawaan saat kuota habis', async () => {
  const { Pool } = await import('../runtime.mjs')
  const seen = []
  const fail = (msg, kind) => Object.assign(Error(msg), { kind })
  const invoke = async ({ name, model }) => {
    seen.push(name + ':' + (model || '-'))
    if (name === 'default') throw fail('Kuota akun default habis', 'quota')
    if (model) throw fail('Model tidak didukung', 'model')
    return { ok: true }
  }
  const r = { team: ['default'], spare: ['default', 'satu'], exhausted: [], options: { model: 'x' }, tokens: [] }
  const pool = new Pool(r, () => {}, () => {}, invoke)
  const { answer } = await pool.ask({ id: 'j', slot: 0, epoch: 0 }, 'Manajer', 'p', new AbortController().signal)
  A.deepEqual(answer, { ok: true })
  A.deepEqual(seen, ['default:x', 'satu:x', 'satu:-'])
})

test('Project authorization configures supported terminals without changing custom commands', () => {
  A.deepEqual(terminalPermissions('codex',false), ['-s','workspace-write','-a','on-request'])
  const args = terminalPermissions('codex',true)
  A.deepEqual(args.slice(0,4), ['-s','workspace-write','-a','never'])
  A.equal(args.filter(x => x.includes('approval_mode')).length,8)
  A.deepEqual(terminalPermissions('opencode',true), ['--auto'])
  A.deepEqual(terminalPermissions('opencode',false), [])
  A.ok(terminalPermissions('claude',true).includes('dontAsk'))
  A.deepEqual(terminalPermissions('custom',true), [])
})

test('Reopening a project signals the existing desktop and preserves its exclusive writer', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-owner-'))
  const owner = new Store(home, home)
  t.after(() => {
    owner.close()
    fs.rmSync(home, { recursive: true, force: true })
  })
  A.throws(() => new Store(home, home), e => !e.requestWindow && /in use/.test(e.message))
  let shown = 0
  owner.acceptWindows(() => shown++)
  let request
  A.throws(() => new Store(home, home), e => {
    request = e.requestWindow
    return /in use/.test(e.message)
  })
  A.equal(request(), true)
  for (let i = 0; i < 40 && !shown; i++) await delay(50)
  A.equal(shown, 1)
  A.throws(() => new Store(home, home), /in use/)
  owner.close()
  A.equal(request(), false)
  new Store(home, home).close()
})

test('A terminated desktop leaves no permanent lock or pending reopen request', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-stale-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const file = new URL('../store.mjs', import.meta.url).href
  const result = spawnSync(process.execPath, ['--input-type=module', '-e',
    'import { Store } from ' + JSON.stringify(file) + '; const s = new Store(process.argv[1], process.argv[1]); s.acceptWindows(() => {}); process.exit(0)', home])
  A.equal(result.status, 0, result.stderr?.toString())
  const next = new Store(home, home)
  A.throws(() => new Store(home, home), e => !e.requestWindow && /in use/.test(e.message))
  next.close()
})

test('Opening from a second launcher reconnects to the running board after the window closes', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-reconnect-'))
  const repo = path.join(home, 'repo')
  fs.mkdirSync(repo)
  git(repo,'init','-q')
  git(repo,'-c','user.name=T','-c','user.email=t@e','commit','--allow-empty','-qm','initial')
  const windows = []
  const options = {
    home, initial: repo, openBrowser: true, onOpenWindow: url => windows.push(url),
    connected: () => true, probe: async () => null, claudeProbe: async () => ({}),
    harnessList: () => [], terminalList: () => [],
  }
  const first = buildDesktop(options)
  const next = buildDesktop(options)
  t.after(() => {
    next.shutdown()
    first.shutdown()
    fs.rmSync(home,{recursive:true,force:true})
  })
  const url = await first.listen()
  A.ok(first.team())
  first.team().board.running = true
  await next.listen()
  for (let i = 0; i < 50 && windows.length < 2; i++) await delay(50)
  A.equal(windows.length, 2)
  A.ok(windows.every(x => x === url))
  A.ok(first.team().board.running)
  A.ok(!next.team())
})

test('Last window disconnect pauses active work and releases the project for a new launcher', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-pause-'))
  const repo = path.join(home, 'repo')
  fs.mkdirSync(repo)
  git(repo,'init','-q')
  git(repo,'-c','user.name=T','-c','user.email=t@e','commit','--allow-empty','-qm','initial')
  const options = {
    home, initial: repo, openBrowser: true, onOpenWindow() {}, disconnectGrace: 120,
    connected: () => true, probe: async () => null, claudeProbe: async () => ({}),
    harnessList: () => [], terminalList: () => [],
  }
  const app = buildDesktop(options)
  const url = new URL(await app.listen())
  let next
  t.after(() => {
    app.shutdown()
    next?.shutdown()
    fs.rmSync(home,{recursive:true,force:true})
  })
  const connect = async () => {
    const res = await fetch(url.origin + '/events/' + url.hash.slice(1))
    A.equal(res.status,200)
    return res.body.getReader()
  }
  const team = app.team()
  const first = await connect()
  const second = await connect()
  const worker = team.agents[1]
  worker.kind = 'terminal'
  worker.auto = true
  worker.busy = true
  team.board.running = true
  team.board.tasks = [
    {id:'a',status:'done',needs:[],result:'saved'},
    {id:'b',status:'doing',needs:['a'],agent:worker.id,attempts:[worker.id]},
    {id:'c',status:'todo',needs:['b']},
  ]
  await first.cancel()
  await delay(200)
  A.ok(team.board.running)
  await second.cancel()
  const refresh = await connect()
  await delay(200)
  A.ok(team.board.running)
  await refresh.cancel()
  for (let i=0; i<60 && !team.closed; i++) await delay(50)
  A.ok(team.closed)
  next = buildDesktop(options)
  await next.listen()
  const restored = next.team()
  A.ok(restored.board.paused)
  A.equal(restored.board.running,false)
  A.deepEqual(restored.board.tasks.map(t=>t.status),['done','todo','todo'])
  A.equal(restored.board.tasks[0].result,'saved')
  A.equal(restored.board.tasks[1].agentPin,worker.id)
  A.equal(restored.agents.find(a=>a.id===worker.id).auto,false)
})
