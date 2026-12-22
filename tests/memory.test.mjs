import { test } from 'node:test'
import A from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { Hub } from '../memory.mjs'
import { connectMemory, memoryCall } from '../memory-bridge.mjs'
const dev = { id: 'dev', name: 'Dev', role: 'Backend' },
  qa = { id: 'qa', name: 'QA', role: 'QA' }
function setup(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-mem-'))
  const legacy = path.join(home, 'MEMORY.md')
  fs.writeFileSync(legacy, 'Historical checkout note')
  const store = new Hub(home, 'test', legacy)
  store.run = 'r1'
  const team = {
    hub: store,
    changed() {},
    agents: [dev, qa],
    board: { tasks: [{ id: 't1', title: 'Pay', agent: 'dev', status: 'doing' }] },
  }
  team.bridge = connectMemory(team)
  t.after(() => {
    team.bridge.close()
    team.hub.close()
    fs.rmSync(home, { recursive: true, force: true })
  })
  return { home, legacy, team, store }
}
test('Scoped FTS retrieval, history, version conflicts and project isolation', async (t) => {
  const { team, store, home, legacy } = setup(t)
  A.match(store.context(dev, 'checkout'), /Historical/)
  for (const kind of ['project', 'agent', 'division', 'contract', 'working', 'decision', 'knowledge'])
    await memoryCall(team, dev, 'remember', { kind, title: 'Payment', body: 'checkout ' + kind })
  A.equal(store.search({ q: 'checkout' }, dev).length, 8)
  A.equal(store.search({ q: 'checkout' }, qa).length, 6)
  A.doesNotMatch(store.context(qa, 'checkout'), /checkout agent|checkout division/)
  await A.rejects(memoryCall(team, qa, 'remember', { kind: 'global', title: 'private', body: 'blocked' }))
  store.put({ kind: 'global', title: 'Preference', body: 'always review' })
  const other = new Hub(home, 'second')
  try {
    A.deepEqual(
      other.search().map((x) => x.title),
      ['Preference'],
    )
  } finally {
    other.close()
  }
  A.throws(() => store.put({ kind: 'contract', title: 'payment', body: 'v2' }), /Conflict/)
  store.put({ kind: 'contract', title: 'Payment', body: 'v2', version: 1 })
  A.equal(store.view().history.filter((r) => r.kind === 'contract').length, 2)
  A.equal(store.search({ q: 'checkout', kind: 'contract' }).length, 0)
  fs.appendFileSync(legacy, '\nnew item')
  A.match(store.context(dev, 'item'), /new item/)
  store.run = 'r2'
  A.equal(store.search({ kind: 'working' }).length, 0)
  A.ok(store.search({ q: '"")/*+ OR !!' }).length >= 0)
})
test('Durable priority inbox, scoped acknowledgments, checkpoint recovery and file reservations', async (t) => {
  const { team, store, home, legacy } = setup(t)
  const send = (data) => memoryCall(team, dev, 'send', { to: 'qa', ...data })
  await send({ body: 'ordinary' })
  const high = await send({ body: 'important', priority: 'urgent' })
  A.equal(store.inbox('qa')[0].id, high.id)
  A.throws(() => store.ack(high.id, 'dev'))
  store.ack(high.id, 'qa')
  await memoryCall(team, dev, 'checkpoint', { body: 'validated input, tests pending' })
  await memoryCall(team, dev, 'reserve', { files: ['src/pay.js'] })
  A.throws(() => store.reserve({ id: 't2' }, qa, ['src/PAY.js']), /reserved/)
  A.throws(() => store.reserve({ id: 't2' }, qa, ['../outside']))
  store.release(dev.id)
  store.reserve({ id: 't2' }, qa, ['src/pay.js'])
  store.close()
  team.hub = new Hub(home, 'test', legacy)
  team.hub.run = 'r1'
  A.equal(team.hub.inbox('qa').length, 1)
  A.match(team.hub.progress({ id: 't1' }).body, /tests pending/)
})
test('MCP stdio processes deliver messages across agent sessions', async (t) => {
  const { team } = setup(t)
  function client(a) {
    const spec = team.bridge.spec(a)
    const p = spawn(spec.command, spec.args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    t.after(() => {
      p.stdin.end()
    })
    const lines = createInterface({ input: p.stdout })[Symbol.asyncIterator]()
    let id = 0
    return async (method, params = {}) => {
      p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n')
      const msg = JSON.parse((await lines.next()).value)
      A.equal(msg.id, id)
      A.ok(!msg.error && !msg.result.isError, JSON.stringify(msg))
      return msg.result
    }
  }
  const one = client(dev),
    two = client(qa)
  for (const c of [one, two]) {
    await c('initialize', { protocolVersion: '2025-06-18' })
    A.equal((await c('tools/list')).tools.length, 8)
  }
  await one('tools/call', { name: 'send', arguments: { to: 'qa', body: 'run test 729' } })
  const m = await two('tools/call', { name: 'inbox' })
  A.equal(JSON.parse(m.content[0].text)[0].body, 'run test 729')
})

import { Team } from '../team.mjs'
import { git } from '../workspace.mjs'
import { PLAN_SCHEMA } from '../orchestration.mjs'
import { setTimeout as wait } from 'node:timers/promises'
test('Overlapping paths run sequentially, handover restores the exact Git checkpoint', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-snapshot-'))
  const repo = path.join(tmp, 'repo')
  fs.mkdirSync(repo)
  git(repo, 'init', '-q')
  fs.writeFileSync(path.join(repo, 'note.txt'), 'original\n')
  git(repo, 'add', 'note.txt')
  git(repo, '-c', 'user.name=Test', '-c', 'user.email=t@e', 'commit', '-qm', 'init')
  const team = new Team({
    home: path.join(tmp, 'home'),
    repo,
    changed() {},
    clis: () => [],
    readiness: () => ({ ok: true }),
    superviseEvery: 0,
  })
  t.after(() => {
    team.close()
    fs.rmSync(tmp, { recursive: true, force: true })
  })
  const [coord, dev, backup] = team.agents
  team.agents = [coord, dev, backup]
  const seen = []
  team.turn = async (a, text, opts = {}) => {
    if (opts.schema === PLAN_SCHEMA)
      return {
        final: JSON.stringify({
          summary: 'test',
          tasks: [
            { id: 't1', title: 'edit file', role: dev.role, files: ['note.txt'], needs: [] },
            { id: 't2', title: 'test file', role: backup.role, files: ['NOTE.TXT'], needs: [] },
          ],
        }),
      }
    if (a === coord) return { final: 'ok' }
    const file = path.join(team.treeOf(a), 'note.txt')
    seen.push(a.name)
    if (a === dev) {
      fs.writeFileSync(file, 'partial\n')
      await memoryCall(team, a, 'checkpoint', { body: 'first step verified', snapshot: true })
      throw Object.assign(Error('quota'), { kind: 'quota' })
    }
    if (text.includes('Task t1')) {
      A.match(text, /first step verified/)
      A.equal(fs.readFileSync(file, 'utf8').trim(), 'partial')
      fs.writeFileSync(file, 'finished\n')
    } else A.equal(fs.readFileSync(file, 'utf8').trim(), 'finished')
    return { final: 'ok' }
  }
  await team.plan('test')
  for (let n = 0; n < 200 && team.board.running; n++) await wait(30)
  A.deepEqual(team.board.tasks[1].needs, ['t1'])
  A.deepEqual(
    team.board.tasks.map((x) => x.status),
    ['done', 'done'],
    JSON.stringify(team.board.tasks),
  )
  A.deepEqual(seen, [dev.name, backup.name, backup.name])
  A.ok(team.hub.view().checkpoints.some((c) => c.status === 'saved' && c.ref))
  A.deepEqual(team.hub.locks(), [])
  A.equal(fs.readFileSync(path.join(repo, 'note.txt'), 'utf8').trim(), 'original')
})
