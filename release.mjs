import fs from 'node:fs'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
const bundled = fileURLToPath(new URL('./github/bin/gh.exe', import.meta.url))
export const ghBin =
  process.platform === 'win32' && fs.existsSync(bundled) ? bundled : 'gh'
export function loginGitHub() {
  const result = spawnSync(
    ghBin,
    [
      'auth',
      'login',
      '--web',
      '--hostname',
      'github.com',
      '--git-protocol',
      'https',
      '--skip-ssh-key',
    ],
    { stdio: 'inherit' },
  )
  assert(result.status === 0, 'Login GitHub belum berhasil')
}
import {
  assert,
  command,
  git,
  changed,
  read,
  verify,
  guard,
  protectedFiles,
  key,
  hash,
} from './workspace.mjs'

export function candidate(r) {
  guard(r)
  verify(r.dir, r.expected)
  const files = changed(r),
    dirty = protectedFiles(r.repo)
  assert(files.length, 'Tidak ada perubahan untuk dirilis')
  const env = { GIT_INDEX_FILE: path.join(r.home, 'release.index') }
  const index = (...a) => command(r.repo, 'git', a, undefined, env)
  index('read-tree', r.base)
  for (const f of files) {
    assert(!dirty.includes(key(f)), 'Berkas pengguna berubah: ' + f)
    if (!r.expected[f]) index('update-index', '--force-remove', '--', f)
    else {
      const oid = command(
        r.repo,
        'git',
        ['hash-object', '-w', '--stdin'],
        read(r.dir, f),
      )
      index(
        'update-index',
        '--add',
        '--cacheinfo',
        r.modes[f] || '100644',
        oid,
        f,
      )
    }
  }
  return index('write-tree')
}
export function cleanCopy(r) {
  verify(r.dir, r.expected)
  const dir = fs.mkdtempSync(path.join(r.home, 'qa-'))
  for (const f of Object.keys(r.expected)) {
    const p = path.join(dir, f)
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, read(r.dir, f), {
      flag: 'wx',
      mode: r.modes[f] === '100755' ? 0o755 : 0o644,
    })
  }
  verify(dir, r.expected)
  return dir
}
export function check(dir, argv, signal) {
  const [type, ...rest] = argv
  let bin, args
  if (type === 'node') {
    assert(
      rest.length &&
        rest.every(
          (x) =>
            /^[a-zA-Z0-9._/-]+$/.test(x) &&
            !x.startsWith('-') &&
            !x.includes('..') &&
            /\.[cm]?js$/.test(x),
        ),
      'Gunakan node tests/check.mjs',
    )
    bin = process.execPath
    args = ['--permission', '--allow-fs-read=' + dir, ...rest]
  } else {
    assert(
      type === 'docker' &&
        rest.length > 1 &&
        /^[a-z0-9][a-z0-9./:@_-]+$/.test(rest[0]),
      'Format: docker IMAGE PROGRAM ARG...',
    )
    bin = 'docker'
    args = [
      'run',
      '--rm',
      '--network',
      'none',
      '--cap-drop=ALL',
      '--security-opt=no-new-privileges',
      '--memory=1g',
      '--cpus=2',
      '--pids-limit=128',
      '--read-only',
      '--tmpfs',
      '/tmp:rw,exec,size=512m',
      '--mount',
      'type=bind,source=' + dir + ',target=/source,readonly',
      '-w',
      '/tmp',
      rest[0],
      'sh',
      '-ec',
      'cp -R /source/. /tmp/app; cd /tmp/app; exec "$@"',
      'test',
      ...rest.slice(1),
    ]
  }
  return new Promise((resolve, reject) => {
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([k]) =>
        /^(PATH|SYSTEMROOT|TEMP|TMP|USERPROFILE|HOME|LOCALAPPDATA|APPDATA)$/i.test(
          k,
        ),
      ),
    )
    const proc = spawn(bin, args, {
      cwd: dir,
      env,
      signal,
      windowsHide: true,
      timeout: 180000,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let log = ''
    for (const stream of [proc.stdout, proc.stderr])
      stream.on('data', (s) => (log = (log + s).slice(-4000)))
    proc.on('error', reject)
    proc.on('close', (code) =>
      resolve({ name: argv.join(' '), ok: code === 0, log: log.trim() }),
    )
  })
}
export function github(repo, baseBranch) {
  const url = git(repo, 'remote', 'get-url', '--push', '--all', 'origin')
  const m = url.match(
    /^(?:https:\/\/github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?$/i,
  )
  assert(m, 'Origin GitHub tunggal diperlukan')
  const slug = m[1]
  const gh = (...a) =>
    command(repo, ghBin, a, undefined, {
      GH_HOST: 'github.com',
      GH_PROMPT_DISABLED: '1',
    })
  const api = (...a) =>
    gh('api', '--hostname', 'github.com', 'repos/' + slug + a.shift(), ...a)
  const targetDefault = api('', '--jq', '.default_branch')
  const target = baseBranch || targetDefault
  git(repo, 'check-ref-format', 'refs/heads/' + target)
  return {
    slug,
    target,
    verifyBase: (r) =>
      assert(
        git(
          repo,
          'ls-remote',
          '--heads',
          'origin',
          'refs/heads/' + target,
        ).split(/\s/)[0] === r.base,
        'HEAD awal berbeda dari branch tujuan. Sinkronkan lalu buat tugas baru.',
      ),
    find: (branch) =>
      JSON.parse(
        gh(
          'pr',
          'list',
          '-R',
          slug,
          '--head',
          branch,
          '--base',
          target,
          '--state',
          'all',
          '--json',
          'number,url,headRefOid,state',
        ),
      )[0],
    create: (branch, title, body) =>
      gh(
        'pr',
        'create',
        '-R',
        slug,
        '--head',
        branch,
        '--base',
        target,
        '--title',
        title,
        '--body',
        body,
      ),
    status: (num) =>
      gh(
        'pr',
        'view',
        String(num),
        '-R',
        slug,
        '--json',
        'url,state,reviewDecision,statusCheckRollup',
        '--jq',
        '{url,state,reviewDecision,checks:[.statusCheckRollup[]|{name,status,conclusion,state}]}',
      ),
  }
}
export function publish(r, remote, save) {
  assert(
    r.frozen &&
      r.review?.ok === true &&
      r.review.tree === r.tree &&
      r.results?.length &&
      r.results.every((x) => x.ok && x.tree === r.tree),
    'Verifikasi belum lulus',
  )
  verify(r.qa, r.expected)
  assert(candidate(r) === r.tree, 'Kandidat berubah')
  assert(
    remote.slug === r.remote && remote.target === r.target,
    'Tujuan berubah',
  )
  const branch = 'astra/' + r.id
  const title =
    'Update ' +
    changed(r)
      .slice(0, 2)
      .map((f) => path.basename(f))
      .join(' and ') +
    (changed(r).length > 2 ? ' and related files' : '')
  const body = [
    '## Perubahan',
    ...changed(r).map((f) => '- ' + f),
    '',
    '## Verifikasi',
    ...r.results.map((x) => '- Lulus ' + x.name),
    '',
    'Review independen lulus.',
    'Git tree ' + r.tree,
  ].join('\n')
  const banned = /co-authored-by|generated.by|assistant.signature|\u2014/i
  assert(!banned.test(title + body), 'Periksa teks rilis')
  if (!r.commit) {
    remote.verifyBase(r)
    for (const kind of ['GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT']) {
      const ident = git(r.repo, 'var', kind)
      assert(
        !banned.test(ident) &&
          !/\b(codex|chatgpt|openai|copilot)\b/i.test(ident),
        'Periksa identitas Git',
      )
    }
    r.commit = command(
      r.repo,
      'git',
      ['commit-tree', r.tree, '-p', r.base],
      title + '\n\n' + body + '\n',
    )
    save()
  }
  assert(
    git(r.repo, 'rev-parse', r.commit + '^{tree}') === r.tree,
    'Commit tidak sesuai',
  )
  const ref = 'refs/heads/' + branch
  const head = git(r.repo, 'ls-remote', '--heads', 'origin', ref).split(/\s/)[0]
  if (!head) {
    remote.verifyBase(r)
    git(r.repo, 'push', 'origin', r.commit + ':' + ref)
  } else assert(head === r.commit, 'Branch remote berbeda, push dibatalkan')
  r.pushed = true
  save()
  let pr = remote.find(branch)
  if (!pr) {
    assert(
      !r.requested,
      'PR belum terkonfirmasi. Cek GitHub dan jalankan /resume. Jika benar-benar belum ada, gunakan /retry-pr.',
    )
    r.requested = true
    save()
    remote.create(branch, title, body)
    pr = remote.find(branch)
  }
  assert(pr?.headRefOid === r.commit, 'Periksa status PR di GitHub')
  r.pr = pr
  r.frozen = false
  r.state = 'done'
  save()
  return pr
}

