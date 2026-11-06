const fs = require('node:fs')
const path = require('node:path')
const { check } = require('./zip.cjs')

// The operator explicitly selects the trusted input directory, including downloads
// outside the checkout. File names are fixed; neither comes from CLI input.
function readArtifact(directory) {
  check(
    typeof directory === 'string' &&
      directory.length > 0 &&
      !directory.includes('\0') &&
      !directory.split(/[\\/]/).includes('..'),
    'UNSAFE_ARTIFACT_DIRECTORY'
  )
  const root = path.resolve(directory)
  let current = root
  while (true) {
    const stat = fs.lstatSync(current)
    check(
      stat.isDirectory() && !stat.isSymbolicLink(),
      'UNSAFE_ARTIFACT_DIRECTORY'
    )
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  const canonicalRoot = fs.realpathSync(root)
  function read(name) {
    check(
      name === 'verifika-backend.zip' || name === 'manifest.json',
      'UNSAFE_ARTIFACT_FILE'
    )
    const file = path.join(canonicalRoot, name)
    const before = fs.lstatSync(file)
    check(before.isFile() && !before.isSymbolicLink(), 'UNSAFE_ARTIFACT_FILE')
    const canonicalFile = fs.realpathSync(file)
    check(
      path.dirname(canonicalFile) === canonicalRoot &&
        path.basename(canonicalFile) === name,
      'UNSAFE_ARTIFACT_FILE'
    )
    const fd = fs.openSync(
      canonicalFile,
      fs.constants.O_RDONLY |
        (fs.constants.O_NOFOLLOW || 0) |
        (fs.constants.O_NONBLOCK || 0)
    )
    try {
      const opened = fs.fstatSync(fd)
      check(
        opened.isFile() &&
          opened.dev === before.dev &&
          opened.ino === before.ino &&
          fs.realpathSync(file) === canonicalFile &&
          fs.realpathSync(root) === canonicalRoot,
        'UNSAFE_ARTIFACT_FILE'
      )
      return fs.readFileSync(fd)
    } finally {
      fs.closeSync(fd)
    }
  }
  return {
    zip: read('verifika-backend.zip'),
    manifest: JSON.parse(read('manifest.json').toString('utf8')),
  }
}
module.exports = { readArtifact }
