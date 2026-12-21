// Klien Agent Client Protocol (ACP) untuk harness seperti OpenCode, Gemini CLI, Qwen Code
// dan Claude Code ACP. Satu proses per harness; banyak sesi (agen) berjalan paralel.
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { EventEmitter } from 'node:events'
import path from 'node:path'

export class AcpServer extends EventEmitter {
  /**
   * @param {{id:string,name:string,file:string,args:string[]}} spec
   * @param {{env?:object, allow?:(sessionId:string)=>string[]}} o  allow: folder yang boleh disentuh sesi
   */
  constructor(spec, o = {}) {
    super()
    this.spec = spec
    this.name = spec.id
    this.o = o
    this.next = 0
    this.waiting = new Map()
    this.ready = null
    this.closed = false
    this.info = null
  }
  start() {
    if (this.ready) return this.ready
    this.ready = (async () => {
      const env = { ...process.env, ...(this.o.env || {}) }
      for (const k of ['GITHUB_TOKEN', 'GH_TOKEN', 'ASTRA_KEY', 'ASTRA_BACKUP_KEY']) delete env[k]
      const p = (this.proc = spawn(this.spec.file, this.spec.args, {
        env,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      }))
      let tail = ''
      p.stderr.on('data', (s) => (tail = (tail + s).slice(-3000)))
      p.stdin.on('error', () => {})
      p.on('error', (e) => this.fail(e))
      p.on('close', () => this.fail(Error(this.spec.name + ' stopped. ' + tail.slice(-300))))
      createInterface({ input: p.stdout }).on('line', (s) => this.line(s))
      this.info = await this.request(
        'initialize',
        {
          protocolVersion: 1,
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
          clientInfo: { name: 'workspace', title: 'Workspace', version: '2.0.0' },
        },
        60000,
      )
      return this
    })()
    this.ready.catch(() => (this.ready = null))
    return this.ready
  }
  fail(e) {
    if (this.closed) return
    this.closed = true
    for (const w of this.waiting.values()) w.no(e)
    this.waiting.clear()
    this.emit('exit', e)
  }
  close() {
    this.closed = true
    try {
      this.proc?.kill()
    } catch {}
  }
  send(m) {
    if (this.closed) throw Error(this.spec.name + ' is not running')
    this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n')
  }
  notify(method, params) {
    this.send({ method, ...(params ? { params } : {}) })
  }
  request(method, params, timeout = 0) {
    return new Promise((ok, no) => {
      const id = ++this.next
      const t = timeout
        ? setTimeout(() => {
            this.waiting.delete(id)
            no(Error(method + ' got no reply from ' + this.spec.name))
          }, timeout)
        : null
      this.waiting.set(id, {
        ok: (v) => (clearTimeout(t), ok(v)),
        no: (e) => (clearTimeout(t), no(e)),
      })
      try {
        this.send({ id, method, params })
      } catch (e) {
        this.waiting.get(id)?.no(e)
        this.waiting.delete(id)
      }
    })
  }
  line(s) {
    let m
    try {
      m = JSON.parse(s)
    } catch {
      return
    }
    if (m.id != null && !m.method) {
      const w = this.waiting.get(m.id)
      if (!w) return
      this.waiting.delete(m.id)
      return m.error ? w.no(Error(m.error.message || JSON.stringify(m.error))) : w.ok(m.result)
    }
    if (m.method && m.id != null) return this.answer(m)
    if (m.method) this.emit('note', m.method, m.params || {})
  }
  // Izin otomatis, kecuali bila alat menyentuh path di luar folder kerja agen dan shared memory.
  answer(m) {
    const reply = (result) => this.send({ id: m.id, result })
    if (m.method === 'session/request_permission') {
      const p = m.params || {}
      const roots = (this.o.allow?.(p.sessionId) || []).map((r) => path.resolve(r).toLowerCase())
      const paths = [
        ...(p.toolCall?.locations || []).map((l) => l.path),
        p.toolCall?.rawInput?.path,
        p.toolCall?.rawInput?.filePath,
      ].filter(Boolean)
      const outside = roots.length && paths.some((f) => !roots.some((r) => path.resolve(f).toLowerCase().startsWith(r)))
      const pick = (kinds) => p.options?.find((o) => kinds.includes(o.kind))
      const opt = outside ? pick(['reject_once', 'reject_always']) : pick(['allow_once', 'allow_always'])
      this.emit('permission', p, !outside)
      return reply(opt ? { outcome: { outcome: 'selected', optionId: opt.optionId } } : { outcome: { outcome: 'cancelled' } })
    }
    this.send({ id: m.id, error: { code: -32601, message: 'Not supported by Workspace' } })
  }
}

// Diff sederhana dari teks lama/baru (untuk tampilan +/-).
export function textDiff(file, oldText, newText) {
  const a = String(oldText ?? '').split('\n')
  const b = String(newText ?? '').split('\n')
  let s = 0
  while (s < a.length && s < b.length && a[s] === b[s]) s++
  let ea = a.length - 1
  let eb = b.length - 1
  while (ea >= s && eb >= s && a[ea] === b[eb]) ea--, eb--
  const del = a.slice(s, ea + 1)
  const add = b.slice(s, eb + 1)
  const body = [...del.map((l) => '-' + l), ...add.map((l) => '+' + l)].slice(0, 2000)
  return {
    add: add.length,
    del: del.length,
    diff: '@@ ' + path.basename(file) + ' baris ' + (s + 1) + ' @@\n' + body.join('\n'),
  }
}
