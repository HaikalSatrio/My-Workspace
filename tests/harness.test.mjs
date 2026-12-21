import { test } from 'node:test'
import A from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { EventEmitter } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { buildDesktop } from '../desktop.mjs'
import { git } from '../workspace.mjs'

// Harness ACP tiruan (meniru OpenCode): menulis file sungguhan di cwd sesi.
class FakeAcp extends EventEmitter {
  constructor(id, o) {
    super()
    this.name = id
    this.o = o
    this.sessions = new Map()
    this.config = []
    this.info = { agentCapabilities: {} }
  }
  async start() {
    return this
  }
  close() {}
  notify(method, p) {
    if (method === 'session/cancel') this.cancelled = p.sessionId
  }
  async request(method, p) {
    if (method === 'session/new') {
      const id = 'ses' + (this.sessions.size + 1)
      this.sessions.set(id, p.cwd)
      return { sessionId: id, configOptions: [{ id: 'model' }, { id: 'effort' }, { id: 'mode' }] }
    }
    if (method === 'session/set_config_option') {
      this.config.push(p.configId + '=' + p.value)
      if (p.configId === 'mode') (this.plan ||= new Set()).add(p.sessionId)
      return {}
    }
    if (method !== 'session/prompt') throw Error('unknown ' + method)
    const cwd = this.sessions.get(p.sessionId)
    const text = p.prompt[0].text
    const up = (update) => this.emit('note', 'session/update', { sessionId: p.sessionId, update })
    this.lastPrompt = text
    if (/Reply ONLY with a single valid JSON object/.test(text)) {
      up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Rencana:\n{"summary":"satu tugas","tasks":[{"id":"t1","title":"Buat acp.txt","detail":"tulis","role":"Backend","needs":[]}]}' } })
      return { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 5 } }
    }
    if (this.plan?.has(p.sessionId)) {
      up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Laporan: acp.txt dibuat' } })
      return { stopReason: 'end_turn' }
    }
    const file = path.join(cwd, 'acp.txt')
    up({ sessionUpdate: 'tool_call', toolCallId: 'c1', kind: 'execute', title: 'ls', status: 'pending', rawInput: {} })
    up({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'completed', rawInput: { command: 'ls' }, content: [{ type: 'content', content: { type: 'text', text: 'README.md\n' } }], rawOutput: { metadata: { exit: 0 } } })
    fs.writeFileSync(file, 'halo\n')
    up({ sessionUpdate: 'tool_call', toolCallId: 'e1', kind: 'edit', title: 'write', status: 'completed', locations: [{ path: file }], content: [{ type: 'diff', path: file, oldText: null, newText: 'halo\n' }] })
    up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Selesai ' } })
    up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'acp.txt' } })
    return { stopReason: 'end_turn', usage: { inputTokens: 100, outputTokens: 20 } }
  }
}

// PTY tiruan: menggemakan input.
function fakePty(file, args, o) {
  const ee = new EventEmitter()
  const p = {
    spawned: { file, args, o },
    onData: (f) => ee.on('data', f),
    onExit: (f) => ee.on('exit', f),
    write: (s) => ee.emit('data', 'echo:' + s),
    resize: (c, r) => (p.size = [c, r]),
    kill: () => ee.emit('exit', { exitCode: 0 }),
  }
  fakePty.last = p
  setTimeout(() => ee.emit('data', 'PS> '), 5)
  return p
}

test('Harness ACP dan kartu terminal bekerja dalam tim', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-acp-'))
  const dir = path.join(tmp, 'repo')
  fs.mkdirSync(dir)
  git(dir, 'init', '-q')
  fs.writeFileSync(path.join(dir, 'README.md'), '# x\n')
  git(dir, 'add', '.')
  git(dir, '-c', 'user.name=T', '-c', 'user.email=t@e', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'init')
  let acp
  const app = buildDesktop({
    home: path.join(tmp, 'home'),
    initial: dir,
    connected: () => true,
    probe: async () => null,
    connect: () => {
      throw Error('Codex tidak dipakai di tes ini')
    },
    acpConnect: (id, o) => (acp = new FakeAcp(id, o)),
    spawnPty: fakePty,
    harnessList: () => [
      { id: 'codex', name: 'Codex', kind: 'codex', ok: true },
      { id: 'opencode', name: 'OpenCode', kind: 'acp', ok: true },
    ],
    terminalList: () => [{ id: 'powershell', name: 'PowerShell', cmd: process.execPath, args: [] }],
  })
  const url = await app.listen()
  try {
    const team = app.team()
    // Semua agen memakai OpenCode (ACP), termasuk koordinator.
    for (const a of team.agents) team.upsert({ id: a.id, harness: 'opencode', model: 'opencode/free-model' })
    await team.plan('Buat acp.txt')
    for (let i = 0; i < 100 && team.board.running; i++) await delay(30)
    A.equal(team.board.tasks.length, 1)
    A.equal(team.board.tasks[0].status, 'done', team.board.tasks[0].result)
    const worker = team.agents.find((a) => a.id === team.board.tasks[0].agent)
    A.ok(fs.existsSync(path.join(team.treeOf(worker), 'acp.txt')))
    A.ok(!fs.existsSync(path.join(dir, 'acp.txt')), 'proyek asli tidak berubah sebelum digabung')
    A.ok(acp.config.includes('model=opencode/free-model'))
    A.ok(acp.config.includes('mode=plan'), 'koordinator memakai mode plan (baca saja)')
    A.match(acp.lastPrompt, /workspace-context/)
    const kinds = worker.items.map((x) => x.kind)
    A.ok(kinds.includes('command') && kinds.includes('files') && kinds.includes('agent'), kinds.join(','))
    A.equal(worker.items.find((x) => x.kind === 'files').files[0].path, 'acp.txt')
    A.equal(worker.items.find((x) => x.kind === 'command').exit, 0)
    A.ok(worker.tokens.input >= 100)
    const coord = team.agents[0]
    await team.turn(coord, 'edit acp.txt')
    A.ok(fs.existsSync(path.join(team.treeOf(coord), 'acp.txt')))
    A.ok(!acp.o.allow(coord.sessionId).includes(dir))
    A.ok(!fs.existsSync(path.join(dir, 'acp.txt')))
    // Izin di luar worktree ditolak.
    const allowed = acp.o.allow(worker.sessionId)
    A.ok(allowed.includes(team.treeOf(worker)) && allowed.includes(team.memDir))
    A.deepEqual(team.merge(team.agents.map((a) => a.id)), [coord.name, worker.name])
    A.ok(fs.existsSync(path.join(dir, 'acp.txt')))

    // Kartu terminal: PTY di worktree sendiri, dengan shared memory di env.
    const origin = new URL(url).origin
    const token = new URL(url).hash.slice(1)
    const post = (body) =>
      fetch(origin + '/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Astra': token, Origin: origin },
        body: JSON.stringify({ repo: team.repo, ...body }),
      }).then((r) => r.json())
    A.deepEqual(await post({ op: 'agent', kind: 'terminal', name: 'Shell', harness: 'powershell' }), {})
    const term = team.agents.find((a) => a.kind === 'terminal')
    A.deepEqual(await post({ op: 'term', id: term.id, do: 'open', cols: 90, rows: 20 }), {})
    A.equal(fakePty.last.spawned.o.cwd, team.treeOf(term))
    A.equal(fakePty.last.spawned.o.env.WORKSPACE_MEMORY, team.memFile)
    await post({ op: 'chat', id: term.id, prompt: 'ls' })
    await delay(20)
    A.match(team.screen(term.id), /echo:ls\r/)
    const events = await fetch(origin + '/events/' + token, {signal: AbortSignal.timeout(8000)})
    const reader = events.body.pipeThrough(new TextDecoderStream()).getReader()
    const frames = []
    let buffer = ''
    async function nextTerminal() {
      while (!frames.length) {
        const {done, value} = await reader.read()
        A.equal(done, false)
        const parts = (buffer + value).split('\n\n')
        buffer = parts.pop()
        for (const part of parts) {
          if (part.startsWith('event: terminal\ndata: ')) frames.push(JSON.parse(part.split('data: ')[1]))
        }
      }
      return frames.shift()
    }
    const snapshot = await nextTerminal()
    A.equal(snapshot.id, term.id)
    A.ok(snapshot.reset && snapshot.data.includes('echo:ls'))
    await post({ op: 'term', id: term.id, do: 'input', data: 'stream-check' })
    const update = await nextTerminal()
    A.equal(update.id, term.id)
    A.equal(update.data, 'echo:stream-check')
    A.equal(update.reset, false)
    await reader.cancel()
    await post({ op: 'term', id: term.id, do: 'resize', cols: 120, rows: 30 })
    A.deepEqual(fakePty.last.size, [120, 30])
    A.ok(!team.board.tasks.some((t) => t.agent === term.id), 'terminal tidak diberi tugas papan')
    await post({ op: 'layout', layout: { order: [term.id, term.id], pos: { [term.id]: { x: 812, y: -5, w: 640.4, h: 300 }, ghost: { x: 1 } } } })
    A.deepEqual(app.state().team.layout, { order: [term.id], pos: { [term.id]: { x: 812, y: 0, w: 640, h: 300 } } })
    await post({ op: 'term', id: term.id, do: 'kill' })
    A.equal(app.state().team.agents.find((a) => a.id === term.id).live, false)
  } finally {
    app.shutdown()
  }
})

// CLI agen tiruan (meniru TUI Codex/Claude): saat menerima tugas papan, membuat file lalu menulis DONE ke shared memory.
function fakeCli(file, args, o) {
  const ee = new EventEmitter()
  let got = ''
  const p = {
    spawned: { file, args, o },
    onData: (f) => ee.on('data', f),
    onExit: (f) => ee.on('exit', f),
    write: (s) => {
      if (p.dialog) {
        // Dialog Trust: Enter dari pengguna menutupnya dan menggambar ulang layar.
        if (s === '\r') (p.dialog = false), ee.emit('data', '\x1b[2J\x1b[H> Ask Codex to do anything')
        else p.early = true
        return
      }
      got += s
      p.writes = (p.writes || '') + s
      const m = got.match(/Task (t\d+):/)
      if (m && s === '\r') {
        const key = got.match(/DONE (t\d+-[a-f0-9]+):/)[1]
        got = ''
        fs.writeFileSync(path.join(o.cwd, 'cli.txt'), 'dari cli\n')
        fs.appendFileSync(o.env.WORKSPACE_MEMORY, '\n- [OpenCode] DONE ' + key + ': cli.txt dibuat\n')
        ee.emit('data', 'done\r\n')
      }
    },
    resize: () => {},
    kill: () => ee.emit('exit', { exitCode: 0 }),
  }
  fakeCli.last = p
  p.dialog = true
  setTimeout(() => ee.emit('data', 'Do you trust the files in this folder?\r\n> 1. Yes, proceed\r\nEnter to confirm'), 5)
  return p
}

test('Kartu CLI asli menerima tugas papan dan melapor lewat shared memory', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-cli-'))
  const dir = path.join(tmp, 'repo')
  fs.mkdirSync(dir)
  git(dir, 'init', '-q')
  fs.writeFileSync(path.join(dir, 'README.md'), '# x\n')
  git(dir, 'add', '.')
  git(dir, '-c', 'user.name=T', '-c', 'user.email=t@e', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'init')
  const app = buildDesktop({
    home: path.join(tmp, 'home'),
    initial: dir,
    connected: () => true,
    probe: async () => null,
    acpConnect: (id, o) => new FakeAcp(id, o),
    spawnPty: fakeCli,
    ttyWait: () => [30, 30, 500],
    harnessList: () => [
      { id: 'codex', name: 'Codex', kind: 'codex', ok: true },
      { id: 'opencode', name: 'OpenCode', kind: 'acp', ok: true },
    ],
    terminalList: () => [
      { id: 'powershell', name: 'PowerShell', cmd: process.execPath, args: [], brand: 'shell' },
      { id: 'opencode', name: 'OpenCode', cmd: process.execPath, args: [], agent: true, brand: 'opencode' },
    ],
  })
  await app.listen()
  try {
    const team = app.team()
    const cards = team.agents.filter((a) => a.id !== 'coordinator')
    A.deepEqual(cards.map((a) => [a.kind, a.harness]), [['terminal', 'opencode']], 'kartu bawaan = CLI asli')
    team.upsert({ id: 'coordinator', harness: 'opencode' })
    await team.plan('Buat file')
    for (let i = 0; i < 100 && !fakeCli.last; i++) await delay(20)
    await delay(400)
    A.equal(team.board.tasks[0].status, 'doing', 'menunggu dialog dijawab')
    A.ok(team.activity.some((x) => /waiting for you to answer a prompt/.test(x.text)), 'pengguna diberi tahu')
    team.input(cards[0].id, '\r')
    for (let i = 0; i < 200 && team.board.running; i++) await delay(30)
    A.ok(!fakeCli.last.early, 'tugas tidak ditempel ke dialog')
    const t = team.board.tasks[0]
    A.equal(t.status, 'done', t.result)
    A.equal(t.agent, cards[0].id)
    A.match(t.result, /cli\.txt dibuat/)
    A.match(fakeCli.last.writes, /\x1b\[200~Task t1: /, 'tugas ditempel sebagai bracketed paste')
    A.equal(fakeCli.last.spawned.o.cwd, team.treeOf(cards[0]))
    A.deepEqual(team.merge([cards[0].id]), [cards[0].name])
    A.ok(fs.existsSync(path.join(dir, 'cli.txt')))
  } finally {
    app.shutdown()
  }
})

test('Akun Claude: tambah, login, rename, dan dipakai kartu Claude Code', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-claude-'))
  const dir = path.join(tmp, 'repo')
  fs.mkdirSync(dir)
  git(dir, 'init', '-q')
  fs.writeFileSync(path.join(dir, 'README.md'), '# x\n')
  git(dir, 'add', '.')
  git(dir, '-c', 'user.name=T', '-c', 'user.email=t@e', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'init')
  const signedIn = new Set()
  const app = buildDesktop({
    home: path.join(tmp, 'home'),
    initial: dir,
    connected: () => true,
    probe: async () => null,
    spawnPty: fakePty,
    claudeProbe: async (env) => ({ ok: signedIn.has(env.CLAUDE_CONFIG_DIR || 'default'), plan: 'max' }),
    claudeLogin: (env) => {
      const p = new EventEmitter()
      setTimeout(() => (signedIn.add(env.CLAUDE_CONFIG_DIR), p.emit('close', 0)), 20)
      return p
    },
    harnessList: () => [{ id: 'codex', name: 'Codex', kind: 'codex', ok: true }],
    terminalList: () => [{ id: 'claude', name: 'Claude Code', cmd: process.execPath, args: [], agent: true, brand: 'claude' }],
  })
  const url = await app.listen()
  try {
    const origin = new URL(url).origin
    const token = new URL(url).hash.slice(1)
    const post = (body) =>
      fetch(origin + '/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Astra': token, Origin: origin },
        body: JSON.stringify({ repo: app.team().repo, ...body }),
      }).then((r) => r.json())
    await post({ op: 'refresh' })
    for (let i = 0; i < 50 && !app.state().claude.default; i++) await delay(20)
    A.deepEqual(app.state().claude.default, { ok: false, plan: 'max' })
    A.deepEqual(await post({ op: 'login', name: 'claude:work' }), {})
    for (let i = 0; i < 100 && !app.state().claude.work?.ok; i++) await delay(20)
    A.equal(app.state().claude.work.ok, true)
    A.match(app.state().auth, /Signed in to Claude \(work\)/)
    A.deepEqual(await post({ op: 'rename', name: 'claude:work', label: 'Claude Kerja' }), {})
    A.equal(app.state().labels['claude:work'], 'Claude Kerja')
    A.match((await post({ op: 'login', name: 'claude:work' })).error, /already signed in/)
    const card = app.team().agents.find((a) => a.harness === 'claude')
    A.match((await post({ op: 'agent', id: card.id, harness: 'claude', profile: 'claude:nope', name: 'Claude' })).error, /not available/)
    A.deepEqual(await post({ op: 'agent', id: card.id, harness: 'claude', profile: 'claude:work', name: 'Claude', model: 'opus' }), {})
    A.equal(app.team().agents.find((a) => a.id === card.id).profile, 'claude:work')
    await post({ op: 'term', id: card.id, do: 'open', cols: 80, rows: 20 })
    A.equal(fakePty.last.spawned.o.env.CLAUDE_CONFIG_DIR, path.join(tmp, 'home', 'claude-profiles', 'work'))
    A.ok(fakePty.last.spawned.args.includes('opus'))
    await post({ op: 'term', id: card.id, do: 'kill' })
  } finally {
    app.shutdown()
  }
})
