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
    try {
      this.db.exec('CREATE TABLE IF NOT EXISTS desktop_owner(id INTEGER PRIMARY KEY, pid INTEGER, requested INTEGER); BEGIN IMMEDIATE')
      const pid = this.db.prepare('SELECT pid FROM owner').get()?.pid
      const desktop = this.db.prepare('SELECT pid FROM desktop_owner WHERE id=1').get()
      if (pid) {
        try {
          process.kill(pid, 0)
          const err = Error('Project is in use by another Workspace, PID ' + pid +
            '. Return to that window or quit it before reopening the project.')
          if (desktop?.pid === pid) {
            err.requestWindow = () => Store.requestWindow(this.home, pid)
          }
          throw err
        } catch (e) {
          if (e.code !== 'ESRCH') throw e
        }
      }
      this.db.exec('DELETE FROM desktop_owner')
      this.db.prepare('INSERT OR REPLACE INTO owner VALUES(1,?)').run(process.pid)
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.close()
      throw e
    }
  }
  static requestWindow(home, pid) {
    const db = new DatabaseSync(path.join(home, 'factory.sqlite'))
    try {
      db.exec('PRAGMA busy_timeout=3000')
      return db.prepare('UPDATE desktop_owner SET requested=1 WHERE id=1 AND pid=? AND pid=(SELECT pid FROM owner WHERE id=1)').run(pid).changes === 1
    } finally {
      db.close()
    }
  }
  acceptWindows(show) {
    this.db.prepare('INSERT OR REPLACE INTO desktop_owner VALUES(1,?,0)').run(process.pid)
    const pending = this.db.prepare('SELECT requested FROM desktop_owner WHERE id=1')
    this.windowTimer = setInterval(() => {
      try {
        if (!pending.get()?.requested) return
        this.db.exec('UPDATE desktop_owner SET requested=0 WHERE id=1')
        show()
      } catch (e) {
        if (e.errcode !== 5) console.warn(e.message)
      }
    }, 500)
    this.windowTimer.unref()
  }
  close() {
    if (!this.db.isOpen) return
    clearInterval(this.windowTimer)
    try {
      this.db.exec('BEGIN IMMEDIATE; DELETE FROM desktop_owner; DELETE FROM owner; COMMIT')
    } finally {
      this.db.close()
    }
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
