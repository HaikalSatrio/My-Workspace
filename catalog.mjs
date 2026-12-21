import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

// Daftar model, tingkat effort dan skill yang bisa dipilih dari antarmuka.
const home = os.homedir()
const codexHome = process.env.CODEX_HOME || path.join(home, '.codex')
const fallbackEfforts = ['low', 'medium', 'high', 'xhigh']
export const efforts = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']

export function models() {
  for (const f of ['models_cache.json', 'models_cache.codex_work_desktop.json'])
    try {
      const j = JSON.parse(fs.readFileSync(path.join(codexHome, f), 'utf8'))
      const list = (Array.isArray(j) ? j : j.models || j.data || [])
        .filter((m) => m && (m.slug || m.id) && m.visibility !== 'hide')
        .map((m) => ({
          id: String(m.slug || m.id),
          name: String(m.display_name || m.slug || m.id),
          efforts: (m.supported_reasoning_levels || [])
            .map((e) => String(e.effort || e))
            .filter((e) => efforts.includes(e)),
          effort: m.default_reasoning_level || '',
        }))
      if (list.length) return list
    } catch {}
  return []
}

function frontmatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/)
  const out = {}
  if (m)
    for (const line of m[1].split(/\r?\n/)) {
      const kv = line.match(/^(name|description):\s*(.*)$/)
      if (kv) out[kv[1]] = kv[2].replace(/^["']|["']$/g, '').trim()
    }
  return out
}

function scan(root, source, found, depth = 0) {
  if (depth > 3) return
  let entries
  try {
    entries = fs.readdirSync(root, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) {
    if (!e.isDirectory()) continue
    const dir = path.join(root, e.name)
    const file = path.join(dir, 'SKILL.md')
    if (fs.existsSync(file)) {
      try {
        const meta = frontmatter(fs.readFileSync(file, 'utf8'))
        const name = meta.name || e.name
        const id = source + ':' + name
        if (!found.has(id))
          found.set(id, {
            id,
            name,
            source,
            description: (meta.description || '').slice(0, 300),
            file,
          })
      } catch {}
    } else if (e.name.startsWith('.') || source !== 'proyek') {
      // Folder sistem seperti .system menyimpan skill satu tingkat lebih dalam.
      scan(dir, source, found, depth + 1)
    }
  }
}

export function skills(repo) {
  const found = new Map()
  if (repo) {
    scan(path.join(repo, '.agents', 'skills'), 'proyek', found)
    scan(path.join(repo, '.codex', 'skills'), 'proyek', found)
  }
  scan(path.join(home, '.agents', 'skills'), 'pengguna', found)
  scan(path.join(codexHome, 'skills'), 'codex', found)
  return [...found.values()]
}

// Mengembalikan isi SKILL.md untuk disisipkan ke prompt agen.
export function skillText(repo, id) {
  if (!id) return ''
  const s = skills(repo).find((x) => x.id === id)
  if (!s) throw Error('Skill not found: ' + id)
  return (
    'Use the following skill "' +
    s.name +
    '" to handle the request. Skill folder: ' +
    path.dirname(s.file) +
    '\n<skill>\n' +
    fs.readFileSync(s.file, 'utf8').slice(0, 40000) +
    '\n</skill>\n'
  )
}

// Memvalidasi pilihan dari antarmuka. Nilai kosong berarti ikut bawaan.
export function options(o = {}, repo, profiles = {}) {
  const out = {}
  if (o.profile) {
    if (!Object.hasOwn(profiles, o.profile))
      throw Error('Account not available: ' + o.profile)
    out.profile = o.profile
  }
  if (o.model) {
    if (!/^[\w.:/#@-]{1,160}$/.test(o.model)) throw Error('Invalid model')
    out.model = o.model
  }
  if (o.effort) {
    if (!efforts.includes(o.effort) && !/^[a-z]{2,12}$/.test(o.effort)) throw Error('Invalid effort')
    out.effort = o.effort
  }
  if (o.skill) {
    if (!skills(repo).some((s) => s.id === o.skill))
      throw Error('Skill not found')
    out.skill = o.skill
  }
  return out
}
export { fallbackEfforts }
