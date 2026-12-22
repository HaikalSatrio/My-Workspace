export async function modelList(server) {
  const list = []
  let cursor
  do {
    const page = await server.request('model/list', { limit: 100, includeHidden: false, cursor }, 12000)
    for (const m of page.data) {
      const id = m.model || m.id
      if (id && !m.hidden)
        list.push({
          id,
          name: m.displayName || id,
          default: !!m.isDefault,
          efforts: (m.supportedReasoningEfforts || [])
            .map((x) => x.reasoningEffort || x.effort || x)
            .filter((x) => typeof x === 'string'),
        })
    }
    cursor = page.nextCursor
  } while (cursor && list.length < 1000)
  return list
}

export function supports(models, a) {
  if (!models) return true
  const m = a.model ? models.find((x) => x.id === a.model) : models.find((x) => x.default) || models[0]
  return !!m && (!a.effort || !m.efforts?.length || m.efforts.includes(a.effort))
}

export function route(a, ctx) {
  const cli = a.kind === 'terminal'
  const block = (reason) => ({ ok: false, reason })
  if (cli) {
    const spec = ctx.terminals.find((t) => t.id === a.harness)
    if (!spec?.agent) return block('Manual terminal')
    if (!ctx.pty) return block('Terminal unavailable')
  } else if (!ctx.harnesses.some((h) => h.id === a.harness && h.ok !== false))
    return block('Provider unavailable')
  if (a.harness === 'codex') {
    const { order, tired } = ctx.accounts([a.profile || a.threadProfile].filter(Boolean))
    const names = cli ? [a.profile || 'default'] : a.profile ? [a.profile] : order
    const signed = names.filter((n) => order.includes(n))
    if (!signed.length) return block('Sign in to Codex')
    const available = signed.filter((n) => !tired.includes(n))
    if (!available.length && !cli) {
      const backup = order.find((n) => !tired.includes(n) && supports(ctx.byProfile[n], a))
      if (backup) return { ok: true, profile: backup, reason: 'Backup · @' + backup }
    }
    if (!available.length) return block('Quota reached')
    const profile = available.find((n) => supports(ctx.byProfile[n], a))
    if (!profile) return block('Choose a supported model or effort')
    return {
      ok: true,
      profile,
      reason: (ctx.byProfile[profile] ? 'Ready' : 'Catalog unverified') + ' · @' + profile,
    }
  }
  if (a.harness === 'claude' && cli) {
    const profile = (a.profile || 'claude:default').replace(/^claude:/, '')
    return ctx.claude[profile]?.ok
      ? { ok: true, reason: 'Signed in · @' + profile }
      : block('Sign in to Claude')
  }
  return { ok: true, reason: 'Installed · provider login unverified' }
}

export function receipt(line, agent, key) {
  const prefix = '- [' + agent + '] DONE ' + key + ':'
  return line
    .split(/\r?\n/)
    .find((x) => x.startsWith(prefix))
    ?.slice(prefix.length)
    .trim()
}

// ---------- kontrak perencanaan & pengawasan ----------
// Bentuk jawaban koordinator saat membagi tujuan tim. `prompt` opsional berisi
// instruksi siap kirim untuk agen yang ditugaskan.
export const PLAN_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'tasks'],
  properties: {
    summary: { type: 'string' },
    tasks: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        // Strict structured output: every property must also be in `required`.
        // Fields that do not apply are sent as empty strings / empty arrays.
        required: ['id', 'title', 'detail', 'prompt', 'agent', 'role', 'needs', 'files'],
        properties: {
          id: { type: 'string' },
          title: { type: 'string' },
          detail: { type: 'string' },
          prompt: { type: 'string' },
          agent: { type: 'string' },
          role: { type: 'string' },
          needs: { type: 'array', items: { type: 'string' } },
          files: { type: 'array', items: { type: 'string' } },
        },
      },
    },
  },
}

// Bentuk jawaban koordinator saat memantau tim yang sedang berjalan. Satu
// tindakan = satu hal yang boleh diubah koordinator tanpa menyentuh kode.
export const SUPERVISE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'actions'],
  properties: {
    summary: { type: 'string' },
    actions: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        // Strict structured output: every property must also be in `required`.
        required: ['type', 'task', 'agent', 'text', 'id', 'title', 'detail', 'prompt', 'role', 'needs', 'files'],
        properties: {
          type: {
            type: 'string',
            enum: ['message', 'answer', 'assign', 'recruit', 'add', 'retry', 'stop', 'note', 'report'],
          },
          task: { type: 'string' },
          agent: { type: 'string' },
          text: { type: 'string' },
          id: { type: 'string' },
          title: { type: 'string' },
          detail: { type: 'string' },
          prompt: { type: 'string' },
          role: { type: 'string' },
          needs: { type: 'array', items: { type: 'string' } },
          files: { type: 'array', items: { type: 'string' } },
        },
      },
    },
  },
}

const text = (s) => String(s ?? '').trim()
const clipText = (s, n) => (String(s ?? '').length > n ? String(s ?? '').slice(0, n) + '…' : String(s ?? ''))

export function describeItem(x) {
  if (!x) return ''
  switch (x.kind) {
    case 'command':
      return '$ ' + clipText(x.command || 'command', 140)
    case 'files':
      return 'changed ' + (x.files || []).map((f) => f.path).slice(0, 3).join(', ')
    case 'agent':
      return 'said: ' + clipText(x.text, 140)
    case 'reasoning':
      return 'thinking'
    case 'plan':
      return 'plan updated'
    case 'error':
      return 'error: ' + clipText(x.text, 140)
    case 'user':
      return 'received instructions'
    default:
      return clipText(x.text || x.kind, 140)
  }
}

const seconds = (s) => Math.max(0, Math.round(s))
export function formatDuration(sec) {
  const s = seconds(sec)
  if (s < 60) return s + 's'
  const m = Math.floor(s / 60)
  if (m < 60) return m + 'm' + (s % 60 ? ' ' + (s % 60) + 's' : '')
  return Math.floor(m / 60) + 'h ' + (m % 60) + 'm'
}

// Ringkasan papan: apa yang sudah selesai, apa yang masih jalan, apa yang
// menunggu prasyarat, dan aktivitas terakhir tiap tugas yang berjalan.
export function progressOf(board, agents = [], at = Date.now()) {
  const list = board?.tasks || []
  const find = (id) => list.find((t) => t.id === id)
  const counts = { todo: 0, doing: 0, done: 0, failed: 0 }
  for (const t of list) counts[t.status] = (counts[t.status] || 0) + 1
  const active = list
    .filter((t) => t.status === 'doing')
    .map((t) => {
      const a = agents.find((x) => x.id === t.agent)
      return {
        id: t.id,
        title: t.title,
        agent: t.agent || '',
        name: a?.name || '',
        harness: a?.harness || '',
        kind: a?.kind || '',
        elapsed: t.started ? seconds(((t.ended || at) - t.started) / 1000) : 0,
        last: a?.last || '',
        queued: a?.queue?.length || 0,
      }
    })
  const pending = list
    .filter((t) => t.status !== 'done')
    .map((t) => ({
      id: t.id,
      title: t.title,
      status: t.status,
      agent: t.agent || '',
      role: t.role || '',
      needs: t.needs || [],
    }))
  const blocked = pending
    .filter((t) => t.status === 'todo' && (t.needs || []).some((n) => find(n)?.status !== 'done'))
    .map((t) => ({ ...t, waitingFor: (t.needs || []).filter((n) => find(n)?.status !== 'done') }))
  const total = list.length
  return {
    total,
    done: counts.done,
    doing: counts.doing,
    todo: counts.todo,
    failed: counts.failed,
    remaining: total - counts.done,
    percent: total ? Math.round((counts.done / total) * 100) : 0,
    running: !!board?.running,
    finished: !!board?.finished,
    paused: !!board?.error && !board?.running,
    active,
    blocked,
    pending,
  }
}

export function progressSignature(p) {
  return [
    p.total,
    p.done,
    p.doing,
    p.todo,
    p.failed,
    p.running ? 1 : 0,
    p.active.map((x) => x.id + ':' + x.agent).join(','),
    p.pending.map((x) => x.id + ':' + x.status).join(','),
  ].join('|')
}

// Prompt yang benar-benar dikirim ke agen untuk satu tugas. Koordinator boleh
// menulis prompt sendiri; kalau tidak, detail tugas dipakai sebagai dasar.
export function taskPrompt(t, a, o = {}) {
  const parts = ['Task ' + t.id + ': ' + t.title]
  const body = text(t.prompt) || text(t.detail)
  if (body) parts.push(body)
  const meta = []
  if (o.goal) meta.push('Team goal: ' + text(o.goal))
  if (o.summary) meta.push('Team plan: ' + text(o.summary))
  if (a) meta.push('You are ' + a.name + ' (' + a.role + '). Work only in your own folder and branch.')
  if (meta.length) parts.push(meta.join('\n'))
  const results = (o.results || []).filter(Boolean)
  if (results.length) parts.push('Results from prerequisite tasks (already merged into your folder):\n' + results.join('\n'))
  if (o.files?.length) parts.push('File reservations: ' + o.files.join(', '))
  if (o.checkpoint) parts.push(o.checkpoint)
  if (o.handover) parts.push('Handover: ' + o.handover)
  if (o.memory) parts.push('Shared memory: ' + o.memory + '. Use workspace_memory MCP for results and messages, or append a short Markdown note if unavailable.')
  parts.push(
    'Definition of done: the change is implemented and the relevant build/tests pass. ' +
      'Report what changed and how you tested it. If you are blocked or need a decision from the coordinator, ' +
      'end your reply with a line starting "ASK: ".',
  )
  return parts.join('\n\n')
}

// Bahan yang dibaca koordinator setiap putaran pengawasan.
export function superviseBriefing(o = {}) {
  const p = o.progress || {}
  const agents = o.agents || []
  const nameOf = (id) => agents.find((a) => a.id === id)?.name || id || '-'
  const lines = []
  lines.push('Active team supervision. Do not implement code yourself in this turn; observe and steer.')
  lines.push('User goal: ' + text(o.goal))
  if (o.summary) lines.push('Plan: ' + text(o.summary))
  lines.push(
    'Progress: ' + (p.done || 0) + '/' + (p.total || 0) + ' done · ' + (p.doing || 0) + ' in progress · ' +
      (p.todo || 0) + ' queued · ' + (p.failed || 0) + ' failed' +
      (p.running ? ' · running' : p.finished ? ' · finished' : ' · paused'),
  )
  const tasks = o.tasks || []
  if (tasks.length) {
    lines.push('Task board:')
    for (const t of tasks) {
      const a = agents.find((x) => x.id === t.agent)
      let line = '- [' + t.status + '] ' + t.id + ' ' + t.title
      if (a) line += ' → ' + a.name
      else if (t.agentPin) line += ' → pinned to ' + nameOf(t.agentPin)
      if (t.role) line += ' · role ' + t.role
      if (t.needs?.length) line += ' · after ' + t.needs.join(', ')
      if (t.detail && t.status !== 'done') line += ' · detail: ' + clipText(t.detail, 240)
      const live = (p.active || []).find((x) => x.id === t.id)
      if (live) {
        line += ' · ' + formatDuration(live.elapsed)
        if (live.last) line += ' · last: ' + live.last
      }
      if (t.status === 'done' && t.result) line += ' · result: ' + clipText(t.result, 320)
      if (t.status === 'failed' && t.result) line += ' · error: ' + clipText(t.result, 320)
      lines.push(line)
    }
  }
  const inbox = o.inbox || []
  if (inbox.length) {
    lines.push('New messages from agents and the user:')
    for (const m of inbox)
      lines.push('- [' + (m.kind || 'note') + '] ' + (m.from || '-') + (m.task ? ' (' + m.task + ')' : '') + ': ' + clipText(m.text, 600))
  }
  const log = o.log || []
  if (log.length) {
    lines.push('Your recent actions (do not repeat them):')
    for (const x of log) lines.push('- ' + new Date(x.at).toLocaleTimeString('en-GB') + ' ' + clipText(x.text, 240))
  }
  const activity = o.activity || []
  if (activity.length) {
    lines.push('Recent team activity:')
    for (const x of activity) lines.push('- ' + x.agent + ': ' + clipText(x.text, 240))
  }
  const workers = o.workers || []
  if (workers.length) {
    lines.push('Available workers:')
    for (const w of workers)
      lines.push(
        '- ' + w.name + ' (' + w.role + ', ' + w.harness + (w.model ? ' · ' + w.model : '') + ')' +
          (w.busy ? ' · busy' : ' · idle') + (w.queued ? ' · ' + w.queued + ' queued' : ''),
      )
  }
  lines.push(
    'Actions you may take:\n' +
      '- message: send a precise instruction or answer to one agent (agent, text).\n' +
      '- recruit: create a worker for a queued task when existing workers cannot cover it (task, role). Up to three extra workers per board.\n' +
      '- assign: pin a task to one agent (task, agent; optional prompt to replace its instructions).\n' +
      '- add: create a follow-up task (title, detail or prompt, role, needs, optional id).\n' +
      '- retry: put a failed or paused task back in the queue (task).\n' +
      '- stop: cancel a task that should not continue (task).\n' +
      '- note: record a decision in team activity (text).\n' +
      '- report: tell the user something now (text).\n' +
      'Resolve worker questions with concrete answers. For failures, diagnose and assign a corrective prompt or retry when safe. Respect cancellations and budget limits. Prefer 0–3 actions, never repeat an action you already took, and do not do the work yourself. ' +
      'When the board is healthy, return an empty actions array. Every action object must include all required fields: use "" for fields that do not apply and [] for needs and files. Include exact relative files to change when adding tasks. ' +
      'Reply with JSON matching the schema.',
  )
  return lines.join('\n')
}

// Blok delegasi dari koordinator ke agen lain. Koordinator terstruktur tidak
// punya tool langsung ke kartu agen, jadi instruksi ditulis di jawabannya lalu
// diteruskan oleh Team:
//   <delegate agent="planner">...</delegate>
//   ```delegate planner ... ```
//   DELEGATE planner: ...
export function parseDelegations(src) {
  let text = String(src ?? '')
  const delegations = []
  const add = (who, body) => {
    const agent = String(who || '').trim().replace(/^["']|["']$/g, '').replace(/^(?:agent|to|name)\s*[:=]\s*/i, '')
    const prompt = String(body || '').trim()
    if (agent && prompt) delegations.push({ agent, prompt })
  }
  text = text.replace(/<delegate\b([^>]*)>([\s\S]*?)<\/delegate>/gi, (m, attrs, body) => {
    const who = (attrs.match(/\b(?:agent|to|name)\s*=\s*["']?([^"'\s>]+)/i) || [])[1] || ''
    add(who, body)
    return ''
  })
  text = text.replace(/```delegate[ \t]*([^\n`]*)\r?\n([\s\S]*?)```/gi, (m, who, body) => {
    add(who, body)
    return ''
  })
  text = text.replace(
    /^[ \t]*DELEGATE[ \t]+([^\s:]+)[ \t]*:[ \t]*([\s\S]+?)(?=\r?\n[ \t]*\r?\n|\r?\n[ \t]*DELEGATE[ \t]|(?![\s\S]))/gim,
    (m, who, body) => {
      add(who, body)
      return ''
    },
  )
  return { text: text.replace(/\r?\n[ \t]*\r?\n(?:[ \t]*\r?\n)+/g, '\n\n').trim(), delegations }
}

// Membaca jawaban JSON koordinator dengan toleran: pagar kode, teks pembuka,
// atau bentuk lama (tasks) tidak dianggap sebagai tindakan pengawasan.
export function parseSupervision(src) {
  let s = text(src)
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fence) s = text(fence[1])
  if (!s.startsWith('{')) {
    const a = s.indexOf('{')
    const b = s.lastIndexOf('}')
    if (a >= 0 && b > a) s = s.slice(a, b + 1)
  }
  try {
    const j = JSON.parse(s)
    if (!j || typeof j !== 'object') return { summary: '', actions: [] }
    return {
      summary: typeof j.summary === 'string' ? j.summary : '',
      actions: Array.isArray(j.actions) ? j.actions.filter((x) => x && typeof x === 'object') : [],
    }
  } catch {
    return { summary: '', actions: [] }
  }
}
