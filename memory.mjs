import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import { assert, hash, key } from './workspace.mjs'

const clean = (x, max = 6000) => {
  assert(typeof x === 'string' && x.trim() && x.length <= max, 'Enter 1 to ' + max + ' characters')
  return x.trim()
}
const scopes = ['project', 'global', 'division', 'agent', 'working', 'knowledge', 'decision', 'contract']
const short = (x, n) => String(x || '').slice(0, n)
export const normalizedFiles = (files) => [...new Set((files || []).map((f) => key(f.replaceAll('\\', '/'))))]
export class Hub {
  constructor(home, project, legacy) {
    this.project = project
    this.legacy = legacy
    fs.mkdirSync(home, { recursive: true })
    this.db = new DatabaseSync(path.join(home, 'workspace-memory.sqlite'))
    this.db.exec(`
    PRAGMA busy_timeout=4000;
    PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS entries(
      id INTEGER PRIMARY KEY, project TEXT, kind TEXT, owner TEXT, title TEXT, identity TEXT,
      body TEXT, author TEXT, version INTEGER, at INTEGER, UNIQUE(project,kind,owner,identity));
    CREATE VIRTUAL TABLE IF NOT EXISTS lookup USING fts5(title,body,tokenize='unicode61');
    CREATE TABLE IF NOT EXISTS revisions(
      id INTEGER PRIMARY KEY, entry INTEGER, version INTEGER, body TEXT, author TEXT, at INTEGER);
    CREATE TABLE IF NOT EXISTS messages(
      id INTEGER PRIMARY KEY, project TEXT, sender TEXT, recipient TEXT, priority INTEGER,
      task TEXT, body TEXT, at INTEGER, ack INTEGER);
    CREATE INDEX IF NOT EXISTS inbox ON messages(project,recipient,ack);
    CREATE TABLE IF NOT EXISTS checkpoints(
      id INTEGER PRIMARY KEY, project TEXT, run TEXT, task TEXT, title TEXT, agent TEXT,
      status TEXT, body TEXT, ref TEXT, at INTEGER);
    CREATE INDEX IF NOT EXISTS progress ON checkpoints(project,run,task);
    CREATE TABLE IF NOT EXISTS locks(project TEXT,file TEXT,task TEXT,agent TEXT,PRIMARY KEY(project,file));
    CREATE TABLE IF NOT EXISTS vectors(entry INTEGER, version INTEGER, model TEXT, vec TEXT,PRIMARY KEY(entry,model));
  `)
    this.stamp = 0
    this.run = ''
    this.model = process.env.WORKSPACE_EMBED_MODEL || ''
    this.importFile()
  }
  sql(s) {
    return this.db.prepare(s)
  }
  tx(fn) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const r = fn()
      this.db.exec('COMMIT')
      this.stamp++
      return r
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }
  importFile() {
    if (!this.legacy) return
    const stat = fs.statSync(this.legacy)
    const sig = stat.mtimeMs + ':' + stat.size
    if (this.sig === sig) return
    const body = fs.readFileSync(this.legacy, 'utf8')
    const digest = hash(body)
    if (this.digest !== digest) {
      const old = this.sql("SELECT * FROM entries WHERE project=? AND kind='legacy'").get(this.project)
      if (!old || old.body !== body)
        this.put({ kind: 'legacy', title: 'MEMORY.md', body, version: old?.version }, 'Markdown', true)
      this.digest = digest
    }
    this.sig = sig
  }
  put({ kind = 'project', title, body, owner = '', version }, author = 'You', internal = false) {
    assert(scopes.includes(kind) || (internal && kind === 'legacy'), 'Unknown memory type')
    title = clean(title, 140)
    if (kind !== 'legacy') body = clean(body, 12000)
    const identity = title.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ')
    owner = kind === 'working' ? this.run : ['division', 'agent'].includes(kind) ? clean(owner, 100) : ''
    if (kind === 'working') assert(owner, 'Start a team task first')
    const project = kind === 'global' ? '*' : this.project
    return this.tx(() => {
      const old = this.sql('SELECT * FROM entries WHERE project=? AND kind=? AND owner=? AND identity=?').get(
        project,
        kind,
        owner,
        identity,
      )
      if (old?.body === body) return old
      assert(
        old ? old.version === version : !version,
        'Conflict: open the current record before changing it.',
      )
      const at = Date.now()
      const row = this.sql(
        `INSERT INTO entries(project,kind,owner,title,identity,body,author,version,at)
    VALUES(?,?,?,?,?,?,?,1,?) ON CONFLICT(project,kind,owner,identity)
    DO UPDATE SET version=entries.version+1,body=excluded.body,author=excluded.author,at=excluded.at RETURNING *`,
      ).get(project, kind, owner, title, identity, body, author, at)
      this.sql('INSERT INTO revisions(entry,version,body,author,at) VALUES(?,?,?,?,?)').run(
        row.id,
        row.version,
        body,
        author,
        at,
      )
      this.sql('DELETE FROM lookup WHERE rowid=?').run(row.id)
      this.sql('INSERT INTO lookup(rowid,title,body) VALUES(?,?,?)').run(row.id, title, body)
      return row
    })
  }
  search({ q = '', kind = '', limit = 80 } = {}, agent) {
    const terms = [
      ...new Set(
        short(q, 600)
          .toLowerCase()
          .match(/[\p{L}\p{N}_]{2,}/gu) || [],
      ),
    ].slice(0, 24)
    const cond = ["e.project IN (?, '*')", "(e.kind!='working' OR e.owner=?)"]
    const args = [this.project, this.run]
    if (agent) {
      cond.push("(e.kind!='agent' OR e.owner=?)", "(e.kind!='division' OR e.owner=?)")
      args.push(agent.id, agent.role)
    }
    if (kind) {
      cond.push('e.kind=?')
      args.push(kind)
    }
    if (terms.length) {
      cond.push('lookup MATCH ?')
      args.push(terms.map((t) => '"' + t + '"*').join(' OR '))
    }
    args.push(Math.min(500, Math.max(1, Number(limit) || 80)))
    return this.sql(
      'SELECT e.* FROM entries e ' +
        (terms.length ? 'JOIN lookup ON lookup.rowid=e.id ' : '') +
        'WHERE ' +
        cond.join(' AND ') +
        ' ORDER BY ' +
        (terms.length ? 'bm25(lookup,5,1),' : '') +
        'e.at DESC,e.id DESC LIMIT ?',
    ).all(...args)
  }
  async semantic(q, agent) {
    assert(this.model, 'Set WORKSPACE_EMBED_MODEL to an installed Ollama embedding model')
    const rows = this.search({ limit: 200 }, agent).filter((r) => r.kind !== 'legacy')
    if (!rows.length) return []
    const embed = async (input) => {
      const r = await fetch('http://127.0.0.1:11434/api/embed', {
        method: 'POST',
        redirect: 'error',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: this.model, input }),
        signal: AbortSignal.timeout(20000),
      })
      assert(r.ok, 'Local embedding model unavailable')
      return (await r.json()).embeddings
    }
    const [v] = await embed(clean(q, 500))
    const missing = []
    for (const r of rows) {
      const cached = this.sql('SELECT vec FROM vectors WHERE entry=? AND version=? AND model=?').get(
        r.id,
        r.version,
        this.model,
      )
      if (cached) r.vector = JSON.parse(cached.vec)
      else missing.push(r)
    }
    while (missing.length) {
      const batch = missing.splice(0, 12)
      const vectors = await embed(batch.map((r) => r.title + ' ' + short(r.body, 1800)))
      batch.forEach((r, i) => {
        r.vector = vectors[i]
        this.sql('INSERT OR REPLACE INTO vectors VALUES(?,?,?,?)').run(
          r.id,
          r.version,
          this.model,
          JSON.stringify(r.vector),
        )
      })
    }
    const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0)
    return rows
      .map(({ vector, ...r }) => ({
        ...r,
        score: dot(v, vector) / Math.sqrt(dot(v, v) * dot(vector, vector) || 1),
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 12)
  }
  send(sender, { to, priority = 'normal', task = '', body }, delivered = false) {
    const p = ['normal', 'high', 'urgent'].indexOf(priority)
    assert(p >= 0, 'Unknown priority')
    return this.tx(() =>
      this.sql(
        'INSERT INTO messages(project,sender,recipient,priority,task,body,at,ack) VALUES(?,?,?,?,?,?,?,?) RETURNING *',
      ).get(
        this.project,
        sender,
        clean(to, 100),
        p,
        short(task, 100),
        clean(body, 4000),
        Date.now(),
        delivered ? -1 : null,
      ),
    )
  }
  inbox(agent) {
    return this.sql(
      'SELECT * FROM messages WHERE project=? AND recipient=? AND ack IS NULL ORDER BY priority DESC,id LIMIT 20',
    ).all(this.project, agent)
  }
  ack(id, recipient) {
    return this.tx(() => {
      assert(
        this.sql('UPDATE messages SET ack=? WHERE project=? AND id=? AND recipient=? AND ack IS NULL').run(
          Date.now(),
          this.project,
          id,
          recipient,
        ).changes,
        'Message unavailable',
      )
      return { ok: true }
    })
  }
  checkpoint(t, a, status, body, ref = '') {
    this.tx(() =>
      this.sql(
        'INSERT INTO checkpoints(project,run,task,title,agent,status,body,ref,at) VALUES(?,?,?,?,?,?,?,?,?)',
      ).run(this.project, this.run, t.id, t.title, a.name, status, short(body, 3000), ref, Date.now()),
    )
  }
  progress(t) {
    return this.sql(
      "SELECT * FROM checkpoints WHERE project=? AND run=? AND task=? AND status='progress' ORDER BY id DESC LIMIT 1",
    ).get(this.project, this.run, t.id)
  }
  locks() {
    return this.sql('SELECT file,agent,task FROM locks WHERE project=?').all(this.project)
  }
  reserve(t, a, files) {
    const paths = normalizedFiles(files)
    return this.tx(() => {
      const taken = this.locks().find((x) => x.agent !== a.id && paths.includes(x.file))
      assert(!taken, 'File reserved by ' + taken?.task + ': ' + taken?.file)
      for (const f of paths)
        this.sql('INSERT OR IGNORE INTO locks VALUES(?,?,?,?)').run(this.project, f, t.id, a.id)
      return paths
    })
  }
  release(agent) {
    this.tx(() =>
      agent
        ? this.sql('DELETE FROM locks WHERE project=? AND agent=?').run(this.project, agent)
        : this.sql('DELETE FROM locks WHERE project=?').run(this.project),
    )
  }
  context(a, q) {
    this.importFile()
    const messages = this.inbox(a.id)
      .map(
        (m) =>
          'Message #' +
          m.id +
          ' from ' +
          m.sender +
          ' (' +
          ['normal', 'high', 'urgent'][m.priority] +
          ') ' +
          m.task +
          ': ' +
          short(m.body, 500),
      )
      .join('\n')
    const ranked = this.search({ q, limit: 8 }, a)
    const records = ['global', 'project', 'division', 'agent', 'working', 'decision', 'contract'].flatMap(
      (kind) => this.search({ kind, limit: 1 }, a),
    )
    const unique = new Map([...ranked, ...records].map((r) => [r.id, r]))
    const notes = [...unique.values()]
      .filter((r) => r.kind !== 'legacy')
      .map((r) => '[' + r.kind + ' #' + r.id + ' v' + r.version + '] ' + r.title + ': ' + short(r.body, 550))
      .join('\n')
    const legacy = this.search({ kind: 'legacy', limit: 1 }, a)[0]?.body || ''
    return [short(messages, 1700), short(notes, 3600), legacy.slice(-900)].filter(Boolean).join('\n')
  }
  view({ q = '', kind = '' } = {}) {
    this.importFile()
    const args = [this.project]
    const messages = this.sql('SELECT * FROM messages WHERE project=? ORDER BY id DESC LIMIT 120').all(
      ...args,
    )
    const checkpoints = this.sql('SELECT * FROM checkpoints WHERE project=? ORDER BY id DESC LIMIT 100').all(
      ...args,
    )
    const history = this.sql(
      "SELECT r.*,e.title,e.kind,e.owner,e.version current FROM revisions r JOIN entries e ON e.id=r.entry WHERE e.project IN (?, '*') AND e.kind!='legacy' AND (e.kind!='working' OR e.owner=?) ORDER BY r.id DESC LIMIT 120",
    ).all(...args, this.run)
    const filter = (r) =>
      !q || [r.title, r.body, r.sender, r.task, r.agent].join(' ').toLowerCase().includes(q.toLowerCase())
    return {
      entries: this.search({ q, kind }).filter((r) => r.kind !== 'legacy'),
      messages: messages.filter(filter),
      checkpoints: checkpoints.filter(filter),
      history: history.filter(filter),
      locks: this.locks(),
      semantic: !!this.model,
      stamp: this.stamp,
    }
  }
  close() {
    this.db.close()
  }
}
