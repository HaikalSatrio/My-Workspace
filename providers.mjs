import { globSync, statSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
const env = process.env
const cli =
  env.CODEX_BIN ||
  globSync('.codex/packages/app-server-daemon/releases/*/bin/codex.exe', {
    cwd: homedir(),
  })
    .map((p) => homedir() + '/' + p)
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0] ||
  'codex'
function profileEnv(name) {
  const childEnv = { ...env }
  for (const k of [
    'OPENAI_API_KEY',
    'CODEX_API_KEY',
    'ASTRA_KEY',
    'ASTRA_BACKUP_KEY',
  ])
    delete childEnv[k]
  if (name !== 'default') {
    if (
      !/^[a-z][a-z0-9_-]{0,31}$/.test(name) ||
      /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/.test(name)
    )
      throw Error('Nama profil tidak valid')
    childEnv.CODEX_HOME = join(
      env.LOCALAPPDATA || homedir(),
      'Astra',
      'profiles',
      name,
    )
    mkdirSync(childEnv.CODEX_HOME, { recursive: true, mode: 0o700 })
  }
  return childEnv
}
function config(name) {
  return name === 'default'
    ? []
    : [
        '-c',
        'cli_auth_credentials_store="file"',
        '-c',
        'forced_login_method="chatgpt"',
      ]
}
async function api(prefix, prompt, signal) {
  const base = env[prefix + '_URL'] || 'https://api.openai.com/v1'
  if (
    !/^https:\/\//.test(base) &&
    !/^http:\/\/(localhost|127\.0\.0\.1)(:|\/)/.test(base)
  )
    throw Error('URL tidak valid')
  const r = await fetch(base.replace(/\/$/, '') + '/chat/completions', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(120000)]),
    headers: {
      Authorization: 'Bearer ' + env[prefix + '_KEY'],
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: env[prefix + '_MODEL'],
      messages: [{ role: 'user', content: prompt }],
    }),
  })
  if (!r.ok) throw Error('HTTP ' + r.status)
  const result = (await r.json()).choices?.[0]?.message?.content
  if (!result?.trim()) throw Error('Respons kosong')
  return result
}
export { cli, config, profileEnv, api }
