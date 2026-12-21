import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'

export const hash = (b) => createHash('sha256').update(b).digest('hex')
export function assert(ok, message) {
  if (!ok) throw Error(message)
}
export function command(cwd, bin, args, input, env = {}) {
  const e = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
  }
  for (const k of Object.keys(e))
    if (
      /^GIT_(DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES)$|^ASTRA_KEY$/i.test(
        k,
      )
    )
      delete e[k]
  const r = spawnSync(bin, args, {
    env: { ...e, ...env },
    cwd,
    input,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: 90000,
    windowsHide: true,
  })
  assert(
    !r.error && r.status === 0,
    bin +
      ' ' +
      args[0] +
      ' failed: ' +
      (r.error?.message || r.stderr || r.stdout || '')
        .replace(/https?:\/\/\S+@/g, 'https://')
        .slice(-600),
  )
  return r.stdout.trimEnd()
}
export const git = (dir, ...args) => command(dir, 'git', args)
export const rootOf = (dir) =>
  fs.realpathSync(git(dir, 'rev-parse', '--show-toplevel'))
const split = (s) => (s ? s.split('\0').filter(Boolean) : [])
export function safe(f) {
  assert(
    typeof f === 'string' &&
      f.length > 0 &&
      f.length <= 300 &&
      !/[\\:*?"<>|\x00-\x1f]/.test(f),
    'Jalur tidak valid: ' + f,
  )
  for (const part of f.split('/'))
    assert(
      part &&
        !/[. ]$/.test(part) &&
        !/^(\.git|git~\d|con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part),
      'Jalur ditolak: ' + f,
    )
  return f
}
export const key = (f) => safe(f).normalize('NFC').toLowerCase()
export const restricted = (f) =>
  /(^|\/)(\.env($|\.)|\.github(\/|$)|\.gitmodules$|\.gitattributes$|\.npmrc$|\.ssh\/|\.astra|.*\.(pem|pfx|key)$|id_rsa$|AGENTS\.md$)/i.test(
    f,
  )
function locate(root, f) {
  let p = root
  for (const part of safe(f).split('/')) {
    p = path.join(p, part)
    const s = fs.lstatSync(p, { throwIfNoEntry: false })
    if (s)
      assert(
        !s.isSymbolicLink() &&
          (s.isDirectory() || (s.isFile() && s.nlink === 1)),
        'Tautan ditolak ' + f,
      )
  }
  return p
}
export function read(dir, f) {
  const p = locate(dir, f)
  return fs.existsSync(p) ? fs.readFileSync(p) : null
}
export function inventory(dir) {
  const out = {}
  function visit(p) {
    for (const d of fs.readdirSync(path.join(dir, p), {
      withFileTypes: true,
    })) {
      const f = p + d.name
      if (d.isDirectory() && !d.isSymbolicLink()) visit(f + '/')
      else out[f] = hash(read(dir, f))
    }
  }
  visit('')
  return out
}
export function protectedFiles(repo) {
  const files = split(
    git(repo, 'diff', '--no-renames', '--name-only', '-z', 'HEAD', '--'),
  )
  files.push(
    ...split(
      git(
        repo,
        'diff',
        '--cached',
        '--no-renames',
        '--name-only',
        '-z',
        'HEAD',
        '--',
      ),
    ),
    ...split(git(repo, 'ls-files', '--others', '--exclude-standard', '-z')),
  )
  return [...new Set(files.map(key))]
}
export function initialize(repo, dir) {
  assert(!git(repo, 'ls-files', '-u'), 'Selesaikan konflik Git dahulu')
  const base = git(repo, 'rev-parse', 'HEAD')
  const blobs = split(git(repo, 'ls-tree', '-rz', base))
  const seen = new Set()
  let input = ''
  for (const entry of blobs) {
    const [mode, , oid] = entry.split('\t')[0].split(' ')
    const f = entry.slice(entry.indexOf('\t') + 1)
    assert(
      ['100644', '100755'].includes(mode) &&
        !seen.has(key(f)) &&
        !Object.hasOwn(Object.prototype, f),
      'Submodule, tautan atau jalur ambigu: ' + f,
    )
    seen.add(key(f))
    input += oid + '\n'
  }
  fs.mkdirSync(dir, { recursive: true })
  const pack = spawnSync('git', ['cat-file', '--batch'], {
    cwd: repo,
    input,
    maxBuffer: 128 * 1024 * 1024,
    windowsHide: true,
  })
  assert(pack.status === 0, 'Gagal mengambil objek Git. Batas proyek 128 MiB.')
  let off = 0
  for (const entry of blobs) {
    const end = pack.stdout.indexOf(10, off)
    const n = Number(pack.stdout.subarray(off, end).toString().split(' ')[2])
    const file = locate(dir, entry.slice(entry.indexOf('\t') + 1))
    assert(Number.isFinite(n), 'Objek Git tidak lengkap')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, pack.stdout.subarray(end + 1, end + 1 + n), {
      flag: 'wx',
      mode: entry.startsWith('100755') ? 0o755 : 0o644,
    })
    off = end + 2 + n
  }
  return {
    base,
    baseline: inventory(dir),
    protected: protectedFiles(repo),
    modes: Object.fromEntries(
      blobs.map((x) => [x.slice(x.indexOf('\t') + 1), x.slice(0, 6)]),
    ),
  }
}
export function guard(run) {
  assert(
    git(run.repo, 'rev-parse', 'HEAD') === run.base,
    'HEAD pengguna berubah. Mulai tugas baru.',
  )
  const dirty = new Set([...run.protected, ...protectedFiles(run.repo)])
  for (const f of Object.keys(run.expected)) {
    if (run.expected[f] === run.baseline[f]) continue
    assert(!dirty.has(key(f)), 'Perubahan pengguna terdeteksi: ' + f)
  }
  return dirty
}
export function verify(dir, expected) {
  const actual = inventory(dir)
  assert(
    Object.keys(actual).length === Object.keys(expected).length &&
      Object.keys(actual).every((f) => actual[f] === expected[f]),
    'Versi berubah. Periksa kembali kandidat.',
  )
}
export function changed(r) {
  return Array.from(
    new Set([...Object.keys(r.baseline), ...Object.keys(r.expected)]),
  ).filter((f) => r.baseline[f] !== r.expected[f])
}
export class Writer {
  constructor(run, save) {
    this.r = run
    this.save = save
    this.locks = new Set()
  }
  recover() {
    const r = this.r
    if (r.pending) {
      const { path: f, after, before, tmp } = r.pending
      const b = read(r.dir, f),
        v = b === null ? null : hash(b)
      assert(v === before || v === after, 'Perlu rekonsiliasi ' + f)
      if (v === after) {
        if (v === null) delete r.expected[f]
        else r.expected[f] = v
      }
      if (tmp && fs.existsSync(locate(r.dir, tmp)))
        fs.unlinkSync(locate(r.dir, tmp))
      r.pending = null
      this.save()
    }
    verify(r.dir, r.expected)
  }
  apply(task, epoch, updates) {
    const r = this.r
    assert(
      !r.frozen &&
        !r.pending &&
        task.epoch === epoch &&
        task.state === 'running',
      'Hak tulis kedaluwarsa atau dibekukan',
    )
    assert(
      Array.isArray(updates) && updates.length <= 32,
      'Format perubahan tidak valid',
    )
    const dirty = guard(r),
      acquired = []
    try {
      const prepared = updates.map(({ path: f, content, version }) => {
        const k = key(f)
        assert(
          task.files.includes(f) &&
            !restricted(f) &&
            !Object.hasOwn(Object.prototype, f),
          'Di luar penugasan: ' + f,
        )
        assert(
          !dirty.has(k) &&
            !(
              r.baseline[f] === undefined && fs.existsSync(path.join(r.repo, f))
            ),
          'Berkas pengguna dilindungi: ' + f,
        )
        assert(!this.locks.has(k), 'Berkas terkunci ' + f)
        this.locks.add(k)
        acquired.push(k)
        const b = read(r.dir, f),
          before = b === null ? null : hash(b)
        assert(
          before === (r.expected[f] ?? null) && version === before,
          'Versi kedaluwarsa ' + f,
        )
        assert(
          (content === null && b !== null) ||
            (typeof content === 'string' &&
              Buffer.byteLength(content) < 512000 &&
              !content.includes('\0')),
          'Isi tidak valid ' + f,
        )
        assert(!b || !b.includes(0), 'Berkas biner ditolak')
        return {
          f,
          content,
          before,
          after: content === null ? null : hash(content),
        }
      })
      for (const { f, content, before, after } of prepared) {
        if (before === after) continue
        const p = locate(r.dir, f),
          tmp = '.astra-' + randomUUID()
        r.pending = { path: f, before, after, tmp }
        this.save()
        if (after === null) {
          fs.unlinkSync(p)
          delete r.expected[f]
        } else {
          fs.mkdirSync(path.dirname(p), { recursive: true })
          fs.writeFileSync(locate(r.dir, tmp), content, {
            flag: 'wx',
            mode: r.modes[f] === '100755' ? 0o755 : 0o644,
          })
          fs.renameSync(locate(r.dir, tmp), p)
          r.expected[f] = after
        }
        r.pending = null
        this.save()
      }
    } finally {
      for (const k of acquired) this.locks.delete(k)
    }
  }
}
