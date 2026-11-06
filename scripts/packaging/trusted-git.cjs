const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { check } = require('./zip.cjs')
const ROOT = path.resolve(__dirname, '../..')

// Explicit installation policy, not PATH discovery or an environment override.
// Windows relies on the administrator-protected standard Program Files ACLs.
// Linux additionally verifies root ownership and denies group/other writes.
function trustedGit() {
  const candidates =
    process.platform === 'linux'
      ? ['/usr/bin/git']
      : process.platform === 'win32'
        ? [
            'C:\\Program Files\\Git\\cmd\\git.exe',
            'C:\\Program Files (x86)\\Git\\cmd\\git.exe',
          ]
        : []
  check(candidates.length > 0, 'GIT_PLATFORM_UNSUPPORTED')
  const executable = candidates.find((file) => fs.existsSync(file))
  check(executable, 'TRUSTED_GIT_NOT_FOUND')
  let current = executable
  while (true) {
    const stat = fs.lstatSync(current)
    check(!stat.isSymbolicLink(), 'UNTRUSTED_GIT_PATH')
    check(
      current === executable ? stat.isFile() : stat.isDirectory(),
      'UNTRUSTED_GIT_PATH'
    )
    if (process.platform === 'linux')
      check(stat.uid === 0 && (stat.mode & 0o022) === 0, 'UNTRUSTED_GIT_PATH')
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  check(fs.realpathSync(executable) === executable, 'UNTRUSTED_GIT_PATH')
  fs.accessSync(executable, fs.constants.X_OK)
  return executable
}
function git(args, options = {}) {
  const result = spawnSync(trustedGit(), args, {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 180000,
    maxBuffer: 16 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
    ...options,
    shell: false,
  })
  check(!result.error && result.status === 0, 'SUBPROCESS_FAILED')
  return result.stdout
}
module.exports = { git, trustedGit }
