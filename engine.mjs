import path from 'node:path'

import { randomUUID } from 'node:crypto'
import {
  initialize,
  guard,
  hash,
  key,
  read,
  assert,
  Writer,
  verify,
  restricted,
  changed,
} from './workspace.mjs'
import { roles, context, Pool } from './runtime.mjs'
import { cleanCopy, candidate, check, publish, github } from './release.mjs'

export function start(repo, root, settings, task) {
  const id = randomUUID().slice(0, 12),
    home = path.join(root, id),
    dir = path.join(home, 'shared')
  const init = initialize(repo, dir)
  return {
    id,
    home,
    dir,
    repo,
    task,
    ...settings,
    ...init,
    expected: { ...init.baseline },
    state: 'plan',
    tasks: [],
    tokens: [],
    events: [],
    frozen: false,
    attempts: {},
    manager: { id: 'manager', slot: 0, epoch: 0 },
    reviewer: { id: 'review', slot: 1, epoch: 0 },
  }
}
export function plan(r, data) {
  assert(
    Array.isArray(data.tasks) && data.tasks.length && data.tasks.length <= 30,
    'Rencana perlu 1–30 tugas',
  )
  const used = new Set(),
    owners = new Map(),
    jobs = []
  for (const [i, t] of data.tasks.entries()) {
    assert(
      /^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(t.id) &&
        !used.has(t.id) &&
        !['manager', 'review'].includes(t.id),
      'ID tugas tidak valid',
    )
    assert(
      roles.includes(t.role) &&
        typeof t.goal === 'string' &&
        Array.isArray(t.files) &&
        Array.isArray(t.needs) &&
        t.needs.every((x) => used.has(x)),
      'Urutkan tugas setelah prasyaratnya',
    )
    const needs = new Set(t.needs)
    for (const f of t.files) {
      const k = key(f)
      assert(
        !restricted(f) && !r.protected.includes(k),
        'Berkas dilindungi ' + f,
      )
      if (owners.has(k)) needs.add(owners.get(k))
      owners.set(k, t.id)
    }
    const matching =
      r.members
        ?.map((m, k) => (m.role === t.role ? k : -1))
        .filter((k) => k >= 0) || []
    const assigned = jobs.filter((j) => j.role === t.role).length
    jobs.push({
      id: t.id,
      goal: t.goal,
      role: t.role,
      files: t.files,
      needs: [...needs],
      slot: matching.length
        ? matching[assigned % matching.length]
        : i % r.team.length,
      epoch: 0,
      state: 'queued',
      round: 0,
    })
    used.add(t.id)
  }
  return jobs
}
export function escalate(r, t, message) {
  const reason = String(message).slice(-3200)
  const stamp = hash(JSON.stringify(t.files.map((f) => r.expected[f])) + reason)
  let n = t.round + 1
  if (t.stamp === stamp) n = t.round <= 2 ? 3 : Math.max(5, n)
  t.round = n
  t.stamp = stamp
  t.feedback = reason
  t.state = n > 5 ? 'blocked' : 'queued'
  if (n > 5)
    throw Error(
      t.id +
        ' perlu keputusan pengguna. Lihat /notes, lalu /resolve ' +
        t.id +
        ' arahan.',
    )
}
export class Factory {
  constructor(
    r,
    store,
    { invoke, runCheck = check, remote = github, output = console.log } = {},
  ) {
    this.r = r
    this.save = () => store(r)
    this.log = (msg) => {
      r.events.push({ at: new Date().toISOString(), msg })
      this.save()
      output(msg)
    }
    this.writer = new Writer(r, this.save)
    this.pool = new Pool(r, this.save, this.log, invoke)
    this.runCheck = runCheck
    this.remote = remote
  }
  async tests(dir, signal) {
    const out = []
    for (const spec of this.r.checks) {
      signal.throwIfAborted()
      this.log('Uji · ' + spec.join(' '))
      const result = await this.runCheck(dir, spec, signal)
      signal.throwIfAborted()
      out.push(result)
      this.log((result.ok ? 'Lulus · ' : 'Gagal · ') + result.name)
    }
    return out
  }
  async worker(t, signal) {
    const r = this.r
    t.state = 'running'
    this.save()
    try {
      const level =
        t.round > 4 ? 'Kepala divisi' : t.round > 2 ? 'Senior' : 'Engineer'
      const prompt =
        'Kerjakan tugas berikut. Kembalikan {"summary":"ringkasan dan cara uji","changes":[{"path":"file","version":"salin versi masukan atau null untuk file baru","content":"seluruh isi baru, null untuk hapus"}]}. Hanya tugas ini dan file yang ditugaskan. Periksa isi terkini, pertahankan perubahan tim. Tanpa atribusi AI. Jika tidak perlu perubahan, gunakan changes kosong.\n' +
        JSON.stringify({
          request: r.task,
          contract: r.contract,
          goal: t.goal,
          files: Object.fromEntries(
            t.files.map((f) => [f, r.expected[f] ?? null]),
          ),
          context: context(r, [
            ...t.files,
            ...r.checks.filter((s) => s[0] === 'node').map((s) => s[1]),
          ]),
          previous: t.summary,
          assignedInstructions: r.members?.[t.slot]?.brief,
          feedback: t.feedback,
          dependencies: r.tasks
            .filter((x) => t.needs.includes(x.id))
            .map((x) => x.summary),
        })
      const { answer, epoch } = await this.pool.ask(
        t,
        level + ' ' + t.role,
        prompt,
        signal,
      )
      signal.throwIfAborted()
      this.writer.apply(t, epoch, answer.changes)
      t.summary = String(answer.summary || '').slice(0, 3000)
      t.checked = t.files.map((f) => ({
        path: f,
        version: r.expected[f] ?? null,
      }))
      for (const f of t.files) {
        const b = read(r.dir, f)
        assert(
          (b ? hash(b) : null) === (r.expected[f] ?? null),
          'Isi berbeda setelah penulisan ' + f,
        )
      }
      t.state = 'done'
      this.log('Selesai · ' + t.id)
    } finally {
      if (t.state === 'running') {
        t.state = 'queued'
        this.save()
      }
    }
  }
  async execute(signal) {
    const r = this.r
    if (r.state === 'done') return
    r.checks ??= []
    guard(r)
    this.writer.recover()
    if (r.state === 'plan' && !r.baselineResults) {
      if (r.checks.length) {
        this.log('Tes awal · revisi dasar')
        r.baselineResults = await this.tests(cleanCopy(r), signal)
      } else r.baselineResults = []
      this.save()
    }
    if (r.state === 'plan') {
      const prompt =
        'Bagi permintaan menjadi tugas independen dalam urutan topologis. Maksimum 30. Keluarkan {"contract":"kriteria keberhasilan dan antarmuka","tasks":[{"id":"t1","role":"Engineering","goal":"...","files":["a.js"],"needs":[]}]}. Gunakan role ' +
        roles.join(', ') +
        '. Tentukan file yang perlu diedit saja. Sertakan tes relevan. Dilarang mengubah AGENTS.md, .github, kredensial, atau file dilindungi.\n' +
        JSON.stringify({
          request: r.task,
          checks: r.checks,
          availableAgents: r.members?.map((m) => ({
            role: m.role,
            instructions: m.brief,
          })),
          baseline: r.baselineResults.map((x) => ({ name: x.name, ok: x.ok })),
          files: Object.keys(r.expected).slice(0, 1500),
          protected: r.protected,
          context: context(r, ['README.md', 'package.json']),
        })
      const { answer } = await this.pool.ask(
        r.manager,
        'Manajer',
        prompt,
        signal,
      )
      r.tasks = plan(r, answer)
      r.contract = String(answer.contract || '')
      r.state = 'work'
      this.save()
    }
    for (const t of r.tasks)
      if (t.state === 'running') {
        t.epoch++
        t.state = 'queued'
      }
    while (r.state === 'work') {
      signal.throwIfAborted()
      const blocked = r.tasks.find((t) => t.state === 'blocked')
      assert(!blocked, 'Perlu keputusan untuk ' + blocked?.id)
      const ready = r.tasks.filter(
        (t) =>
          t.state === 'queued' &&
          t.needs.every((id) =>
            r.tasks.some((x) => x.id === id && x.state === 'done'),
          ),
      )
      if (ready.length) {
        const batch = await Promise.allSettled(
          ready
            .filter((t, i) => ready.findIndex((v) => v.slot === t.slot) === i)
            .map((t) => this.worker(t, signal)),
        )
        const failure = batch.find((x) => x.status === 'rejected')
        if (failure) throw failure.reason
        continue
      }
      assert(
        r.tasks.every((t) => t.state === 'done'),
        'Dependensi belum selesai',
      )
      if (!changed(r).length) {
        r.state = 'unchanged'
        r.frozen = false
        this.log('Tidak ada perubahan. Lihat /notes.')
        return
      }
      r.frozen = true
      this.log('Workspace Freeze')
      r.tree = candidate(r)
      r.qa = cleanCopy(r)
      r.state = 'verify'
      this.save()
      break
    }
    if (r.state === 'verify') {
      signal.throwIfAborted()
      verify(r.qa, r.expected)
      r.results = (await this.tests(r.qa, signal)).map((x) => ({
        ...x,
        tree: r.tree,
      }))
      verify(r.qa, r.expected)
      this.save()
      const failed = r.results.filter((x) => !x.ok)
      const files = changed(r)
      const prompt =
        'Review independen. Periksa syarat, versi final, regresi dan hasil tes. Jika gagal pilih ID pemilik untuk memperbaiki. Keluarkan {"ok":true,"reason":"bukti atau perbaikan","owner":"id tugas"}. Jangan meluluskan tes yang gagal.\n' +
        JSON.stringify({
          task: r.task,
          contract: r.contract,
          owners: r.tasks.map((t) => [t.id, t.files, t.summary]),
          files,
          contents: context(r, [
            ...files,
            ...r.checks.filter((s) => s[0] === 'node').map((s) => s[1]),
          ]),
          results: r.results,
        })
      const { answer } = await this.pool.ask(
        r.reviewer,
        'Reviewer independen',
        prompt,
        signal,
        r.qa,
      )
      r.review = {
        ok: answer.ok === true && !failed.length && !!answer.reason,
        reason: String(answer.reason || ''),
        tree: r.tree,
      }
      if (!r.review.ok) {
        const t =
          r.tasks.find((t) => t.id === answer.owner) ||
          r.tasks.find((t) => t.files.length) ||
          r.tasks[0]
        r.frozen = false
        r.state = 'work'
        this.log('Revisi · ' + t.id + ' · ' + r.review.reason)
        try {
          escalate(
            r,
            t,
            failed.map((x) => x.log).join('\n') + ' ' + r.review.reason,
          )
        } finally {
          this.save()
        }
        return this.execute(signal)
      }
      verify(r.qa, r.expected)
      assert(candidate(r) === r.tree, 'Versi hasil berubah')
      r.state = 'ready'
      this.log('Siap · ' + r.tree)
    }
    signal.throwIfAborted()
    if (r.state === 'ready' && r.remote) {
      const pr = publish(r, this.remote(r.repo, r.target), this.save)
      this.log('PR · ' + pr.url)
    } else if (r.state === 'ready')
      this.log('Rilis lokal · /diff untuk memeriksa, /publish untuk GitHub')
  }
}
