import { Team } from '../team.mjs'
import { recordUsage, restoreUsage, settings, quickWorker } from '../economy.mjs'
import test from 'node:test'
import A from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

function setup(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-token-'))
  const team = new Team({
    home,
    repo: home,
    changed() {},
    readiness: () => ({ ok: true }),
    clis: () => [],
    superviseEvery: 0,
  })
  t.after(() => {
    team.close()
    fs.rmSync(home, { recursive: true, force: true })
  })
  return team
}
test('Memory delta after success only, with urgent inbox and checkpoint preserved', (t) => {
  const team = setup(t),
    a = team.agents[1]
  team.hub.put({ title: 'checkout', body: 'unique-rule' })
  team.hub.send('QA', { to: a.id, body: 'urgent-update', priority: 'urgent' })
  const send = () => team.context(a, 'checkpoint-1', 'checkout', 'thread')
  A.match(send(), /unique-rule/)
  A.match(send(), /unique-rule/)
  team.confirmFrame(a)
  const delta = send()
  A.doesNotMatch(delta, /unique-rule/)
  A.match(delta, /urgent-update/)
  A.match(delta, /checkpoint-1/)
  a.threadProfile = 'second'
  A.match(send(), /unique-rule/)
  team.hub.put({ title: 'checkout', body: 'new-rule', version: 1 })
  A.match(send(), /new-rule/)
})
test('Usage spans accounts and enforces project, agent and run thresholds', (t) => {
  const team = setup(t),
    a = team.agents[1]
  team.board.running = true
  recordUsage(team, a, 'A', 5, 5, 3)
  recordUsage(team, a, 'B', 10, 0)
  for (const k of ['goal', 'agent', 'project']) {
    team.configureEconomy({ [k]: 20 })
    A.throws(() => team.checkBudget(a), /limit/)
    if (k === 'agent') team.checkBudget(team.agents[0])
  }
  A.equal(team.board.spent, 20)
  A.equal(team.dayUsage.rows.length, 2)
  A.throws(() => settings({ goal: -1 }))
  A.throws(() => settings({ mode: 'bad' }))
})
test('Simple color change skips planning and report calls only for one matching worker', async (t) => {
  const team = setup(t),
    goal = 'Ubah warna tombol login menjadi biru.'
  team.schedule = () => {}
  team.turn = () => A.fail('unexpected provider request')
  await team.plan(goal)
  const task = team.board.tasks[0]
  A.equal(task.agentPin, team.agents.find((a) => a.role === 'Frontend').id)
  task.result = 'verified'
  task.status = 'done'
  await team.finish()
  A.equal(team.board.report, 'verified')
  A.equal(quickWorker(goal, team.agents, 'Maximum'), undefined)
  A.equal(quickWorker(goal + ' Tambah API', team.agents, 'Eco'), undefined)
})

test('Token history keeps prior usage without counting daily rows twice', t => {
  const team = setup(t)
  const agent = team.agents[1]
  agent.tokens = { input: 500, output: 70 }
  const daily = { rows: [{ id: agent.id, name: agent.name, account: 'A', input: 100, output: 20, cached: 40 }] }
  team.tokenHistory = restoreUsage(team.agents, daily)
  recordUsage(team, agent, 'A', 25, 4, 5, 'model-one')
  recordUsage(team, agent, 'A', 10, 2, 0, 'model-two')
  recordUsage(team, team.agents[2], 'B', 50, 8, 15, 'model-one')
  const total = rows => rows.reduce((sum, row) => sum + row.input + row.output, 0)
  A.equal(total(team.view().tokenHistory), 669)
  A.equal(total(team.view().economy.rows), 99)
  A.equal(team.tokenHistory.filter(row => row.model === 'model-one').length, 2)
  team.flush()
  const saved = JSON.parse(fs.readFileSync(team.file, 'utf8'))
  A.deepEqual(saved.tokenHistory, team.tokenHistory)
})

test('Authorization is saved per project and can be revoked', t => {
  const team = setup(t)
  A.equal(team.view().autoAuthorize,false)
  A.throws(()=>team.setAuthorization('true'))
  for (const enabled of [true,false]) {
    team.setAuthorization(enabled)
    A.equal(team.view().autoAuthorize,enabled)
    A.equal(JSON.parse(fs.readFileSync(team.file,'utf8')).autoAuthorize,enabled)
  }
})

test('QA stays off until a verification task or direct assignment', t => {
  const team = setup(t)
  const qa = team.agents.find(a => a.role === 'QA')
  Object.assign(qa, {kind:'terminal', auto:true})
  A.equal(team.view().agents.find(a => a.id === qa.id).auto, false)
  const busy = new Set(team.agents.filter(a => a !== qa).map(a => a.id))
  A.equal(team.pick({role:'Engineering'}, busy), undefined)
  A.equal(team.pick({role:'QA'}, busy), qa)
  A.equal(team.pick({role:'Engineering',agentPin:qa.id}, busy), qa)
})

for (const mode of ['automatic', 'manual', 'timeout']) {
  test('QA terminal lifecycle: ' + mode, async t => {
    const team = setup(t)
    const qa = team.agents.find(a => a.role === 'QA')
    qa.kind = 'terminal'
    const task = {id:'qa1',role:'QA',title:'Check',needs:[],attempts:[qa.id]}
    team.board.tasks = [task]
    team.board.running = true
    team.qaTimeoutMs = 25
    team.openTerm = id => team.ptys.set(id,{buf:'',proc:{kill(){}}})
    if (mode === 'manual') team.openTerm(qa.id)
    for (const name of ['schedule','prepare','settle','watch','verifyFiles','recordResult','commit']) team[name] = () => {}
    team.promptFor = team.context = () => ''
    team.paste = () => {
      if (mode !== 'timeout') team.waits.get(task.id).resolve('Checks passed')
    }
    await team.workCli(task,qa)
    A.equal(team.ptys.has(qa.id), mode === 'manual')
    A.equal(task.status, mode === 'timeout' ? 'failed' : 'done')
    if (mode === 'timeout') A.match(task.result,/timed out/)
    A.equal(team.waits.size,0)
  })
}
