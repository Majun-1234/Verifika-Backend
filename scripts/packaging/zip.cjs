'use strict'
// ZIP32 STORE determinista: sin compresor externo, timestamps ni permisos del host.
// El lector acepta solo este subconjunto canonico; no es un extractor ZIP general.
const fs = require('node:fs')
const path = require('node:path')
const { crc32 } = require('node:zlib')
const MAX_BYTES = 64 * 1024 * 1024
function check(ok, code) {
  if (!ok) throw new Error(code)
}
function safeName(name) {
  check(
    typeof name === 'string' && name.length > 0 && name.length <= 500,
    'UNSAFE_PATH'
  )
  check(/^[A-Za-z0-9@_./+-]+$/.test(name), 'UNSAFE_PATH')
  check(
    name
      .split('/')
      .every(
        (p) =>
          p &&
          p !== '.' &&
          p !== '..' &&
          !p.endsWith('.') &&
          !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i.test(p)
      ),
    'UNSAFE_PATH'
  )
  return name
}
function canonical(entries) {
  check(entries.length > 0 && entries.length < 65535, 'ZIP_ENTRY_COUNT')
  const seen = new Set()
  const sorted = [...entries].sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0
  )
  for (const e of sorted) {
    safeName(e.name)
    const key = e.name.toLowerCase()
    check(!seen.has(key), 'DUPLICATE_PATH')
    seen.add(key)
    check(Buffer.isBuffer(e.data), 'ZIP_DATA')
  }
  for (const e of sorted) {
    const parts = e.name.toLowerCase().split('/')
    parts.pop()
    while (parts.length) {
      check(!seen.has(parts.join('/')), 'PATH_COLLISION')
      parts.pop()
    }
  }
  return sorted
}
function encode(entries) {
  const locals = [],
    central = []
  let offset = 0,
    total = 0
  for (const e of canonical(entries)) {
    total += e.data.length
    check(total <= MAX_BYTES, 'ZIP_SIZE_LIMIT')
    const name = Buffer.from(e.name)
    const crc = crc32(e.data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x800, 6)
    local.writeUInt16LE(33, 12) // 1980-01-01 00:00:00
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(e.data.length, 18)
    local.writeUInt32LE(e.data.length, 22)
    local.writeUInt16LE(name.length, 26)
    locals.push(local, name, e.data)
    const header = Buffer.alloc(46)
    header.writeUInt32LE(0x02014b50, 0)
    header.writeUInt16LE(0x314, 4) // Unix, version 2.0
    local.copy(header, 6, 4, 30)
    header.writeUInt32LE((0o100644 * 65536) >>> 0, 38)
    header.writeUInt32LE(offset, 42)
    central.push(header, name)
    offset += local.length + name.length + e.data.length
  }
  const directory = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, directory, end])
}
function decode(zip) {
  check(
    Buffer.isBuffer(zip) && zip.length >= 22 && zip.length <= MAX_BYTES * 2,
    'INVALID_ZIP'
  )
  const end = zip.length - 22
  check(zip.readUInt32LE(end) === 0x06054b50, 'INVALID_ZIP')
  const count = zip.readUInt16LE(end + 10)
  let cursor = zip.readUInt32LE(end + 16)
  const entries = []
  for (let i = 0; i < count; i++) {
    check(
      cursor + 46 <= end && zip.readUInt32LE(cursor) === 0x02014b50,
      'INVALID_ZIP'
    )
    const size = zip.readUInt32LE(cursor + 24)
    const nameLength = zip.readUInt16LE(cursor + 28)
    const local = zip.readUInt32LE(cursor + 42)
    check(cursor + 46 + nameLength <= end && local + 30 <= end, 'INVALID_ZIP')
    const name = zip
      .subarray(cursor + 46, cursor + 46 + nameLength)
      .toString('utf8')
    safeName(name)
    check(
      zip.readUInt32LE(cursor + 38) === (0o100644 * 65536) >>> 0,
      'UNSAFE_MODE'
    )
    const start = local + 30 + nameLength
    check(size <= MAX_BYTES && start + size <= end, 'INVALID_ZIP')
    const data = zip.subarray(start, start + size)
    check(crc32(data) === zip.readUInt32LE(cursor + 16), 'CRC_MISMATCH')
    entries.push({ name, data })
    cursor += 46 + nameLength
  }
  // Comprueba tambien cabeceras locales, offsets, flags, orden, ausencia de
  // cifrado, comentarios, prefijos, bytes ocultos y diferencias local/central.
  check(encode(entries).equals(zip), 'NON_CANONICAL_ZIP')
  return entries
}
function walk(root, prefix = '', { omitNpmBin = false } = {}) {
  check(
    fs.lstatSync(root).isDirectory() && !fs.lstatSync(root).isSymbolicLink(),
    'UNSAFE_DIRECTORY'
  )
  const entries = []
  for (const name of fs.readdirSync(root).sort()) {
    const relative = safeName(prefix + name)
    const file = path.join(root, name)
    const stat = fs.lstatSync(file)
    check(!stat.isSymbolicLink(), 'SYMLINK_FORBIDDEN')
    if (stat.isDirectory()) {
      // npm genera shims Windows o enlaces Unix aqui; no son modulos runtime.
      // Omitir antes de recorrer sus enlaces, sin aceptar enlaces en otros sitios.
      if (omitNpmBin && relative === 'node_modules/.bin') continue
      entries.push(...walk(file, relative + '/', { omitNpmBin }))
    } else {
      check(stat.isFile() && stat.nlink === 1, 'UNSAFE_FILE')
      entries.push({ name: relative, data: fs.readFileSync(file) })
    }
  }
  return canonical(entries)
}
function extract(zip, parent) {
  const entries = decode(zip) // Validar todo antes de escribir.
  check(!fs.lstatSync(parent).isSymbolicLink(), 'UNSAFE_DIRECTORY')
  const root = fs.mkdtempSync(path.join(parent, 'extracted-'))
  for (const e of entries) {
    const target = path.resolve(root, e.name)
    check(target.startsWith(root + path.sep), 'UNSAFE_PATH')
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, e.data, { flag: 'wx', mode: 0o644 })
  }
  return root
}
module.exports = { check, safeName, canonical, encode, decode, walk, extract }
