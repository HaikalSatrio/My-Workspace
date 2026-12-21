import { test } from 'node:test'
import A from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { Team } from '../team.mjs'
import { git } from '../workspace.mjs'
import { route, receipt, modelList } from '../orchestration.mjs'

const ctx = {
  terminals: [
    { id: 'claude', agent: true },
    { id: 'cmd', agent: false },
    { id: 'codex', agent: true },
  ],
  pty: true,
  claude: { default: { ok: false } },
  harnesses: [{ id: 'codex' }, { id: 'opencode' }],
  accounts: () => ({ order: ['default', 'second'], tired: [] }),
  byProfile: { default: [{ id: 'A', efforts: ['low'] }], second: [{ id: 'B', efforts: ['high'] }] },
}
test('Account-specific models, capabilities and CLI readiness', async () => {
  const a = { harness: 'codex', model: 'B', effort: 'high' }
  A.equal(route(a, ctx).profile, 'second')
  const exhausted = { ...ctx, accounts: () => ({ order: ['second', 'default'], tired: ['default'] }) }
  A.equal(route({ harness: 'codex', profile: 'default' }, exhausted).profile, 'second')
  A.equal(route({ harness: 'codex', profile: 'default', model: 'A' }, exhausted).ok, false)
  A.equal(route({ ...a, profile: 'default' }, ctx).ok, false)
  A.equal(route({ ...a, effort: 'low' }, ctx).ok, false)
  A.equal(route({ ...a, kind: 'terminal' }, ctx).ok, false)
  A.equal(route({ kind: 'terminal', harness: 'cmd' }, ctx).ok, false)
  A.equal(route({ kind: 'terminal', harness: 'claude' }, ctx).ok, false)
  A.equal(
    route({ kind: 'terminal', harness: 'claude' }, { ...ctx, claude: { default: { ok: true } } }).ok,
    true,
  )
  A.equal(
    route({ harness: 'opencode' }, { ...ctx, accounts: () => ({ order: [], tired: [] }) }).ok,
    true,
  )
  const list = await modelList({
    request: async (_, p) =>
      p.cursor
        ? { data: [{ model: 'y' }] }
        : {
            data: [{ model: 'x', supportedReasoningEfforts: [{ reasoningEffort: 'high' }] }],
            nextCursor: 'p2',
          },
  })
  A.deepEqual(
    list.map((m) => m.id),
    ['x', 'y'],
  )
  A.deepEqual(list[0].efforts, ['high'])
})
test('CLI completion is scoped to owner and attempt', () => {
  const notes = '- [Other] DONE t1-new: wrong\n- [QA] DONE t1-old: stale\n- [QA] DONE t1-new: correct\n'
  A.equal(receipt(notes, 'QA', 't1-new'), 'correct')
  A.equal(receipt(notes, 'QA', 't1'), undefined)
})
for (const dirty of [true, false])
  test('Provider handover with ' + (dirty ? 'partial changes' : 'clean branch'), async (t) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-route-'))
    const repo = path.join(tmp, 'repo')
    fs.mkdirSync(repo)
    git(repo, 'init', '-q')
    git(repo, '-c', 'user.name=Test', '-c', 'user.email=t@e', 'commit', '--allow-empty', '-qm', 'init')
    const team = new Team({
      repo,
      home: path.join(tmp, 'home'),
      changed() {},
      clis: () => [],
      readiness: (a) => route(a, ctx),
    })
    t.after(() => {
      team.close()
      fs.rmSync(tmp, { recursive: true, force: true })
    })
    const [coord, first, second] = team.agents
    team.agents = [coord, first, second]
    first.harness = 'opencode'
    const seen = []
    team.turn = async (a, text, { schema } = {}) => {
      if (schema)
        return {
          final: JSON.stringify({
            summary: 'test',
            tasks: [
              { id: 't1', role: first.role, title: 'write', detail: 'write test', needs: [] },
              { id: 't2', role: second.role, title: 'verify', detail: 'test result', needs: ['t1'] },
            ],
          }),
        }
      if (a === coord) return { final: 'complete' }
      seen.push(a.harness)
      if (a === first) {
        if (dirty) fs.writeFileSync(path.join(team.treeOf(a), 'partial'), 'unfinished')
        throw Object.assign(Error('provider not available'), { kind: 'unavailable' })
      }
      if (text.includes('Task t1')) {
        A.match(text, /Handover/)
        return { final: 'test-result-482' }
      }
      A.match(text, /test-result-482/)
      return { final: 'ok' }
    }
    await team.plan('test')
    for (let i = 0; i < 200 && team.board.running; i++) await delay(15)
    A.equal(team.board.running, false)
    A.deepEqual(seen, dirty ? ['opencode'] : ['opencode', 'codex', 'codex'])
    A.equal(team.board.tasks[0].status, dirty ? 'failed' : 'done')
    if (!dirty) A.equal(team.board.tasks[1].status, 'done')
    if (dirty) A.equal(fs.readFileSync(path.join(team.treeOf(first), 'partial'), 'utf8'), 'unfinished')
  })
