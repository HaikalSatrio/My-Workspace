import { test } from 'node:test'
import A from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { Team } from '../team.mjs'
import { git } from '../workspace.mjs'
import {
  PLAN_SCHEMA,
  SUPERVISE_SCHEMA,
  progressOf,
  taskPrompt,
  superviseBriefing,
  parseSupervision,
} from '../orchestration.mjs'

test('Progress snapshot: done, active with last activity, blocked, pending', () => {
  const board = {
    running: true,
    tasks: [
      { id: 't1', title: 'a', status: 'done', agent: 'a1', result: 'ok', needs: [] },
      { id: 't2', title: 'b', status: 'doing', agent: 'a2', started: 1000, needs: [] },
      { id: 't3', title: 'c', status: 'todo', agent: '', needs: ['t2'] },
      { id: 't4', title: 'd', status: 'failed', agent: 'a2', result: 'boom', needs: [] },
    ],
  }
  const agents = [
    { id: 'a1', name: 'Frontend', harness: 'codex' },
    { id: 'a2', name: 'QA', harness: 'opencode', last: '$ npm test', queue: [] },
  ]
  const p = progressOf(board, agents, 61000)
  A.equal(p.total, 4)
  A.equal(p.done, 1)
  A.equal(p.doing, 1)
  A.equal(p.todo, 1)
  A.equal(p.failed, 1)
  A.equal(p.percent, 25)
  A.deepEqual(
    p.active.map((x) => [x.id, x.name, x.elapsed, x.last]),
    [['t2', 'QA', 60, '$ npm test']],
  )
  A.deepEqual(
    p.blocked.map((x) => [x.id, x.waitingFor]),
    [['t3', ['t2']]],
  )
  A.deepEqual(
    p.pending.map((x) => x.id),
    ['t2', 't3', 't4'],
  )
  const idle = progressOf({ running: false, tasks: [] }, [], 0)
  A.equal(idle.percent, 0)
  A.equal(idle.total, 0)
})

test('Task prompt carries goal, plan, coordinator prompt, results, handover and ASK protocol', () => {
  const text = taskPrompt(
    { id: 't2', title: 'Verify', detail: 'run tests', prompt: 'Custom prompt from coordinator', needs: ['t1'] },
    { name: 'QA', role: 'QA' },
    {
      goal: 'Ship feature',
      summary: 'two tasks',
      memory: 'C:/mem/MEMORY.md',
      results: ['t1 · built'],
      handover: 'No changes',
    },
  )
  A.match(text, /^Task t2: Verify/)
  A.match(text, /Custom prompt from coordinator/)
  A.match(text, /Team goal: Ship feature/)
  A.match(text, /Team plan: two tasks/)
  A.match(text, /t1 · built/)
  A.match(text, /Handover: No changes/)
  A.match(text, /ASK: /)
  A.ok(!text.includes('run tests'), 'coordinator prompt replaces the plain detail')
  const fallback = taskPrompt({ id: 't1', title: 'x', detail: 'plain detail', needs: [] }, null, {})
  A.match(fallback, /plain detail/)
})

test('Plan and supervision schemas satisfy strict structured output (every property required)', () => {
  const check = (s, at) => {
    if (Array.isArray(s)) {
      s.forEach((x, i) => check(x, at + '[' + i + ']'))
      return
    }
    if (!s || typeof s !== 'object') return
    if (s.properties) {
      A.equal(s.additionalProperties, false, at + ' must set additionalProperties: false')
      A.ok(Array.isArray(s.required), at + ' needs a required array')
      for (const k of Object.keys(s.properties)) A.ok(s.required.includes(k), at + ' is missing required key ' + k)
      for (const k of s.required) A.ok(k in s.properties, at + ' requires unknown key ' + k)
      for (const [k, v] of Object.entries(s.properties)) check(v, at + '.' + k)
    }
    if (s.items) check(s.items, at + '.items')
  }
  check(PLAN_SCHEMA, 'PLAN_SCHEMA')
  check(SUPERVISE_SCHEMA, 'SUPERVISE_SCHEMA')
})

test('Supervision parsing tolerates fences and ignores foreign JSON', () => {
  A.equal(
    parseSupervision('{"summary":"s","actions":[{"type":"message","agent":"a","text":"hi"}]}').actions.length,
    1,
  )
  A.equal(parseSupervision('```json\n{"summary":"x","actions":[]}\n```').summary, 'x')
  A.deepEqual(
    parseSupervision('{"summary":"plan","tasks":[{"id":"t1"}]}').actions,
    [],
    'a plan answer is not treated as supervision actions',
  )
  A.deepEqual(parseSupervision('not json').actions, [])
})

test('Supervision briefing reports progress, agent questions and allowed actions', () => {
  const tasks = [
    { id: 't1', title: 'A', status: 'doing', agent: 'a1', started: 0, needs: [], role: 'QA' },
    { id: 't2', title: 'B', status: 'todo', agent: '', needs: ['t1'], role: 'Backend' },
  ]
  const agents = [{ id: 'a1', name: 'QA', harness: 'codex', last: '$ test', role: 'QA' }]
  const b = superviseBriefing({
    goal: 'G',
    summary: 'S',
    progress: progressOf({ running: true, tasks }, agents, 5000),
    tasks,
    agents,
    inbox: [{ kind: 'ask', from: 'QA', task: 't1', text: 'ASK: which db?' }],
    log: [],
    activity: [],
    workers: [],
  })
  A.match(b, /Progress: 0\/2 done · 1 in progress · 1 queued · 0 failed · running/)
  A.match(b, /ASK: which db\?/)
  A.match(b, /last: \$ test/)
  A.match(b, /- message:/)
  A.match(b, /- assign:/)
  A.match(b, /- add:/)
})

test('Active coordinator: commissioned prompts, agent questions, instructions, new tasks and inbox delivery', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-sup-'))
  const repo = path.join(tmp, 'repo')
  fs.mkdirSync(repo)
  git(repo, 'init', '-q')
  git(repo, '-c', 'user.name=T', '-c', 'user.email=t@e', 'commit', '--allow-empty', '-qm', 'init')
  const team = new Team({
    repo,
    home: path.join(tmp, 'home'),
    changed() {},
    clis: () => [],
    readiness: () => ({ ok: true, reason: 'Ready' }),
    superviseEvery: 0,
  })
  t.after(() => {
    team.close()
    fs.rmSync(tmp, { recursive: true, force: true })
  })
  const [coord, first, second] = team.agents
  team.agents = [coord, first, second]
  let release
  const gate = new Promise((r) => (release = r))
  const workerTurns = []
  const supervisorPrompts = []
  team.turn = async (a, text, opts = {}) => {
    if (opts.schema === PLAN_SCHEMA)
      return {
        final: JSON.stringify({
          summary: 'plan summary',
          tasks: [
            {
              id: 't1',
              title: 'Build feature',
              detail: 'short detail',
              prompt: 'Crafted prompt one: edit file.js and run tests.',
              role: first.role,
              needs: [],
            },
          ],
        }),
      }
    if (opts.schema === SUPERVISE_SCHEMA) {
      supervisorPrompts.push(text)
      return {
        final: JSON.stringify({
          summary: 'answered and extended',
          actions: [
            { type: 'answer', agent: first.name, text: 'Use option B, then rerun tests.' },
            { type: 'add', id: 't2', title: 'Follow up', detail: 'verify option B', role: second.role, needs: ['t1'] },
            { type: 'assign', task: 't2', agent: first.id },
          ],
        }),
      }
    }
    if (a.id === 'coordinator') return { final: 'final report from coordinator' }
    // Meniru turn() sungguhan: pesan inbox agen ikut di giliran berikutnya.
    const pending = team.takeInbox(a)
    workerTurns.push({ agent: a.id, text, extra: [pending, opts.extra].filter(Boolean).join('\n\n') })
    if (text.startsWith('Task t1')) {
      a.busy = true
      await gate
      a.busy = false
      return { final: 'one done\nASK: Should I use option A or B?' }
    }
    return { final: 'follow-up done' }
  }

  await team.plan('Ship the feature')
  for (let i = 0; i < 50 && team.board.tasks[0].status !== 'doing'; i++) await delay(10)
  A.equal(team.board.tasks[0].status, 'doing')
  A.equal(team.board.tasks[0].agent, first.id)
  A.equal(team.board.tasks[0].prompt, 'Crafted prompt one: edit file.js and run tests.')
  A.match(workerTurns[0].text, /Crafted prompt one: edit file\.js and run tests\./)
  A.match(workerTurns[0].text, /Team goal: Ship the feature/)
  A.equal(team.progress().active.length, 1)

  // Pengguna mengarahkan koordinator saat tim berjalan.
  await team.supervise('user')
  const prompt = supervisorPrompts.at(-1)
  A.match(prompt, /Progress: 0\/1 done · 1 in progress · 0 queued · 0 failed · running/)
  A.match(prompt, /SHORT detail|short detail/)

  // Pesan koordinator ke agen yang sibuk masuk inbox dan dipakai di giliran berikutnya.
  A.equal(first.inbox.length, 1)
  A.match(first.inbox[0].text, /Use option B/)
  A.ok(team.board.log.some((x) => /Message → /.test(x.text)))
  A.ok(team.board.log.some((x) => /New task t2/.test(x.text)))
  A.ok(team.board.log.some((x) => /Assign t2/.test(x.text)))
  const t2 = team.board.tasks.find((x) => x.id === 't2')
  A.equal(t2.status, 'todo')
  A.deepEqual(t2.needs, ['t1'])
  A.equal(t2.agentPin, first.id)

  // Selesaikan t1: pertanyaan ASK masuk ke inbox koordinator, t2 berjalan di agen yang dipatok.
  release()
  for (let i = 0; i < 200 && (team.board.running || !team.board.finished); i++) await delay(15)
  A.equal(team.board.running, false)
  A.equal(team.board.tasks.find((x) => x.id === 't1').status, 'done')
  A.equal(team.board.report, 'final report from coordinator')
  const ask = team.board.inbox.find((x) => x.kind === 'ask')
  A.ok(ask, 'ASK line from the agent reaches the coordinator inbox')
  A.equal(ask.task, 't1')
  A.match(ask.text, /option A or B/)
  A.equal(team.board.tasks.find((x) => x.id === 't2').status, 'done')
  const followUp = workerTurns.find((x) => x.text.startsWith('Task t2'))
  A.ok(followUp, 'follow-up task was dispatched')
  A.equal(followUp.agent, first.id)
  A.match(followUp.extra, /Use option B, then rerun tests\./)
  A.match(followUp.text, /t1 · one done/)
  A.match(followUp.text, /Follow up/)
})

test('Stalled board asks the coordinator once and can be resumed by a new task', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-stall-'))
  const repo = path.join(tmp, 'repo')
  fs.mkdirSync(repo)
  git(repo, 'init', '-q')
  git(repo, '-c', 'user.name=T', '-c', 'user.email=t@e', 'commit', '--allow-empty', '-qm', 'init')
  const team = new Team({
    repo,
    home: path.join(tmp, 'home'),
    changed() {},
    clis: () => [],
    readiness: () => ({ ok: true, reason: 'Ready' }),
    superviseEvery: 0,
  })
  t.after(() => {
    team.close()
    fs.rmSync(tmp, { recursive: true, force: true })
  })
  const [coord, first] = team.agents
  team.agents = [coord, first]
  let supervisorCalls = 0
  team.turn = async (a, text, opts = {}) => {
    if (opts.schema === SUPERVISE_SCHEMA) {
      supervisorCalls++
      return {
        final: JSON.stringify({
          summary: 'added missing task',
          actions: [{ type: 'add', id: 't2', title: 'Fix blocker', detail: 'unblock', role: first.role }],
        }),
      }
    }
    if (a.id === 'coordinator') return { final: 'report' }
    return { final: 'task finished' }
  }
  team.board = {
    goal: 'g',
    summary: 's',
    running: true,
    tasks: [{ id: 't1', title: 'Stuck', detail: 'x', prompt: '', role: first.role, needs: ['missing'], status: 'todo', agent: '', result: '', attempts: [] }],
    log: [],
    inbox: [],
    rounds: 0,
    notice: '',
  }
  team.schedule()
  A.equal(team.board.running, false)
  A.match(team.board.error, /Paused/)
  for (let i = 0; i < 100 && team.board.tasks.find((x) => x.id === 't2')?.status !== 'done'; i++) await delay(15)
  A.equal(supervisorCalls, 1, 'stalled supervision ran once')
  A.ok(team.board.log.some((x) => /New task t2/.test(x.text)))
  A.equal(team.board.tasks.find((x) => x.id === 't2').status, 'done')
  await delay(50)
  A.equal(supervisorCalls, 1, 'a second stall does not loop the coordinator')
  A.equal(team.board.running, false)
  A.match(team.board.error, /Paused/)
})

test('Board recruits, repairs failed checks and publishes completed snapshots once', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'board-'))
  const repo = path.join(tmp, 'repo')
  fs.mkdirSync(repo)
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, '-c', 'user.name=T', '-c', 'user.email=t@e', 'commit', '--allow-empty', '-qm', 'init')
  const remote = path.join(tmp, 'remote')
  git(repo, 'init', '--bare', remote)
  git(repo, 'remote', 'add', 'origin', remote)
  const team = new Team({repo, home:path.join(tmp,'home'), changed(){}, clis:()=>[], readiness:()=>({ok:true}), superviseEvery:0})
  t.after(()=>{ team.close(); fs.rmSync(tmp,{recursive:true,force:true}) })
  team.agents.length = 2
  let failed = false
  team.turn = async (a,text,o={}) => {
    if (o.schema === PLAN_SCHEMA) return {final: JSON.stringify({summary:'plan',tasks:['one','two'].map(id=>({id,title:id,detail:id,role:'Developer',files:[id],needs:[]}))})}
    if (a.id === 'coordinator') return {final:'report'}
    if (!failed) { failed=true; return {final:'FAILED: npm test'} }
    const file = text.includes('Task one') ? 'one' : 'two'
    fs.writeFileSync(path.join(team.treeOf(a),file),'ok')
    return {final:'passed'}
  }
  await team.plan('two changes',false)
  for(let i=0;i<200 && team.board.running;i++) await delay(20)
  const b=team.board
  A.equal(b.recruited,1)
  A.equal(b.tasks[0].repairs,1)
  A.ok(b.finished,JSON.stringify(b))
  A.throws(()=>team.publish(b.run,'other'))
  team.publish(b.run,'main')
  const head=git(repo,'rev-parse','HEAD')
  A.equal(git(remote,'rev-parse','refs/heads/main'),head)
  A.equal(git(remote,'ls-tree','--name-only',head),'one\ntwo')
  team.publish(b.run,'main')
  A.equal(git(repo,'rev-parse','HEAD'),head)
})
