import { memoryCall } from './memory-bridge.mjs'
import { modelList, route, supports } from './orchestration.mjs'
// Server lokal Workspace: antarmuka web + tim agen Codex (lihat team.mjs).
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawn, execFile } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { Store } from './store.mjs'
import { login, account } from './runtime.mjs'
import { rootOf, git, assert } from './workspace.mjs'
import { cli, profileEnv, config } from './providers.mjs'
import { ghBin } from './release.mjs'
import { models, skills, efforts, options } from './catalog.mjs'
import { CodexServer } from './codex.mjs'
import { Team, workerRoles } from './team.mjs'
import { AcpServer } from './acp.mjs'
import { harnesses, acpSpec, terminals, resolve, opencodeModels, opencodeModelsReady } from './harness.mjs'

// node-pty dimuat saat dibutuhkan (modul native).
let ptyModule = null
async function loadPty() {
  ptyModule ||= await import('@lydell/node-pty')
  return ptyModule
}
const winQuote = (a) => (/[\s"]/.test(a) ? '"' + a.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') + '"' : a)

const here = path.dirname(fileURLToPath(import.meta.url))
const validProfile = (n) => typeof n === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(n)
function text(s, max = 20000) {
  assert(typeof s === 'string' && s.trim() && s.length <= max, 'Input is empty or too long')
  return s.trim()
}
const promptDir = () =>
  new Promise((ok, fail) => {
    const p = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-STA',
        '-Command',
        `$ErrorActionPreference = 'Stop'
        [Console]::OutputEncoding = [Text.Encoding]::UTF8
        Add-Type -AssemblyName System.Windows.Forms
        $owner = New-Object System.Windows.Forms.Form
        $d = New-Object System.Windows.Forms.FolderBrowserDialog
        try {
          $owner.ShowInTaskbar = $false
          $owner.FormBorderStyle = 'None'
          $owner.Opacity = 0
          $owner.StartPosition = 'Manual'
          $screen = [Windows.Forms.Screen]::FromPoint([Windows.Forms.Cursor]::Position).WorkingArea
          $owner.SetBounds($screen.Left + $screen.Width / 2, $screen.Top + $screen.Height / 2, 1, 1)
          $owner.TopMost = $true
          $owner.Show()
          $owner.Activate()
          $d.Description = 'Choose a Git repository for Workspace'
          if ($d.ShowDialog($owner) -eq 'OK') { [Console]::Write($d.SelectedPath) }
        } finally {
          $d.Dispose()
          $owner.Dispose()
        }`,
      ],
      { windowsHide: true },
    )
    let out = ''
    p.stdout.setEncoding('utf8').on('data', (s) => (out += s))
    p.on('error', fail)
    p.on('close', (c) => (c ? fail(Error('Enter the folder path manually')) : ok(out)))
  })

// Status login Claude Code untuk satu folder config (env berisi CLAUDE_CONFIG_DIR bila bukan default).
export function probeClaude(env) {
  const bin = resolve('claude')
  if (!bin) return Promise.resolve(null)
  return new Promise((ok) =>
    execFile(bin.file, [...bin.pre, 'auth', 'status', '--json'], { env, windowsHide: true, timeout: 20000 }, (_e, out) => {
      try {
        const j = JSON.parse(out)
        const pickStr = (...v) => v.find((x) => typeof x === 'string' && x) || ''
        ok({
          ok: !!j.loggedIn,
          email: pickStr(j.email, j.emailAddress, j.account?.email, j.oauthAccount?.emailAddress),
          plan: pickStr(j.subscriptionType, j.plan, j.authMethod !== 'none' ? j.authMethod : ''),
        })
      } catch {
        ok({ ok: false })
      }
    }),
  )
}
// Login Claude Code di jendela konsol sendiri (interaktif), selesai saat jendela ditutup.
export function loginClaude(env) {
  const bin = resolve('claude')
  if (!bin) {
    const p = new (class extends EventEmitter {})()
    setTimeout(() => (p.emit('error', Error('not found')), p.emit('close', 1)))
    return p
  }
  if (process.platform !== 'win32') return spawn(bin.file, [...bin.pre, 'auth', 'login'], { env, stdio: 'inherit' })
  return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/c', 'start', '"Claude sign-in"', '/wait', '"' + bin.file + '"', ...bin.pre.map((x) => '"' + x + '"'), 'auth', 'login'], {
    env,
    windowsHide: true,
    windowsVerbatimArguments: true,
    stdio: 'ignore',
  })
}

export function terminalPermissions(id, enabled) {
  if (id === 'codex') {
    const tools = ['roster','search','inbox','send','remember','checkpoint','reserve','acknowledge']
    return ['-s', 'workspace-write', '-a', enabled ? 'never' : 'on-request',
      ...(enabled ? tools.flatMap(name => ['-c', 'mcp_servers.workspace_memory.tools.' + name + '.approval_mode="approve"']) : [])]
  }
  if (id === 'opencode') return enabled ? ['--auto'] : []
  if (id === 'claude') return enabled
    ? ['--permission-mode', 'dontAsk', '--allowedTools', 'Read', 'Edit', 'Write', 'Glob', 'Grep', 'mcp__workspace_memory']
    : ['--permission-mode', 'acceptEdits']
  return []
}

export function buildDesktop({
  home = path.join(process.env.LOCALAPPDATA || os.homedir(), 'Astra'),
  connected = login,
  discoverModels = connected === login ? modelList : null,
  probe = account,
  connect = (name) => new CodexServer(name),
  acpConnect = (id, o) => {
    const spec = acpSpec(id)
    if (!spec) throw Error('Harness ' + id + ' is not installed')
    return new AcpServer(spec, o)
  },
  spawnPty = null,
  harnessList = harnesses,
  terminalList = terminals,
  ttyWait = null,
  // Akun Claude Code: status dan login per folder config (CLAUDE_CONFIG_DIR). Bisa diganti di tes.
  claudeProbe = probeClaude,
  claudeLogin = loginClaude,
  initial = '',
  openBrowser = false,
  onOpenWindow = null,
  disconnectGrace = 2000,
  // Penyesuaian shared memory (read/append/write) dan ritme pengawasan koordinator.
  memory = null,
  superviseEvery,
  superviseQuiet,
  maxSuperviseRounds,
  maxStalledRounds,
} = {}) {
  fs.mkdirSync(home, { recursive: true })
  const dbDir = path.join(home, 'factory'),
    recentFile = path.join(home, 'desktop-projects.json'),
    namesFile = path.join(home, 'profile-names.json'),
    usageFile = path.join(home, 'usage.json')
  const load = (f, fallback = {}) => {
    try {
      const v = JSON.parse(fs.readFileSync(f, 'utf8'))
      return v && typeof v === 'object' ? v : fallback
    } catch {
      return fallback
    }
  }
  let recent = (Array.isArray(load(recentFile, [])) ? load(recentFile, []) : []).filter(
    (p) => typeof p === 'string',
  )
  const labels = load(namesFile),
    usage = load(usageFile),
    limits = {},
    probing = new Set(),
    servers = new Map(),
    acps = new Map(),
    clients = new Set(),
    token = randomUUID()
  let repo = '',
    store,
    team,
    error = '',
    auth = '',
    loginChild,
    origin = '',
    profiles = {},
    claude = {},
    lastActivity = Date.now(),
    poller,
    notice,
    pushTimer
  const byProfile = Object.create(null)
  let checking = Promise.resolve()
  let generation = 0
  const readiness = a => route(a, { ...catalog, accounts: usable, byProfile, claude, pty: !!spawnPty })
  const catalog = { models: models(), skills: skills(), harnesses: harnessList(), terminals: terminalList() }
  const reload = () => {
    catalog.models = models()
    catalog.skills = skills(repo)
    catalog.harnesses = harnessList()
    catalog.terminals = terminalList()
  }
  let ptyReady = null
  if (!spawnPty)
    ptyReady = loadPty()
      .then((m) => (spawnPty = m.spawn))
      .catch(() => {})

  // ---------- akun, token, limit ----------
  const day = (t = Date.now()) => new Date(t).toLocaleDateString('sv-SE')
  function record(name, u) {
    if (!name || name.startsWith('@')) return
    const d = ((usage[name] ??= {})[day()] ??= { input: 0, output: 0, cached: 0, calls: 0 })
    d.input += u.input_tokens || 0
    d.output += u.output_tokens || 0
    d.cached += u.cached_input_tokens || 0
    d.calls++
    const keep = day(Date.now() - 90 * 864e5)
    for (const k of Object.keys(usage[name])) if (k < keep) delete usage[name][k]
    clearTimeout(record.t)
    record.t = setTimeout(() => {
      try {
        fs.writeFileSync(usageFile, JSON.stringify(usage))
      } catch {}
      check(name)
    }, 1500)
  }
  function summary() {
    const today = day(),
      week = day(Date.now() - 6 * 864e5),
      out = {}
    for (const [n, days] of Object.entries(usage)) {
      const sum = (fn) =>
        Object.entries(days)
          .filter(([k]) => fn(k))
          .reduce(
            (a, [, v]) => ({
              input: a.input + v.input,
              output: a.output + v.output,
              cached: a.cached + v.cached,
              calls: a.calls + v.calls,
            }),
            { input: 0, output: 0, cached: 0, calls: 0 },
          )
      out[n] = { today: sum((k) => k === today), week: sum((k) => k >= week), total: sum(() => true) }
    }
    return out
  }
  async function check(name, force = false) {
    if (!profiles[name] || probing.has(name)) return
    if (!force && Date.now() - (limits[name]?.at || 0) < 20000) return
    probing.add(name)
    push()
    try {
      const v = await probe(name)
      if (v) limits[name] = v
    } catch {
    } finally {
      probing.delete(name)
      push()
    }
  }
  const checkAll = (force) => {
    for (const n of Object.keys(profiles)) check(n, force)
  }
  // Akun yang sudah login; akun yang kuotanya masih ada didahulukan.
  function usable(first = []) {
    const ok = Object.keys(profiles).filter((n) => profiles[n])
    const tired = ok.filter((n) => limits[n]?.reached)
    return {
      order: [
        ...new Set([
          ...first.filter((n) => profiles[n] && !tired.includes(n)),
          ...ok.filter((n) => !tired.includes(n)),
          ...first.filter((n) => tired.includes(n)),
          ...tired,
        ]),
      ],
      tired,
    }
  }
  async function server(name) {
    let s = servers.get(name)
    if (!s || s.closed) {
      s = connect(name)
      servers.set(name, s)
      s.on?.('exit', () => {
        if (servers.get(name) === s) servers.delete(name)
      })
    }
    try {
      return await s.start()
    } catch (e) {
      servers.delete(name)
      throw e
    }
  }
  async function acp(id) {
    let s = acps.get(id)
    if (!s || s.closed) {
      s = acpConnect(id, {
        // Folder yang boleh disentuh sesi: worktree masing-masing agen + shared memory.
        allow: (sid) => {
          const a = team?.acpLive.get(sid)
          if (!a) return []
          return [team.treeOf(a), team.memDir]
        },
      })
      acps.set(id, s)
      s.on?.('exit', () => {
        if (acps.get(id) === s) acps.delete(id)
      })
    }
    try {
      return await s.start()
    } catch (e) {
      acps.delete(id)
      throw e
    }
  }
  // Perintah untuk kartu terminal: preset CLI + instruksi tim + shared memory.
  function terminalSpec(a, ctx) {
    const env = { ...process.env, WORKSPACE_MEMORY: ctx.memFile, WORKSPACE_AGENT: a.name, WORKSPACE_INSTRUCTIONS: ctx.instructions }
    for (const k of ['GITHUB_TOKEN', 'GH_TOKEN', 'ASTRA_KEY', 'ASTRA_BACKUP_KEY']) delete env[k]
    env.TERM = 'xterm-256color'
    env.COLORTERM = 'truecolor'
    const preset = catalog.terminals.find((t) => t.id === a.harness)
    if (!preset || a.harness === 'custom') {
      const cmd = String(a.command || '').trim()
      assert(cmd, 'Enter a command for the custom terminal')
      return process.platform === 'win32'
        ? { file: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/k', cmd], env, title: cmd }
        : { file: process.env.SHELL || 'bash', args: ['-lc', cmd], env, title: cmd }
    }
    let file = preset.cmd
    let args = [...preset.args]
    if (preset.id === 'codex') {
      const prof = a.profile && profiles[a.profile] ? a.profile : 'default'
      Object.assign(env, profileEnv(prof))
      args = [
        ...config(prof),
        '-c', 'mcp_servers.workspace_memory.command=' + JSON.stringify(ctx.memory.command),
        '-c', 'mcp_servers.workspace_memory.args=' + JSON.stringify(ctx.memory.args),
        '-c', 'developer_instructions=' + JSON.stringify(ctx.text + '\nShared memory: ' + ctx.memFile),
        '-c', 'sandbox_workspace_write.writable_roots=' + JSON.stringify([ctx.memDir]),
        ...(process.platform === 'win32' ? ['-c', 'windows.sandbox="unelevated"'] : []),
        // Mode "Auto" Codex: tulis di worktree (sandbox), tanya bila perlu keluar sandbox.
        // Percayai worktree kartu ini (hanya untuk sesi ini, tidak ditulis ke config.toml) agar tidak muncul dialog Trust.
        ...(ctx.cwd && !/['\n]/.test(ctx.cwd) ? ['-c', "projects={ '" + ctx.cwd.toLowerCase() + "' = { trust_level = \"trusted\" } }"] : []),
        ...terminalPermissions(preset.id, ctx.autoAuthorize),
        ...(a.model ? ['-m', a.model] : []),
        ...(a.effort ? ['-c', 'model_reasoning_effort=' + JSON.stringify(a.effort)] : []),
      ]
    } else if (preset.id === 'opencode') {
      env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ mcp:{workspace_memory:{type:'local',command:[ctx.memory.command,...ctx.memory.args]}}, instructions: [ctx.instructions], ...(a.model ? { model: a.model } : {}) })
      args = terminalPermissions(preset.id, ctx.autoAuthorize)
    } else if (preset.id === 'claude') {
      if (/^claude:/.test(a.profile || '') && claude[a.profile.slice(7)]) Object.assign(env, claudeEnv(a.profile.slice(7)))
      args = [
        '--mcp-config', JSON.stringify({mcpServers:{workspace_memory:ctx.memory}}),
        '--append-system-prompt', ctx.text + '\nShared memory: ' + ctx.memFile,
        '--add-dir', ctx.memDir,
        ...terminalPermissions(preset.id, ctx.autoAuthorize),
        ...(a.model ? ['--model', a.model] : []),
      ]
    }
    if (preset.id === 'codex') {
      delete env.CODEX_WINDOWS_REGISTERED_CORE
      delete env.CODEX_WINDOWS_SANDBOX_PACKAGE_FAMILY
    }
    const r = resolve(file)
    assert(r, preset.name + ' was not found on PATH')
    file = r.file
    args = [...r.pre, ...args]
    // cmd.exe tidak menerima argumen ber-kutip dari node-pty secara aman; gabungkan sendiri.
    if (/cmd\.exe$/i.test(file) && r.pre.length) args = [...r.pre.slice(0, 3), [r.pre[3], ...args.slice(r.pre.length)].map(winQuote).join(' ')]
    return { file, args, env, title: preset.name }
  }
  // Share the existing event stream so idle terminals consume no extra connections.
  function ptyOut(id, data, reset = false, recipients = clients) {
    const frame = 'event: terminal\ndata: ' + JSON.stringify({ repo, id, data, reset }) + '\n\n'
    for (const c of recipients) if (!c.destroyed && !c.writableEnded) c.write(frame)
  }
  function say(msg, ms = 6000) {
    auth = msg
    clearTimeout(notice)
    if (ms)
      notice = setTimeout(() => {
        if (auth === msg) {
          auth = ''
          push()
        }
      }, ms)
    push()
  }

  // ---------- akun Claude ----------
  const claudeHome = path.join(home, 'claude-profiles')
  function claudeEnv(name) {
    const env = { ...process.env }
    if (name !== 'default') {
      assert(validProfile(name), 'Invalid account ID')
      env.CLAUDE_CONFIG_DIR = path.join(claudeHome, name)
      fs.mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true })
    }
    return env
  }
  function claudeNames() {
    return [
      'default',
      ...(fs.existsSync(claudeHome)
        ? fs
            .readdirSync(claudeHome, { withFileTypes: true })
            .filter((x) => x.isDirectory() && validProfile(x.name))
            .map((x) => x.name)
        : []),
    ]
  }
  async function claudeCheck() {
    const names = claudeNames()
    const next = {}
    await Promise.all(
      names.map(async (n) => {
        try {
          next[n] = (await claudeProbe(claudeEnv(n))) || { ok: false }
        } catch {
          next[n] = { ok: false }
        }
      }),
    )
    claude = next
    push()
  }
  function authenticateClaude(name) {
    assert(!loginChild, 'Another sign-in is in progress')
    assert(validProfile(name) && !claude[name]?.ok, 'Invalid account ID, or it is already signed in')
    const p = claudeLogin(claudeEnv(name))
    loginChild = p
    claude[name] ||= { ok: false }
    say('Finish signing in to Claude (' + name + ') in the console window and your browser.', 0)
    p.on('error', () => say('Claude Code CLI not found', 10000))
    p.on('close', async () => {
      loginChild = null
      await claudeCheck()
      if (claude[name]?.ok) say('Signed in to Claude (' + name + ')')
      else say('Claude sign-in did not complete. Try again.', 12000)
    })
  }

  // ---------- state ----------
  function state() {
    return {
      repo,
      recent,
      profiles,
      claude,
      labels,
      limits,
      probing: [...probing],
      usage: summary(),
      auth,
      error,
      roles: workerRoles,
      harnesses: catalog.harnesses,
      terminals: catalog.terminals.map(({ id, name, agent, brand }) => ({ id, name, agent: !!agent, brand })),
      pty: !!spawnPty,
      models: catalog.models,
      byProfile,
      efforts,
      skills: catalog.skills.map(({ file, ...s }) => s),
      team: team?.view() || null,
      branch: repo ? branchName() : '',
    }
  }
  function branchName() {
    try {
      return git(repo, 'rev-parse', '--abbrev-ref', 'HEAD')
    } catch {
      return ''
    }
  }
  function push() {
    if (!clients.size || pushTimer) return
    pushTimer = setTimeout(() => {
      pushTimer = null
      const s = 'data: ' + JSON.stringify(state()) + '\n\n'
      for (const c of clients) if (!c.destroyed) c.write(s)
    }, 80)
  }
  function refresh() {
    const p = path.join(home, 'profiles')
    const names = [
      'default',
      ...(fs.existsSync(p)
        ? fs
            .readdirSync(p, { withFileTypes: true })
            .filter((x) => x.isDirectory() && validProfile(x.name))
            .map((x) => x.name)
        : []),
    ]
    profiles = {}
    for (const n of names) {
      try {
        profiles[n] = connected(n)
      } catch {
        profiles[n] = false
      }
    }
    push()
    const current = ++generation
    checking = Promise.all([claudeCheck(), ...names.map(n => check(n)), ...names.map(async n => {
      if (!profiles[n]) { delete byProfile[n]; return }
      if (!discoverModels) return
      try {
        const list = await discoverModels(await server(n))
        if (current === generation) byProfile[n] = list
      } catch {
        if (current === generation) delete byProfile[n]
      }
    })]).then(push)
  }
  const busy = () => !!team && (team.board.running || team.agents.some((a) => a.busy))
  let disconnectTimer, shuttingDown = false
  function showWindow() {
    clearTimeout(disconnectTimer)
    lastActivity = Date.now()
    const url = origin + '/#' + token
    if (onOpenWindow) return onOpenWindow(url)
    const edge = ['ProgramFiles(x86)', 'ProgramFiles', 'LOCALAPPDATA']
      .map((k) => path.join(process.env[k] || '.', 'Microsoft', 'Edge', 'Application', 'msedge.exe'))
      .find((p) => fs.existsSync(p))
    const child = spawn(edge || 'explorer.exe', edge ? ['--app=' + url, '--start-maximized'] : [url], {
      stdio: 'ignore',
      detached: true,
      windowsHide: false,
    })
    child.on('error', () => console.log('Open in a local browser:', url))
    child.unref()
  }
  function project(name) {
    const dir = rootOf(name)
    if (dir === repo || (process.platform === 'win32' && dir.toLowerCase() === repo.toLowerCase())) return
    assert(!busy(), 'Stop the agents that are working first.')
    git(dir, 'rev-parse', '--verify', 'HEAD')
    let s
    try {
      s = new Store(dir, dbDir)
    } catch (e) {
      if (e.requestWindow?.()) return { reopened: true }
      throw e
    }
    try {
      team?.close()
      store?.close()
    } catch (e) {
      s.close()
      throw e
    }
    store = s
    repo = dir
    try {
      team = new Team({
        repo,
        home,
        server,
        acp,
        terminal: terminalSpec,
        spawnPty: (...x) => spawnPty(...x),
        output: (id, data, reset) => { if (repo === dir) ptyOut(id, data, reset) },
        ttyWait,
        clis: () => catalog.terminals.filter((t) => t.agent),
        accounts: usable,
        readiness,
        supportsModel: (n, a) => supports(byProfile[n], a),
        usage: record,
        changed: push,
        memoryStore: memory,
        superviseEvery,
        superviseQuiet,
        maxSuperviseRounds,
        maxStalledRounds,
      })
      if (openBrowser) store.acceptWindows(showWindow)
    } catch (e) {
      store.close()
      store = team = null
      repo = ''
      throw e
    }
    error = ''
    recent = [repo, ...recent.filter((x) => x !== repo)].slice(0, 12)
    fs.writeFileSync(recentFile, JSON.stringify(recent))
    reload()
    if (catalog.harnesses.some((h) => h.id === 'opencode')) opencodeModels(() => {})
    push()
  }
  function authenticate(name) {
    assert(!loginChild, 'Another sign-in is in progress')
    const gh = name === '@github'
    if (!gh) assert(validProfile(name) && !profiles[name], 'Invalid account ID, or it is already signed in')
    const p = spawn(
      gh ? ghBin : cli,
      gh
        ? ['auth', 'login', '--hostname', 'github.com', '--web', '--git-protocol', 'https', '--skip-ssh-key']
        : [...config(name), 'login'],
      {
        env: gh ? process.env : profileEnv(name),
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 240000,
      },
    )
    loginChild = p
    say('Finish signing in to ' + name + ' in your browser.', 0)
    for (const stream of [p.stderr, p.stdout])
      stream.on('data', (buf) => {
        if (!gh) return
        const code = buf.toString().match(/\b[A-Z0-9]{4}-[A-Z0-9]{4}\b/)
        if (code) say('GitHub device code for github.com/login/device · ' + code[0], 0)
      })
    p.on('error', () => say('Sign-in program not found', 10000))
    p.on('close', (code) => {
      loginChild = null
      if (code === 0) say('Signed in to ' + name)
      else say('Sign-in did not complete. Check your browser or try again.', 12000)
      refresh()
      if (code === 0 && !gh) check(name, true)
    })
  }

  // ---------- aksi dari antarmuka ----------
  async function action(a) {
    lastActivity = Date.now()
    switch (a.op) {
      case 'browse':
        return { path: await promptDir() }
      case 'project':
        return project(text(a.path, 1000))
      case 'refresh':
        reload()
        return void refresh()
      case 'login':
        if (/^claude:/.test(String(a.name))) return void authenticateClaude(String(a.name).slice(7))
        return void authenticate(a.name)
      case 'dismiss':
        auth = ''
        error = ''
        return void push()
      case 'limits':
        claudeCheck()
        return void checkAll(true)
      case 'rename': {
        const cl = /^claude:/.test(String(a.name))
        assert(cl ? Object.hasOwn(claude, String(a.name).slice(7)) : Object.hasOwn(profiles, a.name), 'Account not found')
        const label = String(a.label || '').trim()
        assert(label.length <= 40, 'Name can be at most 40 characters')
        if (label && label !== a.name) labels[a.name] = label
        else delete labels[a.name]
        fs.writeFileSync(namesFile, JSON.stringify(labels))
        return void push()
      }
      case 'quit':
        assert(!busy(), 'Stop the agents that are working first.')
        setTimeout(shutdown, 200)
        return
    }
    assert(repo && team, 'Open a Git folder first')
    if (a.repo !== repo) throw Error('The project changed. Reload the page.')
    switch (a.op) {
      case 'agent': {
        const claudeCard = a.harness === 'claude' || (a.id && team.agents.find((x) => x.id === a.id)?.harness === 'claude' && !a.harness)
        const claudeProf = claudeCard ? String(a.profile || '') : ''
        if (claudeProf) assert(/^claude:/.test(claudeProf) && Object.hasOwn(claude, claudeProf.slice(7)), 'Account not available: ' + claudeProf)
        const pick = options(
          { model: a.model, effort: a.effort, skill: a.skill, profile: claudeCard ? '' : a.profile },
          repo,
          profiles,
        )
        const existing = a.id && team.agents.find((x) => x.id === a.id)
        assert(!existing?.busy, 'Wait for the active task before changing this card')
        if (existing && team.ptys.has(existing.id))
          assert(existing.harness === a.harness && (existing.model || '') === (pick.model || '') && (existing.profile || '') === (claudeProf || pick.profile || '') && (existing.effort || '') === (pick.effort || ''), 'Stop the terminal before switching its configuration')
        const kind = existing ? existing.kind : a.kind === 'terminal' ? 'terminal' : 'agent'
        if (!a.id && kind === 'agent') assert(workerRoles.includes(a.role), 'Role not available')
        const harness = String(a.harness || existing?.harness || (kind === 'terminal' ? catalog.terminals[0]?.id : 'codex'))
        if (kind === 'terminal') assert(harness === 'custom' || catalog.terminals.some((t) => t.id === harness), 'Terminal not available')
        else assert(catalog.harnesses.some((h) => h.id === harness), 'Harness not available: ' + harness)

        team.upsert({
          id: a.id,
          kind,
          harness,
          command: kind === 'terminal' ? String(a.command || '').slice(0, 400) : '',
          name: text(a.name || a.role || 'Agent', 40),
          role: a.id === 'coordinator' ? 'Coordinator' : workerRoles.includes(a.role) ? a.role : 'Engineering',
          profile: claudeProf || pick.profile || '',
          model: pick.model || '',
          effort: pick.effort || '',
          skill: pick.skill || '',
          brief: String(a.brief || '').slice(0, 4000),
        })
        return
      }
      case 'remove':
        return void team.remove(a.id)
      case 'reset':
        return void team.reset(a.id)
      case 'authorization': return team.setAuthorization(a.enabled)
      case 'economy': return void team.configureEconomy(a.settings)
      case 'chat': {
        const ag = team.agents.find((x) => x.id === a.id)
        assert(ag, 'Agent not found')
        team.checkBudget(ag)
        if (ag.kind === 'terminal') {
          if (!team.ptys.has(ag.id)) {
            await ptyReady
            assert(spawnPty, 'Terminals need the @lydell/node-pty package. Run npm install in the app folder.')
          }
          return void team.chat(a.id, text(a.prompt))
        }
        await checking
        applyOptions(ag, a.options)
        if (ag.harness === 'codex') assert(usable().order.length, 'No account is signed in. Sign in to a ChatGPT account first.')
        return void team.chat(a.id, text(a.prompt))
      }
      case 'term': {
        const ag = team.agents.find((x) => x.id === a.id && x.kind === 'terminal')
        assert(ag, 'Terminal not found')
        if (a.do === 'open') {
          await ptyReady
          assert(spawnPty, 'Terminals need the @lydell/node-pty package. Run npm install in the app folder.')
          return void team.openTerm(ag.id, a.cols, a.rows)
        }
        if (a.do === 'input') return void (typeof a.data === 'string' && a.data.length < 100000 && team.input(ag.id, a.data))
        if (a.do === 'resize') return void team.resize(ag.id, a.cols, a.rows)
        if (a.do === 'kill') return void team.killTerm(ag.id)
        throw Error('Unknown terminal command')
      }
      case 'models':
        return { models: a.harness === 'opencode' ? await opencodeModelsReady(push) : [] }
      case 'team': {
        await Promise.all([checking, ptyReady])
        const goal = text(a.prompt)
        // Saat tim sudah berjalan, pesan baru menjadi arahan untuk koordinator.
        if (team.board.running) return void team.tell(goal)
        const coord = team.agents.find(x => x.id === 'coordinator')
        applyOptions(coord, a.options)
        assert(!coord.busy, 'The coordinator is busy')
        assert(team.agents.length === 1 || team.workers().length, 'No available workers. Check Board for account and model status.')
        assert(!team.agents.some(a => a.busy), 'Wait for active tasks before starting another goal')
        team.plan(goal, !Object.values(a.options || {}).some(Boolean)).catch(e => say(e.message))
        return
      }
      case 'supervise': {
        await checking
        await team.supervise('user')
        return { progress: team.progress(), notice: team.board.notice || '' }
      }
      case 'assign':
        return void team.assign(String(a.task || ''), String(a.agent || ''))
      case 'cancel':
        return void team.cancelTask(String(a.task || ''))
      case 'stop':
        await team.interrupt(a.id)
        return
      case 'layout':
        return void team.setLayout(a.layout)
      case 'done':
        return void team.markDone(String(a.task || ''), String(a.text || ''))
      case 'retry':
        await checking
        return void team.retry()
      case 'memory':
        team.hub.importFile()
        return { text: team.memory(typeof a.text === 'string' ? a.text : undefined,a.digest),digest:team.hub.digest }
      case 'hub':
        if(a.semantic) return {entries:await team.hub.semantic(a.q)}
        return team.hub.view({q:String(a.q||'').slice(0,500),kind:String(a.kind||'')})
      case 'memoryAction':
        assert(['send','remember','acknowledge'].includes(a.action),'Unknown action')
        return memoryCall(team,null,a.action,a.data)
      case 'diff':
        return team.diff(a.id)
      case 'publish':
        return { message: team.publish(a.run, a.branch) }
      case 'merge':
        return {
          merged: team.merge(
            a.id ? [a.id] : team.agents.map((x) => x.id),
          ),
        }
    }
    throw Error('Unknown command')
  }
  // Pilihan dari kotak bawah (akun/model/effort/skill) berlaku untuk giliran ini.
  function applyOptions(ag, o) {
    const pick = options(o || {}, repo, profiles)
    const next = { ...ag, ...pick }
    if (ag.harness !== 'codex') delete next.profile
    if (pick.profile && pick.profile !== ag.profile && !pick.model) next.model = ''
    if (next.model !== ag.model && !pick.effort) next.effort = ''
    const r = readiness(next)
    assert(r.ok, ag.name + ' · ' + r.reason)
    if (ag.busy) {
      assert(!Object.keys(pick).length, 'Wait for this agent before changing its settings')
      return
    }
    if (ag.model !== next.model || ag.profile !== next.profile) {
      ag.threadId = ''
      ag.sessionId = ''
    }
    Object.assign(ag, { profile: next.profile || '', model: next.model, effort: next.effort, skill: next.skill })
  }

  function shutdown() {
    if (shuttingDown) return
    shuttingDown = true
    clearTimeout(disconnectTimer)
    clearInterval(poller)
    loginChild?.kill()
    for (const c of clients) c.end()
    try {
      team?.close()
      for (const s of servers.values()) s.close?.()
      for (const s of acps.values()) s.close?.()
    } finally {
      store?.close()
      store = null
      server_.close()
      server_.closeAllConnections()
    }
  }
  const server_ = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; frame-ancestors 'none'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; base-uri 'none'; form-action 'none'",
    )
    res.setHeader('Referrer-Policy', 'no-referrer')
    if ('http://' + req.headers.host !== origin) return res.writeHead(403).end()
    if (req.url === '/favicon.ico') return res.writeHead(204).end()
    if (req.method === 'GET' && req.url === '/')
      return res
        .writeHead(200, { 'Content-Type': 'text/html;charset=utf-8' })
        .end(fs.readFileSync(path.join(here, 'workspace.html')))
    if (
      req.method === 'GET' &&
      req.url === '/events/' + token &&
      (!req.headers.origin || req.headers.origin === origin)
    ) {
      clearTimeout(disconnectTimer)
      clients.add(res)
      res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive' })
      res.write('data: ' + JSON.stringify(state()) + '\n\n')
      if (team) for (const id of team.ptys.keys()) ptyOut(id, team.screen(id), true, [res])
      res.on('close', () => {
        clients.delete(res)
        lastActivity = Date.now()
        if (openBrowser && !shuttingDown && !clients.size) {
          clearTimeout(disconnectTimer)
          disconnectTimer = setTimeout(() => {
            if (!clients.size) shutdown()
          }, disconnectGrace)
        }
      })
      return
    }
    const vendor = {
      '/vendor/xterm.js': '@xterm/xterm/lib/xterm.js',
      '/vendor/xterm.css': '@xterm/xterm/css/xterm.css',
      '/vendor/addon-fit.js': '@xterm/addon-fit/lib/addon-fit.js',
    }[req.url]
    if (req.method === 'GET' && vendor) {
      const f = path.join(here, 'node_modules', vendor)
      if (!fs.existsSync(f)) return res.writeHead(404).end()
      res.setHeader('Cache-Control', 'max-age=3600')
      return res
        .writeHead(200, { 'Content-Type': vendor.endsWith('.css') ? 'text/css' : 'text/javascript' })
        .end(fs.readFileSync(f))
    }
    if (
      req.method !== 'POST' ||
      req.url !== '/action' ||
      req.headers.origin !== origin ||
      req.headers['x-astra'] !== token ||
      req.headers['content-type'] !== 'application/json'
    )
      return res.writeHead(403).end()
    res.setHeader('Content-Type', 'application/json')
    try {
      let raw = ''
      for await (const s of req.setEncoding('utf8')) {
        raw += s
        assert(raw.length < 600000, 'Request too large')
      }
      const out = await action(JSON.parse(raw))
      res.end(JSON.stringify(out || {}))
    } catch (e) {
      res.end(JSON.stringify({ error: e.message }))
    }
  })
  return {
    shutdown,
    state,
    team: () => team,
    listen: () =>
      new Promise((ok, fail) => {
        server_.on('error', fail)
        server_.listen(0, '127.0.0.1', () => {
          origin = 'http://127.0.0.1:' + server_.address().port
          const url = origin + '/#' + token
          let reopened = false
          if (initial)
            try {
              reopened = project(initial)?.reopened
            } catch (e) {
              error = e.message
            }
          if (openBrowser && !reopened) showWindow()
          ok(url)
          setImmediate(refresh)
          poller = setInterval(() => {
            for (const c of clients) c.write(': keepalive\n\n')
            if (
              openBrowser &&
              !clients.size &&
              !busy() &&
              !loginChild &&
              Date.now() - lastActivity > 12000
            )
              shutdown()
          }, 15000)
        })
      }),
  }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const app = buildDesktop({ initial: process.argv[2], openBrowser: true })
  app.listen().then(() => console.log('Workspace running · close this window to stop the server.'))
}
