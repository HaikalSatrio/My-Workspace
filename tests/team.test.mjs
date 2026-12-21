import { test } from 'node:test'
import A from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { EventEmitter } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { buildDesktop } from '../desktop.mjs'
import { git } from '../workspace.mjs'

// Codex app-server tiruan: menulis file sungguhan di cwd thread.
class FakeCodex extends EventEmitter {
  constructor(name, log) {
    super()
    this.name = name
    this.log = log
    this.threads = new Map()
    this.n = 0
  }
  async start() {
    return this
  }
  close() {
    this.closed = true
  }
  async request(method, p) {
    if (method === 'thread/start' || method === 'thread/resume') {
      const id = p.threadId || this.name + '-t' + ++this.n
      this.threads.set(id, p)
      return { thread: { id } }
    }
    if (method === 'turn/interrupt') return {}
    if (method !== 'turn/start') throw Error('unknown ' + method)
    const t = this.threads.get(p.threadId)
    const turn = { id: 'turn' + ++this.n }
    this.log.push({ account: this.name, cwd: t.cwd, schema: !!p.outputSchema, text: p.input[0].text })
    setTimeout(() => {
      const emit = (m, x) => this.emit('note', m, { threadId: p.threadId, turnId: turn.id, ...x })
      emit('turn/started', { turn })
      if (this.name === 'default') {
        emit('turn/completed', { turn: { ...turn, status: 'failed', error: { message: "You've hit your usage limit." } } })
        return
      }
      let final
      if (p.outputSchema)
        final = JSON.stringify({
          summary: 'dua tugas paralel',
          tasks: [
            { id: 't1', title: 'Buat a.txt', detail: 'tulis a', role: 'Frontend', needs: [] },
            { id: 't2', title: 'Buat b.txt', detail: 'tulis b', role: 'Backend', needs: [] },
            { id: 't3', title: 'Gabung', detail: 'tulis c', role: 'QA', needs: ['t1', 't2'] },
          ],
        })
      else {
        const m = p.input[0].text.match(/Task (t\d)/)
        const file = m ? m[1] + '.txt' : p.input[0].text.endsWith('ubah chat.txt') ? 'coord.txt' : 'chat.txt'
        if (t.sandbox === 'workspace-write' && p.sandboxPolicy.type === 'workspaceWrite') {
          fs.writeFileSync(path.join(t.cwd, file), 'isi ' + file)
          emit('item/completed', {
            item: { type: 'fileChange', id: 'f' + this.n, status: 'completed', changes: [{ path: file, kind: { type: 'add' }, diff: '+isi\n' }] },
          })
        }
        final = 'selesai ' + file
      }
      emit('item/started', { item: { type: 'agentMessage', id: 'm' + this.n, text: '' } })
      emit('item/agentMessage/delta', { itemId: 'm' + this.n, delta: final })
      emit('thread/tokenUsage/updated', { tokenUsage: { last: { inputTokens: 100, outputTokens: 5 } } })
      emit('item/completed', { item: { type: 'agentMessage', id: 'm' + this.n, text: final } })
      emit('turn/completed', { turn: { ...turn, status: 'completed' } })
    }, 30)
    return { turn }
  }
}

test('Tim paralel: koordinator, worktree, shared memory, pindah akun, gabung', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-team-'))
  const dir = path.join(tmp, 'repo'),
    home = path.join(tmp, 'home')
  fs.mkdirSync(dir)
  fs.mkdirSync(path.join(home, 'profiles', 'satu'), { recursive: true })
  git(dir, 'init', '-q')
  fs.writeFileSync(path.join(dir, 'README.md'), 'awal\n')
  git(dir, 'add', '.')
  git(dir, '-c', 'user.name=T', '-c', 'user.email=t@e', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'init')
  const log = []
  const app = buildDesktop({
    home,
    initial: dir,
    connected: () => true,
    probe: async () => null,
    connect: (name) => new FakeCodex(name, log),
    terminalList: () => [{ id: 'powershell', name: 'PowerShell', cmd: process.execPath, args: [], brand: 'shell' }],
  })
  const url = new URL(await app.listen())
  t.after(() => {
    app.shutdown()
    fs.rmSync(tmp, { recursive: true, force: true })
  })
  const post = async (op, data = {}) => {
    const r = await (
      await fetch(url.origin + '/action', {
        method: 'POST',
        headers: { Origin: url.origin, 'Content-Type': 'application/json', 'X-Astra': url.hash.slice(1) },
        body: JSON.stringify({ repo: app.state().repo, op, ...data }),
      })
    ).json()
    A.equal(r.error, undefined, r.error)
    return r
  }
  await post('refresh')
  const s = app.state()
  A.equal(s.team.agents[0].id, 'coordinator')
  A.equal(s.team.agents.length, 5)

  // Tugas tim: akun default kehabisan kuota -> pindah ke satu.
  await post('team', { prompt: 'buat tiga file' })
  for (let i = 0; i < 200 && (app.team().board.running || !app.team().board.tasks.length); i++) await delay(25)
  const b = app.team().board
  A.equal(b.error, undefined, b.error)
  A.deepEqual(b.tasks.map((x) => x.status), ['done', 'done', 'done'])
  A.ok(b.report)
  A.ok(log.some((x) => x.account === 'satu' && x.schema))
  // t1 dan t2 di worktree berbeda (paralel), t3 menerima keduanya.
  const team = app.team()
  const owner = (id) => team.agents.find((a) => a.id === b.tasks.find((x) => x.id === id).agent)
  A.notEqual(owner('t1').id, owner('t2').id)
  const t3 = team.treeOf(owner('t3'))
  A.ok(fs.existsSync(path.join(t3, 't1.txt')) && fs.existsSync(path.join(t3, 't2.txt')))
  // Proyek asli belum berubah sebelum digabung.
  A.equal(fs.existsSync(path.join(dir, 't1.txt')), false)
  // Shared memory dan konteks tim diberikan ke agen.
  A.match(fs.readFileSync(team.memFile, 'utf8'), /Team plan/)
  A.ok(log.filter((x) => !x.schema).every((x) => x.text.includes('<workspace-context>') && x.text.includes(team.memFile)))
  A.ok(app.state().usage.satu.today.input >= 100)

  // Chat langsung ke agen, lalu lihat diff dan gabungkan semua.
  const qa = team.agents.find((a) => a.role === 'QA')
  await post('chat', { id: qa.id, prompt: 'tambahkan chat' })
  for (let i = 0; i < 100 && team.agents.find((a) => a.id === qa.id).busy !== false; i++) await delay(20)
  await delay(80)
  A.match((await post('diff', { id: qa.id })).stat, /chat\.txt/)
  const { merged } = await post('merge')
  A.ok(merged.length >= 3)
  for (const f of ['t1.txt', 't2.txt', 't3.txt', 'chat.txt']) A.ok(fs.existsSync(path.join(dir, f)), f)

  const coord = team.agents[0]
  A.notEqual(team.treeOf(coord), dir)
  A.ok(!fs.existsSync(path.join(team.treeOf(coord), 'chat.txt')))
  fs.writeFileSync(path.join(dir, 'README.md'), 'local edit')
  await post('chat', { id: coord.id, prompt: 'ubah chat.txt' })
  for (let i = 0; i < 100 && coord.busy; i++) await delay(20)
  A.equal(fs.readFileSync(path.join(dir, 'README.md'), 'utf8'), 'local edit')
  A.equal(log.at(-1).cwd, team.treeOf(coord))
  A.match(log.at(-1).text, /branch workspace/)
  A.match((await post('diff', { id: coord.id })).stat, /coord.txt/)
  A.ok(!fs.existsSync(path.join(dir, 'coord.txt')))
  fs.writeFileSync(path.join(dir, 'README.md'), 'awal\n')
  A.equal((await post('merge', { id: coord.id })).merged.length, 1)
  A.ok(fs.existsSync(path.join(dir, 'coord.txt')))

  // Memori bisa dibaca dan ditulis dari antarmuka.
  await post('memory', { text: '# catatan\n- [Pengguna] pakai tab\n' })
  A.match((await post('memory')).text, /pakai tab/)
})
