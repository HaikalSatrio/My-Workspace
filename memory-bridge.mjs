import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { assert } from './workspace.mjs'

export function connectMemory(team) {
  const id = 'workspace-memory-' + randomUUID()
  const address = process.platform === 'win32' ? '\\\\.\\pipe\\' + id : path.join(os.tmpdir(), id)
  const keys = new Map()
  const server = net.createServer((socket) => {
    socket.setEncoding('utf8')
    socket.on('error', () => {})
    socket.setTimeout(45000, () => socket.destroy())
    let input = ''
    socket.on('data', (chunk) => {
      input += chunk
      if (input.length > 64000) return socket.destroy()
      if (!input.includes('\n')) return
      socket.removeAllListeners('data')
      Promise.resolve()
        .then(() => {
          const { key, name, args } = JSON.parse(input)
          const a = team.agents.find((x) => keys.get(x.id) === key && !!key)
          assert(a, 'This agent is no longer registered')
          return memoryCall(team, a, name, args)
        })
        .then(
          (result) => socket.end(JSON.stringify({ result }) + '\n'),
          (e) => socket.end(JSON.stringify({ error: e.message }) + '\n'),
        )
    })
  })
  let error = ''
  server.on('error', (e) => {
    error = e.message
    team.changed()
  })
  server.listen(address)
  server.unref()
  return {
    get error() {
      return error
    },
    spec(a) {
      if (!keys.has(a.id)) keys.set(a.id, randomUUID())
      return {
        command: process.execPath,
        args: [fileURLToPath(new URL('./memory-mcp.mjs', import.meta.url)), address, keys.get(a.id)],
      }
    },
    close() {
      server.close()
      keys.clear()
    },
  }
}

export async function memoryCall(team, a, name, args = {}) {
  const hub = team.hub
  const task = team.board.tasks.find((t) => t.status === 'doing' && t.agent === a?.id)
  const user = !a
  const author = a?.name || 'You'
  const { to, kind, owner, body, title, version } = args
  const member = (id) => team.agents.find((x) => x.id === id)
  const peer = (id) => member(id) || team.agents.find((x) => x.name === id)
  let result
  switch (name) {
    case 'roster':
      return team.agents.map(({ id, name, role }) => ({ id, name, role }))
    case 'search': {
      hub.importFile()
      const rows = args.semantic ? await hub.semantic(args.q, a) : hub.search({ ...args, limit: 10 }, a)
      return rows.map(({ id, title, kind, owner, body, version }) => ({
        id,
        title,
        kind,
        owner,
        body: body.slice(0, 1100),
        version,
      }))
    }
    case 'remember': {
      assert(kind !== 'global' || user, 'Only the user can share global preferences across projects')
      const target = kind === 'division' ? a?.role || owner : kind === 'agent' ? a?.id || owner : ''
      if (kind === 'agent') assert(member(target), 'Unknown agent')
      if (kind === 'division')
        assert(
          team.agents.some((x) => x.role === target),
          'Unknown division',
        )
      result = hub.put({ kind, title, body, owner: target, version }, author)
      break
    }
    case 'send': {
      const recipient = to === 'user' ? 'user' : peer(to)?.id
      assert(recipient, 'Choose a recipient from roster')
      result = hub.send(author, { ...args, to: recipient, task: task?.id || args.task || '' })
      break
    }
    case 'inbox':
      return hub.inbox(a?.id || 'user')
    case 'acknowledge':
      result = hub.ack(args.id, a?.id || 'user')
      break
    case 'checkpoint':
      assert(a && task, 'No active task')
      assert(body?.trim(), 'Describe progress and remaining work')
      if (args.snapshot === true) task.snapshot = team.checkpointDiff(task, a)
      hub.checkpoint(task, a, 'progress', body, task.startHead || '')
      team.flush?.()
      result = { saved: true }
      break
    case 'reserve':
      assert(
        a && task && Array.isArray(args.files) && args.files.length > 0 && args.files.length <= 80,
        'Reserve files during a task',
      )
      result = hub.reserve(task, a, args.files)
      break
    default:
      throw Error('Unknown memory operation')
  }
  team.changed()
  return result
}
