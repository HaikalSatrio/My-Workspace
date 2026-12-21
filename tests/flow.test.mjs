import test from 'node:test'
import A from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  git,
  Writer,
  hash,
  read,
  verify,
  changed,
  safe,
} from '../workspace.mjs'
import { start, Factory, plan, escalate } from '../engine.mjs'
import { candidate, publish } from '../release.mjs'
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'astra-qa-'))
const signal = new AbortController().signal
function fixture() {
  const repo = fs.mkdtempSync(path.join(root, 'repo-'))
  const g = (...a) => git(repo, ...a)
  const write = (f, s) => fs.writeFileSync(path.join(repo, f), s)
  g('init', '-q', '-b', 'main')
  g('config', 'user.name', 'Test Maintainer')
  g('config', 'user.email', 'test@example.org')
  g('config', 'commit.gpgsign', 'false')
  g('config', 'core.autocrlf', 'false')
  write('first.txt', 'zero')
  write('personal', 'initial')
  write(
    'test.mjs',
    "import {readFileSync as read} from 'node:fs';if(read('first.txt','utf8')!=='one'||read('second.txt','utf8')!=='two'||read('personal','utf8')!=='initial')process.exit(1)",
  )
  g('add', '.')
  g('commit', '-qm', 'Initial project')
  write('personal', 'staged')
  g('add', 'personal')
  write('personal', 'private')
  write('local.txt', 'untracked')
  const r = start(
    repo,
    root,
    { team: ['default', 'studio'], checks: [['node', 'test.mjs']] },
    'Change two files',
  )
  return { r, g, repo, write }
}
const tasks = ['first', 'second'].map((id) => ({
  id,
  role: 'Engineering',
  goal: id,
  files: [id + '.txt'],
  needs: [],
}))
export function fake({ role, prompt }) {
  if (role === 'Manajer') return { tasks, contract: 'one and two' }
  if (role === 'Reviewer independen') return { ok: true, reason: 'verified' }
  const { goal, files } = JSON.parse(prompt.split('\n').at(-1))
  const f = goal + '.txt'
  return {
    changes: [
      { path: f, content: goal === 'first' ? 'one' : 'two', version: files[f] },
    ],
    summary: goal,
  }
}
test('Workspace, freeze, stale writer, staging and user protection', () => {
  const { r, write } = fixture()
  const w = new Writer(r, () => {})
  const t = { files: ['first.txt', 'personal'], epoch: 1, state: 'running' }
  const update = [
    { path: 'first.txt', content: 'one', version: r.expected['first.txt'] },
  ]
  A.throws(() => w.apply(t, 0, update), /kedaluwarsa/)
  A.throws(() => w.apply(t, 1, [{ path: 'personal' }]), /dilindungi/)
  r.frozen = true
  A.throws(() => w.apply(t, 1, update), /dibekukan/)
  r.frozen = false
  w.apply(t, 1, update)
  A.throws(() => w.apply(t, 1, update), /kedaluwarsa/)
  write('first.txt', 'external')
  A.throws(() => candidate(r), /pengguna/)
  for (const p of [
    '../file',
    'C:escape',
    'a\\.git',
    'NUL',
    'a/.git/config',
    'file.',
  ])
    A.throws(() => safe(p))
})
test('Dependencies, duplicate owners and escalation', () => {
  const r = { team: ['default'], protected: [] }
  const p = plan(r, {
    tasks: [tasks[0], { ...tasks[1], files: ['first.txt'] }],
  })
  A.deepEqual(p[1].needs, ['first'])
  A.throws(() => plan(r, { tasks: [{ ...tasks[0], needs: ['second'] }] }))
  const t = { files: [], round: 0 }
  for (let i = 0; i < 5; i++) escalate(r, t, 'issue ' + i)
  A.throws(() => escalate(r, t, 'x'), /keputusan/)
  const u = { files: [], round: 0 }
  escalate(r, u, 'same')
  escalate(r, u, 'same')
  A.equal(u.round, 3)
})
test('Parallel work, handover, clean tests and recovery after push and PR', async () => {
  const { r, g, repo, write } = fixture()
  let active = 0,
    peak = 0,
    fail = true,
    pr = null
  const invoke = async (a) => {
    if (a.role.startsWith('Engineer')) {
      active++
      peak = Math.max(active, peak)
      await new Promise((ok) => setTimeout(ok, 90))
      active--
      if (a.name === 'default' && fail) {
        fail = false
        throw Error('429')
      }
    }
    return fake(a)
  }
  const remote = path.join(root, 'remote.git')
  g('init', '--bare', '-q', remote)
  g('remote', 'add', 'origin', remote)
  const engine = new Factory(r, () => {}, { invoke, output: () => {} })
  await engine.execute(signal)
  A.equal(peak, 2)
  A.equal(r.tasks[0].profile, 'studio')
  A.equal(r.state, 'ready')
  A.deepEqual(changed(r).sort(), ['first.txt', 'second.txt'])
  A.equal(read(r.qa, 'local.txt'), null)
  A.equal(g('show', ':personal'), 'staged')
  A.equal(read(repo, 'personal').toString(), 'private')
  A.equal(r.results[0].ok, true)
  write('more.txt', 'user')
  g('add', 'more.txt')
  r.remote = 'demo'
  r.target = 'main'
  let lost = true,
    count = 0
  const adapter = {
    slug: 'demo',
    target: 'main',
    verifyBase() {},
    find() {
      if (lost) {
        lost = false
        throw Error('lost after push')
      }
      return pr
    },
    create() {
      count++
      pr = { headRefOid: r.commit, url: 'mock' }
      throw Error('lost after PR')
    },
  }
  A.throws(() => publish(r, adapter, () => {}), /lost after push/)
  A.throws(() => publish(r, adapter, () => {}), /lost after PR/)
  publish(r, adapter, () => {})
  A.equal(r.state, 'done')
  A.equal(count, 1)
  A.equal(g('show', r.commit + ':personal'), 'initial')
  A.equal(g('show', ':more.txt'), 'user')
  A.equal(g('show', ':personal'), 'staged')
  A.equal(g('rev-parse', 'HEAD'), r.base)
  A.equal(g('ls-remote', '--heads', 'origin').split('\n').length, 1)
  fs.writeFileSync(path.join(r.qa, 'first.txt'), 'tamper')
  A.throws(() => verify(r.qa, r.expected), /berubah/)
})
test('Review requires independent pass and retries only failed owner', async () => {
  const { r } = fixture()
  let review = 0
  await new Factory(r, () => {}, {
    invoke: async (a) =>
      a.role === 'Reviewer independen' && !review++
        ? { ok: false, owner: 'first', reason: 'recheck' }
        : fake(a),
    output: () => {},
  }).execute(signal)
  A.equal(r.tasks[0].round, 1)
  A.equal(r.tasks[1].round, 0)
  A.equal(review, 2)
})
import { Store } from '../store.mjs'
import { Pool } from '../runtime.mjs'
test('Exclusive project store, reopen, no persisted API consent', () => {
  const s = new Store(root, root)
  A.throws(() => new Store(root, root), /in use/)
  s.save({
    id: 'a',
    state: 'work',
    task: 'one',
    apiFor: 't1',
    tasks: [{ id: 't1', state: 'done' }],
  })
  s.close()
  const next = new Store(root, root)
  A.equal(next.open('a').apiFor, undefined)
  A.equal(next.open('a').tasks[0].state, 'done')
  next.close()
})
test('Paid fallback requires single-use approval', async () => {
  const r = { team: ['default'] },
    job = { slot: 0, id: 'a', epoch: 0 }
  let paid = 0
  const pool = new Pool(
    r,
    () => {},
    () => {},
    async ({ name }) => {
      if (name !== '@api') throw Error('quota')
      paid++
      return { ok: true }
    },
  )
  const call = () => pool.ask(job, 'QA', 'review', signal)
  await A.rejects(call(), /akun yang bisa dipakai/)
  A.equal(paid, 0)
  r.apiFor = 'a'
  await call()
  await A.rejects(call(), /akun yang bisa dipakai/)
  A.equal(paid, 1)
})
test('Crash while saving a write, reconcile once', () => {
  const { r } = fixture()
  const w = new Writer(r, () => {})
  const f = 'first.txt'
  r.pending = { path: f, before: r.expected[f], after: hash('written') }
  fs.writeFileSync(path.join(r.dir, f), 'written')
  w.recover()
  w.recover()
  A.equal(r.expected[f], hash('written'))
  A.equal(r.pending, null)
})
test('Stale version, failed final test, no release and no false approval', async () => {
  const { r } = fixture()
  let count = 0
  const runCheck = async () => ({
    name: 'test',
    ok: ++count === 1,
    log: 'same failure',
  })
  await A.rejects(
    new Factory(r, () => {}, {
      invoke: fake,
      runCheck,
      output: () => {},
    }).execute(signal),
    /keputusan/,
  )
  A.equal(r.tasks[0].state, 'blocked')
  A.equal(r.review.ok, false)
  A.equal(r.commit, undefined)
})
test('CLI adapter reads GitHub origin without publishing', () => {
  const { g, repo } = fixture()
  g('remote', 'add', 'origin', 'https://github.com/example/fixture.git')
  A.equal(
    g('remote', 'get-url', '--push', '--all', 'origin'),
    'https://github.com/example/fixture.git',
  )
})
test('Identical error cannot loop at division lead', () => {
  const task = { files: [], round: 0, id: 'example' }
  for (const stage of [1, 3, 5]) {
    escalate({}, task, 'same failure')
    A.equal(task.round, stage)
  }
  A.throws(() => escalate({}, task, 'same failure'), /keputusan/)
  A.equal(task.state, 'blocked')
})
