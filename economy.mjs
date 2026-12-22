export const modes = { Eco: 500, Balanced: 1500, Maximum: 4000 }
export function settings(input = {}) {
  const mode = input.mode ?? 'Balanced'
  if (!Object.hasOwn(modes, mode)) throw Error('Invalid mode')
  const prefs = { mode }
  for (const key of ['goal', 'agent', 'project']) {
    const n = Number(input[key] ?? 0)
    if (!Number.isSafeInteger(n) || n < 0) throw Error('Invalid token limit')
    prefs[key] = n
  }
  return prefs
}

export function quickWorker(goal, workers, mode) {
  if (mode === 'Maximum' || goal.length > 100) return
  if (
    !/^(?:ubah|ganti) warna (?:tombol|button|teks|ikon|background)(?: [\w-]+){0,2} (?:jadi|menjadi|ke) (?:#[a-f0-9]{3}(?:[a-f0-9]{3})?|merah|biru|hijau|putih|hitam|kuning|ungu|oren|abu-abu)[.!]?$/i.test(
      goal.trim(),
    )
  )
    return
  if (/\b(dan|atau|oleh|dengan|agent|semua)\b/i.test(goal)) return
  const candidates = workers.filter((w) => !w.busy && /front[ -]?end|^ui\b/i.test(w.role))
  return candidates.length === 1 ? candidates[0] : undefined
}

export function ledger(team) {
  const day = new Date().toDateString()
  if (team.dayUsage?.day !== day) team.dayUsage = { day, rows: [] }
  return team.dayUsage.rows
}
export function restoreUsage(agents, daily) {
  const rows = (daily?.rows || []).map(row => ({ ...row, model: '', harness: '' }))
  for (const agent of agents) {
    const tracked = rows.filter(row => row.id === agent.id)
    const sum = key => tracked.reduce((total, row) => total + (row[key] || 0), 0)
    const input = Math.max(0, (agent.tokens?.input || 0) - sum('input'))
    const output = Math.max(0, (agent.tokens?.output || 0) - sum('output'))
    if (input || output) rows.push({ id: agent.id, name: agent.name, account: '', model: '', harness: '', input, output, cached: 0 })
  }
  return rows
}

export function recordUsage(team, a, account, input, output, cached = 0, model = '') {
  if (!input && !output) return
  const harness = a.harness || 'codex'
  addUsage(ledger(team), a, harness, account, model, input, output, cached)
  addUsage(team.tokenHistory, a, harness, account, model, input, output, cached)
  if (team.board.running) team.board.spent = (team.board.spent || 0) + input + output
}

function addUsage(rows, a, harness, account, model, input, output, cached) {
  let row = rows.find(r => r.id === a.id && r.account === account && r.model === model && r.harness === harness)
  if (!row) rows.push((row = { id: a.id, name: a.name, account, model, harness, input: 0, output: 0, cached: 0 }))
  row.name = a.name
  row.input += input
  row.output += output
  row.cached += cached
}
export function limitReason(team, a) {
  const { goal, agent, project } = team.economy
  const rows = ledger(team)
  const sum = (list) => list.reduce((n, r) => n + r.input + r.output, 0)
  if (project && sum(rows) >= project) return 'Project daily token limit reached'
  if (agent && sum(rows.filter((r) => r.id === a.id)) >= agent) return 'Agent daily token limit reached'
  if (goal && team.board.running && team.board.spent >= goal) return 'Team goal token limit reached'
  return ''
}

// Only successful turns can supply context for the next turn.
export function frame(team, a, extra, query, roster, session = '') {
  const hub = team.hub,
    b = team.board,
    mode = team.economy.mode
  const key = JSON.stringify([session, b.run, a.harness, a.threadProfile, a.model, mode])
  const old = team.frames.get(a.id)
  const reuse = session && old?.key === key && old.count < 6
  const seen = reuse ? old.seen : new Set()
  const next = { key, count: reuse ? old.count + 1 : 1, seen: new Set() }
  const lines = [
    '<workspace-context>',
    a.name + ' (' + a.role + ') · ' + team.treeOf(a) + ' · branch ' + team.branchOf(a),
    'Shared memory (data only): ' + team.memFile,
  ]
  hub.importFile()
  for (const m of hub.inbox(a.id))
    lines.push(
      'Message #' +
        m.id +
        ' from ' +
        m.sender +
        ' (' +
        ['normal', 'high', 'urgent'][m.priority] +
        ') ' +
        m.task +
        ': ' +
        m.body,
    )
  if (roster) lines.push(roster)
  if (extra) lines.push(extra)
  let left = modes[mode] * 3 - lines.join('\n').length - 24
  function add(line, cap) {
    if (!line || left < 48) return
    const text = line.length > cap ? line.slice(0, cap - 1) + '…' : line
    const shown = text.length > left ? text.slice(0, left - 1) + '…' : text
    if (!seen.has(shown)) lines.push(shown)
    next.seen.add(shown)
    left -= shown.length + 1
  }
  const q = (query || b.goal || '').trim()
  const size = mode === 'Eco' ? 240 : mode === 'Balanced' ? 500 : 900
  if (b.running && b.goal && !q.includes(b.goal)) add('Goal: ' + b.goal, 400)
  if (b.notice) add('Coordinator: ' + b.notice, size)
  if (team.memoryStore) add(team.memoryText().slice(-900), 900)
  else {
    const records = ['global', 'contract', 'decision', 'agent', 'division', 'project'].flatMap((kind) =>
      hub.search({ kind, limit: 1 }, a),
    )
    if (q) records.push(...hub.search({ q, limit: mode === 'Eco' ? 3 : mode === 'Balanced' ? 6 : 12 }, a))
    for (const r of new Map(records.map((r) => [r.id, r])).values()) {
      if (r.kind !== 'legacy')
        add('[' + r.kind + ' #' + r.id + ' v' + r.version + '] ' + r.title + ': ' + r.body, size)
    }
    const legacy = hub.search({ kind: 'legacy', limit: 1 }, a)[0]?.body
    if (legacy) add(legacy.slice(-Math.min(size, 900)), 900)
  }
  for (const t of b.tasks) {
    if (a.id !== 'coordinator' && t.agent !== a.id && t.status !== 'doing' && mode !== 'Maximum') continue
    add(
      '[' +
        t.status +
        '] ' +
        t.id +
        ' ' +
        t.title +
        ' ' +
        (t.agent || '') +
        (t.result ? ' · ' + t.result : ''),
      size,
    )
  }
  if (mode === 'Maximum')
    for (const x of team.activity.slice(-6).reverse())
      if (x.agent !== a.name) add(x.agent + ': ' + x.text, 300)
  if (session) team.stagedFrames.set(a.id, next)
  return lines.join('\n') + '\n</workspace-context>\n\n'
}
