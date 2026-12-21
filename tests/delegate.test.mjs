import { test } from 'node:test'
import A from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { Team } from '../team.mjs'
import { git } from '../workspace.mjs'
import { parseDelegations, PLAN_SCHEMA } from '../orchestration.mjs'

function repoIn(tmp) {
  const repo = path.join(tmp, 'repo')
  fs.mkdirSync(repo)
  git(repo, 'init', '-q')
  git(repo, '-c', 'user.name=T', '-c', 'user.email=t@e', 'commit', '--allow-empty', '-qm', 'init')
  return repo
}

test('Delegation blocks parse from XML, fenced and DELEGATE lines and are removed from visible text', () => {
  const xml = parseDelegations(
    'Saya teruskan ke planner.\n<delegate agent="planner">\nBuat rencana perbaikan exposure map.\nCek juga tes.\n</delegate>\nTerima kasih.',
  )
  A.equal(xml.delegations.length, 1)
  A.equal(xml.delegations[0].agent, 'planner')
  A.match(xml.delegations[0].prompt, /Buat rencana perbaikan exposure map\./)
  A.match(xml.delegations[0].prompt, /Cek juga tes\./)
  A.ok(!xml.text.includes('<delegate'))
  A.match(xml.text, /Saya teruskan ke planner\./)
  A.match(xml.text, /Terima kasih\./)

  const fenced = parseDelegations('```delegate backend\nPerbaiki bug login\n```\nSelesai.')
  A.deepEqual(fenced.delegations, [{ agent: 'backend', prompt: 'Perbaiki bug login' }])
  A.equal(fenced.text, 'Selesai.')

  const lines = parseDelegations(
    'DELEGATE planner: Susun planning\nlangkah 1 dan 2\n\nDELEGATE QA: Siapkan tes\n\nTerima kasih',
  )
  A.equal(lines.delegations.length, 2)
  A.equal(lines.delegations[0].agent, 'planner')
  A.match(lines.delegations[0].prompt, /langkah 1 dan 2/)
  A.equal(lines.delegations[1].agent, 'QA')
  A.match(lines.delegations[1].prompt, /Siapkan tes/)
  A.match(lines.text, /Terima kasih/)

  A.deepEqual(parseDelegations('Pesan biasa tanpa delegasi').delegations, [])
})

test('Coordinator chat delegates work to another structured agent and cleans its visible reply', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-del-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const team = new Team({
    repo: repoIn(tmp),
    home: path.join(tmp, 'home'),
    changed() {},
    clis: () => [],
    readiness: () => ({ ok: true, reason: 'Ready' }),
    superviseEvery: 0,
  })
  t.after(() => team.close())
  const [coord, planner] = team.agents
  planner.name = 'planner'
  team.agents = [coord, planner]
  const workerTurns = []
  const reply =
    'Saya minta planner menyusun rencana.\n<delegate agent="planner">\nBuat planning perbaikan exposure map beserta kriteria penerimaan.\n</delegate>'
  team.turn = async (a, text) => {
    if (a.id === 'coordinator') {
      team.push(coord, { kind: 'agent', text: reply })
      return { final: reply }
    }
    workerTurns.push({ agent: a.id, text })
    return { final: 'Rencana sudah dibuat.' }
  }
  // Context koordinator memuat daftar agen dan protokol delegasi.
  const ctx = team.context(coord)
  A.match(ctx, /Team agents you can coordinate/)
  A.match(ctx, /- planner \(role /)
  A.match(team.instructions(coord), /<delegate agent=/)

  team.chat(coord.id, 'minta planner buat planning exposure map')
  for (let i = 0; i < 100 && !workerTurns.length; i++) await delay(10)
  A.equal(workerTurns.length, 1)
  A.equal(workerTurns[0].agent, planner.id)
  A.match(workerTurns[0].text, /Buat planning perbaikan exposure map beserta kriteria penerimaan\./)
  for (let i = 0; i < 50 && !team.activity.some((x) => /Coordinator → planner/.test(x.text)); i++) await delay(10)
  A.ok(team.activity.some((x) => /Coordinator → planner/.test(x.text)))
  A.ok(coord.items.some((x) => x.kind === 'event' && /Delegated to planner/.test(x.text)))
  const visible = coord.items.filter((x) => x.kind === 'agent').at(-1)
  A.ok(!visible.text.includes('<delegate'), 'delegation block is removed from the visible reply')
  A.match(visible.text, /Saya minta planner menyusun rencana\./)
})

test('Coordinator delegates a prompt into an already-open OpenCode planner terminal', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-del-term-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const clis = [{ id: 'opencode', name: 'OpenCode', agent: true }]
  const team = new Team({
    repo: repoIn(tmp),
    home: path.join(tmp, 'home'),
    changed() {},
    clis: () => clis,
    readiness: () => ({ ok: true, reason: 'Ready' }),
    superviseEvery: 0,
  })
  t.after(() => team.close())
  const coord = team.agents.find((a) => a.id === 'coordinator')
  const planner = {
    ...team.blank('planner', 'Engineering', 'planner'),
    kind: 'terminal',
    harness: 'opencode',
    status: 'working',
  }
  const backend = {
    ...team.blank('backend', 'Engineering', 'backend'),
    kind: 'terminal',
    harness: 'opencode',
    status: 'stopped',
  }
  team.agents = [coord, planner, backend]
  team.ptys.set('planner', { last: Date.now() })
  const pasted = []
  const opened = []
  team.openTerm = (id) => {
    opened.push(id)
    team.ptys.set(id, { last: Date.now() })
  }
  team.settle = async () => {}
  team.paste = (id, text) => pasted.push({ id, text })
  team.turn = async (a) => ({
    final:
      'Diteruskan.\n<delegate agent="planner">\nSusun planning exposure map: fakta, akun, filter, tes.\n</delegate>\n<delegate agent="backend">\nTunggu rencana dari planner.\n</delegate>',
  })
  team.chat(coord.id, 'gunakan agent planner untuk membuat planning exposure map')
  for (let i = 0; i < 100 && pasted.length < 2; i++) await delay(10)
  const toPlanner = pasted.find((x) => x.id === 'planner')
  A.ok(toPlanner, 'prompt is pasted into the open planner terminal')
  A.match(toPlanner.text, /Susun planning exposure map: fakta, akun, filter, tes\./)
  const toBackend = pasted.find((x) => x.id === 'backend')
  A.ok(toBackend, 'a closed CLI terminal is opened before pasting the prompt')
  A.ok(opened.includes('backend'))
  A.match(team.activity.find((x) => x.agent === 'planner' && /Coordinator → planner/.test(x.text))?.text || '', /Susun planning/)
  A.ok(team.board.log.some((x) => /Delegated to planner:/.test(x.text)))
})

test('Plan can pin a task to the named worker so its prompt is sent to that agent', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-del-pin-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const clis = [{ id: 'opencode', name: 'OpenCode', agent: true }]
  const team = new Team({
    repo: repoIn(tmp),
    home: path.join(tmp, 'home'),
    changed() {},
    clis: () => clis,
    readiness: () => ({ ok: true, reason: 'Ready' }),
    superviseEvery: 0,
  })
  t.after(() => team.close())
  const coord = team.agents.find((a) => a.id === 'coordinator')
  // Dua kandidat role sama: "qa" lebih dulu, "planner" dipatok lewat nama.
  const qa = team.blank('qa', 'Engineering', 'qa')
  const planner = team.blank('planner', 'Engineering', 'planner')
  team.agents = [coord, qa, planner]
  const seen = []
  team.turn = async (a, text, opts = {}) => {
    if (opts.schema === PLAN_SCHEMA) {
      A.match(text, /"agent"/)
      return {
        final: JSON.stringify({
          summary: 'planner plans first',
          tasks: [
            {
              id: 't1',
              title: 'Planning',
              detail: 'detail',
              prompt: 'Susun planning lengkap.',
              agent: 'planner',
              role: 'Engineering',
              needs: [],
            },
          ],
        }),
      }
    }
    if (a.id === 'coordinator') return { final: 'report' }
    seen.push({ agent: a.name, text })
    return { final: 'plan ready' }
  }
  await team.plan('minta planner buat planning')
  for (let i = 0; i < 200 && (team.board.running || !team.board.finished); i++) await delay(15)
  A.equal(team.board.running, false)
  A.equal(team.board.tasks[0].agentPin, planner.id)
  A.equal(seen.length, 1)
  A.equal(seen[0].agent, 'planner')
  A.match(seen[0].text, /Susun planning lengkap\./)
})
