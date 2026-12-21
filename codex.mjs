// Klien JSON-RPC untuk `codex app-server` (protokol yang dipakai GUI Codex).
// Satu proses per akun; banyak thread (agen) bisa berjalan paralel di dalamnya.
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { EventEmitter } from 'node:events'
import { cli, config, profileEnv } from './providers.mjs'

export class CodexServer extends EventEmitter {
  constructor(name) {
    super()
    this.name = name
    this.next = 0
    this.waiting = new Map()
    this.ready = null
    this.closed = false
  }
  start() {
    if (this.ready) return this.ready
    this.ready = (async () => {
      const env = profileEnv(this.name)
      for (const k of ['GITHUB_TOKEN', 'GH_TOKEN', 'ASTRA_KEY', 'ASTRA_BACKUP_KEY'])
        delete env[k]
      // A standalone server has its own Windows process identity.
      delete env.CODEX_WINDOWS_REGISTERED_CORE
      delete env.CODEX_WINDOWS_SANDBOX_PACKAGE_FAMILY
      const p = (this.proc = spawn(cli, [...config(this.name), 'app-server'], {
        env,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      }))
      let tail = ''
      p.stderr.on('data', (s) => (tail = (tail + s).slice(-3000)))
      p.stdin.on('error', () => {})
      p.on('error', (e) => this.fail(e))
      p.on('close', () =>
        this.fail(Error('Codex app-server @' + this.name + ' stopped. ' + tail.slice(-300))),
      )
      createInterface({ input: p.stdout }).on('line', (s) => this.line(s))
      await this.request('initialize', {
        clientInfo: { name: 'workspace', title: 'Workspace', version: '2.0.0' },
      })
      this.notify('initialized')
      await this.sandbox()
      return this
    })()
    this.ready.catch(() => (this.ready = null))
    return this.ready
  }
  // Sandbox Windows Codex: siapkan sekali (mode tanpa admin) agar agen bisa menulis.
  async sandbox() {
    if (process.platform !== 'win32') return
    try {
      const r = await this.request('windowsSandbox/readiness', {}, 15000)
      if (r?.status === 'ready') return
      const done = new Promise((ok) => {
        const on = (m, p) => {
          if (m === 'windowsSandbox/setupCompleted') {
            this.off('note', on)
            ok(p)
          }
        }
        this.on('note', on)
        setTimeout(() => ok(null), 120000)
      })
      await this.request('windowsSandbox/setupStart', { mode: 'unelevated' })
      await done
    } catch {}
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
    if (this.closed) throw Error('Codex app-server @' + this.name + ' is not running')
    this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n')
  }
  notify(method, params) {
    this.send({ method, ...(params ? { params } : {}) })
  }
  request(method, params, timeout = 120000) {
    return new Promise((ok, no) => {
      const id = ++this.next
      const t = setTimeout(() => {
        this.waiting.delete(id)
        no(Error(method + ' got no reply from Codex'))
      }, timeout)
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
      return m.error
        ? w.no(Error(m.error.message || JSON.stringify(m.error)))
        : w.ok(m.result)
    }
    if (m.method && m.id != null) return this.answer(m)
    if (m.method) this.emit('note', m.method, m.params || {})
  }
  // Permintaan dari server. Agen bekerja otomatis di sandbox, jadi izin disetujui.
  answer(m) {
    const reply = (result) => this.send({ id: m.id, result })
    switch (m.method) {
      case 'item/commandExecution/requestApproval':
      case 'item/fileChange/requestApproval':
        return reply({ decision: 'accept' })
      case 'execCommandApproval':
      case 'applyPatchApproval':
        return reply({ decision: 'approved' })
      default:
        this.send({
          id: m.id,
          error: { code: -32601, message: 'Not supported by Workspace' },
        })
    }
  }
}

// Mengelompokkan kesalahan Codex: quota | model | other.
export function classify(text = '') {
  if (/not supported|unsupported model|model .*not (found|available)/i.test(text))
    return 'model'
  if (/rate.limit|usage.limit|429|quota|out of codex messages/i.test(text))
    return 'quota'
  return 'other'
}
