import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { assert, hash } from './workspace.mjs'
export class Store {
  constructor(
    repo,
    root = path.join(
      process.env.LOCALAPPDATA || os.homedir(),
      'Astra',
      'factory',
    ),
  ) {
    this.home = path.join(root, hash(repo.toLowerCase()).slice(0, 20))
    fs.mkdirSync(this.home, { recursive: true })
    this.db = new DatabaseSync(path.join(this.home, 'factory.sqlite'))
    this.db.exec(
      'PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY,data TEXT,updated INTEGER); CREATE TABLE IF NOT EXISTS config(id INTEGER PRIMARY KEY,data TEXT); CREATE TABLE IF NOT EXISTS owner(id INTEGER PRIMARY KEY,pid INTEGER)',
    )
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const pid = this.db.prepare('SELECT pid FROM owner').get()?.pid
      if (pid) {
        try {
          process.kill(pid, 0)
          throw Error('Project is in use by another Workspace, PID ' + pid)
        } catch (e) {
          if (e.code !== 'ESRCH') throw e
        }
      }
      this.db
        .prepare('INSERT OR REPLACE INTO owner VALUES(1,?)')
        .run(process.pid)
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      this.db.close()
      throw e
    }
  }
  close() {
    this.db.prepare('DELETE FROM owner WHERE pid=?').run(process.pid)
    this.db.close()
  }
  config(data) {
    if (data)
      this.db
        .prepare('INSERT OR REPLACE INTO config VALUES(1,?)')
        .run(JSON.stringify(data))
    return (
      JSON.parse(
        this.db.prepare('SELECT data FROM config').get()?.data || 'null',
      ) || { team: ['default', 'default'], checks: [] }
    )
  }
  save(r) {
    const { apiFor, ...safe } = r
    this.db
      .prepare('INSERT OR REPLACE INTO runs VALUES(?,?,?)')
      .run(r.id, JSON.stringify(safe), Date.now())
  }
  open(id) {
    const row = this.db.prepare('SELECT data FROM runs WHERE id=?').get(id)
    assert(row, 'ID tidak ditemukan')
    return JSON.parse(row.data)
  }
  list() {
    return this.db
      .prepare(
        "SELECT id,json_extract(data,'$.state') state,substr(json_extract(data,'$.task'),1,70) title FROM runs ORDER BY updated DESC LIMIT 30",
      )
      .all()
  }
}
