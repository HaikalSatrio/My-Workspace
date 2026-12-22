import { test } from 'node:test'
import A from 'node:assert/strict'
import { buildDesktop, terminalPermissions } from '../desktop.mjs'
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
