// Registri harness: Codex (app-server), harness ACP (OpenCode, Gemini, Qwen, Claude Code ACP),
// dan perintah CLI yang bisa dijalankan di kartu terminal.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync, execFile } from 'node:child_process'
import { cli as codexCli } from './providers.mjs'

const found = new Map()

// Mencari program di PATH. Shim npm (.cmd) diurai agar exe aslinya bisa dijalankan langsung.
// Claude Code CLI yang ikut terpasang bersama aplikasi Claude desktop (versi terbaru).
function bundledClaude() {
  try {
    const base = path.join(process.env.LOCALAPPDATA || '', 'Claude-Data')
    const hits = []
    for (const a of fs.readdirSync(base)) {
      const cc = path.join(base, a, 'claude-code')
      if (!fs.existsSync(cc)) continue
      for (const v of fs.readdirSync(cc, { withFileTypes: true }).filter((x) => x.isDirectory()).map((x) => x.name))
        for (const h of fs.readdirSync(path.join(cc, v))) {
          const f = path.join(cc, v, h, 'claude.exe')
          if (fs.existsSync(f)) hits.push({ f, t: fs.statSync(f).mtimeMs })
        }
    }
    return hits.sort((x, y) => y.t - x.t)[0]?.f || null
  } catch {
    return null
  }
}
export function resolve(cmd) {
  if (found.has(cmd)) return found.get(cmd)
  let out = null
  try {
    if (path.isAbsolute(cmd) && fs.existsSync(cmd)) out = { file: cmd, pre: [] }
    else {
      const list = execFileSync(process.platform === 'win32' ? 'where.exe' : 'which', [cmd], {
        encoding: 'utf8',
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 5000,
      })
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean)
      const exe = list.find((f) => /\.exe$/i.test(f))
      const shim = list.find((f) => /\.cmd$/i.test(f))
      if (exe) out = { file: exe, pre: [] }
      else if (shim) {
        const text = fs.readFileSync(shim, 'utf8')
        const m = text.match(/"%dp0%\\([^"]+\.exe)"/i)
        const js = text.match(/"%dp0%\\([^"]+\.(?:c|m)?js)"/i)
        if (m) out = { file: path.join(path.dirname(shim), m[1]), pre: [] }
        else if (js) out = { file: process.execPath, pre: [path.join(path.dirname(shim), js[1])] }
        else out = { file: process.env.ComSpec || 'cmd.exe', pre: ['/d', '/s', '/c', shim] }
      } else if (list[0]) out = { file: list[0], pre: [] }
    }
  } catch {}
  if (!out && cmd === 'claude') {
    const f = bundledClaude()
    if (f) out = { file: f, pre: [] }
  }
  if (out && !fs.existsSync(out.file) && !/cmd\.exe$/i.test(out.file)) out = null
  found.set(cmd, out)
  return out
}

// Harness agen terstruktur. kind 'codex' memakai app-server; 'acp' memakai Agent Client Protocol.
const ACP = [
  { id: 'opencode', name: 'OpenCode', cmd: 'opencode', args: ['acp'], tui: [] },
  { id: 'gemini', name: 'Gemini CLI', cmd: 'gemini', args: ['--experimental-acp'], tui: [] },
  { id: 'qwen', name: 'Qwen Code', cmd: 'qwen', args: ['--experimental-acp'], tui: [] },
  { id: 'claude', name: 'Claude Code', cmd: 'claude-code-acp', args: [], tuiCmd: 'claude', tui: [] },
]

export function harnesses() {
  const list = [{ id: 'codex', name: 'Codex', kind: 'codex', ok: !!codexCli }]
  for (const h of ACP) {
    const r = resolve(h.cmd)
    if (r) list.push({ id: h.id, name: h.name, kind: 'acp', ok: true })
  }
  return list
}
export function acpSpec(id) {
  const h = ACP.find((x) => x.id === id)
  if (!h) return null
  const r = resolve(h.cmd)
  return r && { ...h, file: r.file, args: [...r.pre, ...h.args] }
}

// Pilihan kartu terminal: shell + CLI agen yang terpasang.
export function terminals() {
  const win = process.platform === 'win32'
  const list = [
    win
      ? { id: 'powershell', name: 'PowerShell', cmd: 'powershell.exe', args: ['-NoLogo'], brand: 'shell' }
      : { id: 'shell', name: 'Shell', cmd: process.env.SHELL || 'bash', args: [], brand: 'shell' },
  ]
  if (win) {
    if (resolve('pwsh')) list.push({ id: 'pwsh', name: 'PowerShell 7', cmd: 'pwsh', args: ['-NoLogo'], brand: 'shell' })
    list.push({ id: 'cmd', name: 'Command Prompt', cmd: 'cmd.exe', args: [], brand: 'shell' })
    if (resolve('wsl')) list.push({ id: 'wsl', name: 'WSL', cmd: 'wsl.exe', args: [], brand: 'shell' })
  }
  if (codexCli) list.push({ id: 'codex', name: 'Codex', cmd: codexCli, args: [], agent: true, brand: 'codex' })
  for (const [id, name, cmd] of [
    ['claude', 'Claude Code', 'claude'],
    ['opencode', 'OpenCode', 'opencode'],
    ['gemini', 'Gemini CLI', 'gemini'],
    ['qwen', 'Qwen Code', 'qwen'],
    ['grok', 'Grok CLI', 'grok'],
    ['aider', 'Aider', 'aider'],
    ['crush', 'Crush', 'crush'],
    ['amp', 'Amp', 'amp'],
    ['cursor', 'Cursor Agent', 'cursor-agent'],
  ])
    if (resolve(cmd)) list.push({ id, name, cmd, args: [], agent: true, brand: id })
  return list
}

// Daftar model OpenCode (opencode models). Dibaca di latar belakang; cache 10 menit.
let modelCache = { at: 0, list: [], busy: null }
export function opencodeModels(changed = () => {}) {
  const r = resolve('opencode')
  if (r && !modelCache.busy && Date.now() - modelCache.at > 600000) {
    modelCache.busy = new Promise((ok) =>
      execFile(r.file, [...r.pre, 'models'], { encoding: 'utf8', windowsHide: true, timeout: 90000, maxBuffer: 8 << 20 }, (e, out) => {
        const list = String(out || '')
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter((s) => /^[\w.-]+\/\S+$/.test(s))
        modelCache = { at: Date.now() - (list.length ? 0 : 540000), list: list.length ? list : modelCache.list, busy: null }
        changed()
        ok()
      }),
    )
  }
  return modelCache.list
}
// Menunggu daftar model OpenCode (maks. 90 detik pada pemuatan pertama).
export async function opencodeModelsReady(changed) {
  const list = opencodeModels(changed)
  if (list.length || !modelCache.busy) return list
  await modelCache.busy
  return modelCache.list
}
