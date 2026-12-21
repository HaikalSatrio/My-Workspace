import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'
import { spawn } from 'node:child_process'
import { Store } from './store.mjs'
import { Factory, start } from './engine.mjs'
import { assert, rootOf, git, changed, read } from './workspace.mjs'
import { github, loginGitHub } from './release.mjs'
import { login } from './runtime.mjs'
const tty = process.stdout.isTTY
const safe = (s) => String(s).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '')
const color = (n, s) =>
  tty ? '\x1b[' + n + 'm' + safe(s) + '\x1b[0m' : safe(s)
const say = (s) => console.log(safe(s)),
  warn = (s) => console.log(color(93, '  ! ' + s)),
  info = (s) => console.log(color(96, '  › ') + safe(s))
const help = [
  '/cd D:\\Proyek                 pilih repositori Git lokal',
  '/accounts   /login studio     cek atau tambah profil ChatGPT',
  '/agents 3                     tiga pekerja pada profil pertama',
  '/team default,studio          atur slot dan profil berwenang',
  '/check node tests/check.mjs   tambah skrip uji lokal tepercaya',
  '/check docker node:24 npm test   uji dalam image siap pakai',
  '/checks   /check clear        daftar atau hapus aturan pengujian',
  '/github login                 masuk melalui browser GitHub',
  '/github on [main]             aktifkan rilis otomatis untuk proyek',
  '/github off                   simpan kandidat lokal',
  '/log                          riwayat aktivitas tim',
  '/tasks   /notes   /diff       lihat progres, hasil dan berkas',
  '/pause   /resume              hentikan sementara atau lanjutkan',
  '/resolve ID arahan            beri keputusan setelah eskalasi',
  '/api                          tinjau izin API saat kuota habis',
  '/list   /open ID              riwayat lokal dan pemulihan',
  '/publish                      kirim kandidat siap ke GitHub',
  '/status   /ci                 konfigurasi atau pemeriksaan PR',
  '/demo                         uji lokal di repositori sementara',
  '/exit                         keluar',
].join('\n  ')
let store, repo, r, conf, active, controller, approval
function header() {
  console.log(
    '\n ' +
      color(96, '›_ Workspace CLI') +
      '   ' +
      color(90, repo || 'Pilih folder Git dengan /cd'),
  )
  if (repo) {
    say(
      '   ' +
        conf.team.map((n, i) => 'A' + (i + 1) + '@' + n).join('  ') +
        '   ·   ' +
        (conf.remote
          ? 'GitHub ' + conf.remote + ' → ' + conf.target
          : 'lokal') +
        '   ·   ' +
        conf.checks.length +
        ' tes',
    )
    if (r)
      say(
        '   #' +
          r.id +
          ' ' +
          r.state +
          ' · ' +
          r.task.slice(0, 80) +
          '\n   ' +
          r.dir,
      )
  }
  console.log(color(90, '   /help   /accounts   /tasks   /demo   /exit\n'))
}
function project(p) {
  const next = rootOf(path.resolve(p))
  if (next === repo) return
  const s = new Store(next)
  store?.close()
  store = s
  repo = next
  conf = s.config()
  r = null
  approval = null
  const last = s.list()[0]
  if (last && last.state !== 'done') {
    r = s.open(last.id)
    info('Sesi tersimpan. /resume untuk melanjutkan.')
  }
}
function save() {
  store.save(r)
}
function tasks() {
  say('  ' + r.state + '  ' + (r.frozen ? '· freeze' : ''))
  for (const t of r.tasks)
    say(
      '  ' +
        t.id.padEnd(12) +
        ' ' +
        t.role.padEnd(14) +
        ' ' +
        t.state.padEnd(10) +
        ' @' +
        (t.profile || r.team[t.slot]) +
        '  ' +
        t.files.join(', '),
    )
  if (r.tokens.length)
    say(
      '  Token terlapor · ' +
        r.tokens.reduce((n, x) => n + (x.input || 0), 0) +
        ' masuk (' +
        r.tokens.reduce((n, x) => n + (x.cached || 0), 0) +
        ' cache) · ' +
        r.tokens.reduce((n, x) => n + (x.output || 0), 0) +
        ' keluar · total ' +
        r.tokens.reduce((n, x) => n + (x.input || 0) + (x.output || 0), 0),
    )
  if (r.pr) say(r.pr.url)
}
function execute() {
  controller = new AbortController()
  active = new Factory(r, save, { output: info })
    .execute(controller.signal)
    .then(() => {
      if (r.state === 'ready' || r.state === 'done') tasks()
    })
    .catch((e) => {
      r.lastError = e.message
      warn(e.message)
    })
    .finally(() => {
      delete r.apiFor
      save()
      active = null
      controller = null
      prompt()
    })
}
function pause() {
  if (controller) {
    controller.abort()
    warn('Menunggu proses aktif berhenti. Gunakan /resume setelah jeda.')
  }
}
async function dispatch(line) {
  if (!line) return
  const [c, ...args] = line.split(/\s+/),
    arg = args.join(' ')
  if (c === '/help') {
    say('  ' + help)
    return
  }
  if (c === '/status') {
    header()
    if (r) tasks()
    return
  }
  if (c === '/pause') {
    pause()
    return
  }
  if (c === '/tasks' && r) {
    tasks()
    return
  }
  if (c === '/notes' && r) {
    for (const t of r.tasks)
      say(t.id + '  ' + (t.summary || t.goal) + '\n' + (t.feedback || ''))
    for (const x of r.baselineResults || [])
      say('Awal · ' + x.name + ' ' + (x.ok ? 'lulus' : 'gagal'))
    for (const x of r.results || [])
      say(x.name + ' ' + (x.ok ? 'lulus' : 'gagal') + '\n' + x.log)
    say(r.review?.reason || r.lastError || '')
    return
  }
  if (active) {
    if (!tty) await active
    else throw Error('Masih bekerja. /tasks atau /pause')
  }
  if (c === '/exit') {
    rl.close()
    return
  }
  if (c === '/demo') {
    await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['--test', 'tests/flow.test.mjs'], {
        cwd: fileURLToPath(new URL('.', import.meta.url)),
        stdio: 'inherit',
      })
      child.on('error', reject)
      child.on('close', (code) =>
        code ? reject(Error('Uji gagal')) : resolve(),
      )
    })
    return
  }
  if (c === '/cd') {
    project(arg.replace(/^"|"$/g, ''))
    header()
    return
  }
  if (c === '/log' && r) {
    for (const e of r.events.slice(-50)) say(e.at + '  ' + e.msg)
    return
  }
  if (c === '/accounts') {
    const p = path.join(
      process.env.LOCALAPPDATA || os.homedir(),
      'Astra',
      'profiles',
    )
    for (const n of ['default', ...(fs.existsSync(p) ? fs.readdirSync(p) : [])])
      say(n + ' · ' + (login(n) ? 'terhubung' : 'perlu login'))
    return
  }
  if (c === '/login') {
    assert(arg, 'Masukkan nama profil')
    if (!login(arg)) {
      rl.pause()
      if (tty) process.stdin.setRawMode(false)
      try {
        assert(login(arg, true) && login(arg), 'Login gagal')
      } finally {
        if (tty) process.stdin.setRawMode(true)
        rl.resume()
      }
    }
    info(arg + ' terhubung')
    return
  }
  if (c === '/github' && arg === 'login') {
    rl.pause()
    if (tty) process.stdin.setRawMode(false)
    try {
      loginGitHub()
    } finally {
      if (tty) process.stdin.setRawMode(true)
      rl.resume()
    }
    return
  }
  assert(store, 'Pilih repositori dengan /cd atau coba /demo')
  if (c === '/agents' || c === '/team') {
    const names =
      c === '/team'
        ? arg.split(',').map((n) => n.trim())
        : /^[1-8]$/.test(arg)
          ? Array(Number(arg)).fill(conf.team[0])
          : []
    assert(names.length && names.length <= 8, 'Pilih 1–8 slot')
    for (const name of new Set(names))
      assert(login(name), 'Login dahulu: /login ' + name)
    conf.team = names
    store.config(conf)
    header()
    return
  }
  if (c === '/check') {
    if (arg === 'clear') conf.checks = []
    else {
      assert(
        (args[0] === 'node' && args.length === 2) ||
          (args[0] === 'docker' && args.length >= 3),
        'Lihat /help untuk format pemeriksaan',
      )
      if (!conf.checks.some((x) => x.join(' ') === arg)) conf.checks.push(args)
    }
    store.config(conf)
  }
  if (c === '/checks' || c === '/check') {
    say(JSON.stringify(conf.checks))
    return
  }
  if (c === '/github') {
    if (arg === 'off') {
      delete conf.target
      delete conf.remote
    } else {
      assert(args[0] === 'on', 'Gunakan /github on atau /github off')
      const gh = github(repo, args[1])
      conf.remote = gh.slug
      conf.target = gh.target
    }
    store.config(conf)
    header()
    return
  }
  if (c === '/list') {
    for (const item of store.list())
      say(item.id + ' ' + item.state + ' ' + item.title)
    return
  }
  if (c === '/open') {
    r = store.open(arg)
    approval = null
    header()
    tasks()
    return
  }
  if (!line.startsWith('/')) {
    assert(
      !r ||
        ['done', 'ready', 'unchanged'].includes(r.state) ||
        line.startsWith('!new '),
      'Ada tugas tertunda. Gunakan /resume atau !new diikuti tugas baru.',
    )
    if (conf.remote)
      github(repo, conf.target).verifyBase({
        base: git(repo, 'rev-parse', 'HEAD'),
      })
    r = start(
      repo,
      store.home,
      structuredClone(conf),
      line.replace(/^!new /, ''),
    )
    approval = null
    save()
    info(
      'Tugas #' +
        r.id +
        ' · ' +
        (r.remote ? 'PR otomatis ' + r.remote : 'kandidat lokal'),
    )
    execute()
    return
  }
  assert(r, 'Belum ada tugas. Ketik /help.')
  switch (c) {
    case '/diff':
      for (const f of changed(r)) {
        say(
          '  ' +
            f +
            ' · ' +
            (r.expected[f] ? 'versi ' + r.expected[f].slice(0, 10) : 'dihapus'),
        )
        if (arg === f && r.expected[f]) say(read(r.dir, f))
      }
      say('Folder kerja: ' + r.dir)
      break
    case '/api': {
      assert(
        r.waiting && r.state !== 'done',
        'Tidak ada permintaan API tertunda',
      )
      assert(
        process.env.ASTRA_MODEL && process.env.ASTRA_KEY,
        'Atur ASTRA_KEY dan ASTRA_MODEL sebelum memulai.',
      )
      const origin = new URL(
        process.env.ASTRA_URL || 'https://api.openai.com/v1',
      ).origin
      if (arg === 'setuju' && approval === r.id + '/' + r.waiting) {
        r.apiFor = r.waiting
        approval = null
        execute()
      } else {
        approval = r.id + '/' + r.waiting
        warn(
          'Izin satu panggilan berbayar untuk ' +
            r.waiting +
            ' ke ' +
            origin +
            ' model ' +
            process.env.ASTRA_MODEL +
            '. Prompt, berkas relevan, catatan dan log tes dapat terkirim. /api setuju untuk melanjutkan.',
        )
      }
      break
    }
    case '/resolve': {
      const t = r.tasks.find((x) => x.id === args[0] && x.state === 'blocked')
      assert(t && args.length > 1, 'Gunakan /resolve ID arahan')
      t.feedback += ' Arahan: ' + args.slice(1).join(' ')
      t.state = 'queued'
      t.round = 0
      t.stamp = null
      save()
      execute()
      break
    }
    case '/resume':
      assert(r.state !== 'done', 'PR sudah dibuat.')
      if (r.remote)
        assert(
          conf.remote === r.remote && conf.target === r.target,
          'Konfigurasi GitHub berubah. Periksa tujuan.',
        )
      execute()
      break
    case '/retry-pr':
      assert(
        r.state === 'ready' &&
          r.requested &&
          r.pushed &&
          !r.pr &&
          conf.remote === r.remote,
        'Tidak ada PR tertunda pada tujuan ini',
      )
      r.requested = false
      save()
      execute()
      break
    case '/publish': {
      assert(r.state === 'ready', 'Kandidat belum siap')
      const gh = github(repo, conf.target)
      assert(
        !r.remote || (r.remote === gh.slug && r.target === gh.target),
        'Tujuan berubah',
      )
      r.remote = gh.slug
      r.target = gh.target
      save()
      execute()
      break
    }
    case '/ci':
      assert(r.pr, 'PR belum dibuat')
      say(github(repo, r.target).status(r.pr.number))
      break
    default:
      throw Error('Ketik /help untuk daftar perintah')
  }
}
const rl = createInterface({
  input: process.stdin,
  output: process.stdout,
  crlfDelay: Infinity,
})
function prompt() {
  if (tty) {
    rl.setPrompt(color(96, '› '))
    rl.prompt()
  }
}
try {
  project(process.argv[2] || '.')
} catch (e) {
  if (!e.message.includes('not a git repository')) warn(e.message)
}
header()
prompt()
rl.on('SIGINT', () => (active ? pause() : rl.close()))
try {
  for await (const line of rl) {
    try {
      await dispatch(line.trim())
    } catch (e) {
      warn(e.message)
    }
    prompt()
  }
} finally {
  if (active) await active
  store?.close()
}
