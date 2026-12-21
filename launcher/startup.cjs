const fs = require('node:fs')
const log = process.env.WORKSPACE_ERROR_LOG
delete process.env.WORKSPACE_ERROR_LOG
if (log) {
  process.on('uncaughtExceptionMonitor', error => {
    try {
      fs.appendFileSync(log, String(error.stack || error) + '\n')
    } catch {}
  })
}
