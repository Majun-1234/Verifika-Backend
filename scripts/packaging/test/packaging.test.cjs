'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const zip = require('../zip.cjs')
const pkg = require('../package.cjs')
const ROOT = path.resolve(__dirname, '../../..')
function fixture() {
  const files = [
    'host.json',
    'package.json',
    'package-lock.json',
    'src/functions/verify.js',
  ]
  const entries = files.map((name) => ({
    name,
    data: fs.readFileSync(path.join(ROOT, 'api', name)),
  }))
  const lock = JSON.parse(entries[2].data)
  for (const [name, value] of Object.entries(lock.packages)) {
    if (name)
      entries.push({
        name: name + '/package.json',
        data: Buffer.from(JSON.stringify({ version: value.version })),
      })
  }
  return zip.canonical(entries)
}
function artifact(entries = fixture()) {
  const bytes = zip.encode(entries)
  const manifest = {
    schemaVersion: 1,
    artifact: {
      name: 'verifika-backend.zip',
      bytes: bytes.length,
      sha256: pkg.sha(bytes),
    },
    source: {
      commit: 'a'.repeat(40),
      lockSha256: pkg.sha(
        entries.find((e) => e.name === 'package-lock.json').data
      ),
    },
    files: pkg.metadata(entries),
  }
  return { bytes, manifest }
}
function scratch(t) {
  const parent = fs.mkdtempSync(
    path.join(os.tmpdir(), 'verifika-package-test-')
  )
  t.after(() => {
    const resolved = path.resolve(parent)
    assert.equal(path.dirname(resolved), path.resolve(os.tmpdir()))
    assert.match(path.basename(resolved), /^verifika-package-test-/)
    fs.rmSync(resolved, { recursive: true, force: true })
  })
  return parent
}
test('CRC32 y roundtrip ZIP canonico', () => {
  const a = artifact()
  assert.equal(zip.decode(a.bytes).length, fixture().length)
  assert.deepEqual(pkg.verify(a.bytes, a.manifest), fixture())
})
test('orden de entrada no altera ZIP', () =>
  assert.deepEqual(zip.encode(fixture()), zip.encode(fixture().reverse())))
for (const name of [
  '../secret',
  '/absolute',
  'C:/secret',
  'src\\file.js',
  'src//file.js',
  'src/./file.js',
  'src/NUL.js',
  'src/x:stream',
  'src/file.',
]) {
  test('rechaza ruta insegura ' + name, () =>
    assert.throws(
      () => zip.encode([{ name, data: Buffer.alloc(0) }]),
      /UNSAFE_PATH/
    )
  )
}
test('rechaza duplicados y colisiones por mayusculas', () => {
  assert.throws(
    () =>
      zip.encode([
        { name: 'a', data: Buffer.alloc(0) },
        { name: 'A', data: Buffer.alloc(0) },
      ]),
    /DUPLICATE_PATH/
  )
})
test('rechaza colision archivo/directorio', () => {
  assert.throws(
    () =>
      zip.encode([
        { name: 'a', data: Buffer.alloc(0) },
        { name: 'a/b', data: Buffer.alloc(0) },
      ]),
    /PATH_COLLISION/
  )
})
test('rechaza CRC alterado', () => {
  const a = artifact()
  a.bytes[30 + a.bytes.readUInt16LE(26)] ^= 1
  assert.throws(() => zip.decode(a.bytes), /CRC_MISMATCH/)
})
test('rechaza modo symlink de ZIP', () => {
  const a = artifact()
  const directory = a.bytes.readUInt32LE(a.bytes.length - 6)
  a.bytes.writeUInt32LE((0o120777 * 65536) >>> 0, directory + 38)
  assert.throws(() => zip.decode(a.bytes), /UNSAFE_MODE/)
})
test('rechaza ZIP truncado y bytes agregados', () => {
  const { bytes } = artifact()
  assert.throws(() => zip.decode(bytes.subarray(0, bytes.length - 1)))
  assert.throws(() => zip.decode(Buffer.concat([bytes, Buffer.from('extra')])))
})
test('rechaza discrepancia de nombre local/central', () => {
  const { bytes } = artifact()
  bytes[30] ^= 1
  assert.throws(() => zip.decode(bytes), /NON_CANONICAL_ZIP/)
})
test('rechaza SHA y listado alterados en manifiesto', () => {
  const a = artifact()
  a.manifest.artifact.sha256 = '0'.repeat(64)
  assert.throws(() => pkg.verify(a.bytes, a.manifest), /ARTIFACT_MISMATCH/)
  const b = artifact()
  b.manifest.files.pop()
  assert.throws(
    () => pkg.verify(b.bytes, b.manifest),
    /MANIFEST_FILES_MISMATCH/
  )
})
test('rechaza lock o commit inconsistente en manifiesto', () => {
  const a = artifact()
  a.manifest.source.lockSha256 = '0'.repeat(64)
  assert.throws(() => pkg.verify(a.bytes, a.manifest), /MANIFEST_LOCK/)
  a.manifest.source.commit = 'invalid'
  assert.throws(() => pkg.verify(a.bytes, a.manifest), /MANIFEST_SOURCE/)
})
test('rechaza secretos por nombre y archivos de desarrollo', () => {
  for (const name of [
    '.env',
    'local.settings.json',
    'src/lib/.env.local',
    'tests/test.js',
    'scripts/build.js',
    'node_modules/pkg/.npmrc',
    'node_modules/pkg/tests/a.js',
    'private.pem',
  ]) {
    assert.equal(pkg.allowed(name), false)
  }
})
test('host.json debe estar en la raiz', () => {
  assert.throws(
    () => pkg.inspect(fixture().filter((e) => e.name !== 'host.json')),
    /MISSING_REQUIRED_FILE/
  )
})
test('dependencias requeridas ausentes fallan', () => {
  assert.throws(
    () =>
      pkg.inspect(fixture().filter((e) => !e.name.startsWith('node_modules/'))),
    /DEPENDENCY_MISSING/
  )
})
test('dependencia no declarada falla', () => {
  assert.throws(
    () =>
      pkg.inspect([
        ...fixture(),
        { name: 'node_modules/unknown/index.js', data: Buffer.alloc(0) },
      ]),
    /UNLOCKED_DEPENDENCY/
  )
})
test('registro privado y scripts de instalacion fallan sin revelar valores', () => {
  const lock = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'api/package-lock.json'))
  )
  const dependency = Object.values(lock.packages)[1]
  dependency.resolved = 'https://user:FAKE_SECRET@private.invalid/a.tgz'
  assert.throws(
    () => pkg.validateLock(lock),
    (error) =>
      error.message === 'LOCK_REGISTRY' &&
      !error.message.includes('FAKE_SECRET')
  )
  dependency.resolved = 'https://registry.npmjs.org/a.tgz'
  dependency.hasInstallScript = true
  assert.throws(() => pkg.validateLock(lock), /LOCK_UNSUPPORTED_PACKAGE/)
})
test('entorno no hereda tokens o claves del proceso', () => {
  const key = 'VERIFIKA_PACKAGING_TEST_SECRET'
  process.env[key] = 'FAKE_SECRET'
  try {
    const env = pkg.cleanEnv('isolated')
    assert.equal(env[key], undefined)
    assert.equal(env.GEMINI_API_KEY, undefined)
    assert.equal(env.NPM_TOKEN, undefined)
    assert.equal(env.NODE_OPTIONS, undefined)
  } finally {
    delete process.env[key]
  }
})
test('extraccion conserva bytes y listado; no crea carpeta api', (t) => {
  const parent = scratch(t)
  const a = artifact()
  const extracted = zip.extract(a.bytes, parent)
  assert.deepEqual(pkg.metadata(zip.walk(extracted)), a.manifest.files)
  assert.equal(fs.existsSync(path.join(extracted, 'api')), false)
})
test('recorrido rechaza enlaces a directorios', (t) => {
  const parent = scratch(t)
  const target = path.join(parent, 'target')
  const source = path.join(parent, 'source')
  fs.mkdirSync(target)
  fs.mkdirSync(source)
  fs.symlinkSync(
    target,
    path.join(source, 'link'),
    process.platform === 'win32' ? 'junction' : 'dir'
  )
  assert.throws(() => zip.walk(source), /SYMLINK_FORBIDDEN/)
})
test('timestamps del filesystem no alteran bytes del ZIP', (t) => {
  const root = scratch(t)
  fs.writeFileSync(path.join(root, 'one'), 'content')
  const first = zip.encode(zip.walk(root))
  fs.utimesSync(path.join(root, 'one'), new Date(0), new Date())
  assert.deepEqual(zip.encode(zip.walk(root)), first)
})
test('detector preventivo rechaza clave privada sin mostrar contenido', () => {
  const entries = fixture()
  entries.push({
    name: 'src/lib/accidental.js',
    data: Buffer.from('-----BEGIN PRIVATE KEY-----\nFAKE_SECRET'),
  })
  assert.throws(
    () => pkg.inspect(entries),
    (error) => error.message === 'SENSITIVE_CONTENT'
  )
})
test('scripts de instalacion en paquete instalado requieren revision', () => {
  const entries = fixture()
  const dependency = entries.find(
    (e) => e.name === 'node_modules/cookie/package.json'
  )
  dependency.data = Buffer.from(
    JSON.stringify({ version: '0.7.2', scripts: { install: 'do-not-run' } })
  )
  assert.throws(() => pkg.inspect(entries), /INSTALL_SCRIPTS_REQUIRE_REVIEW/)
})
