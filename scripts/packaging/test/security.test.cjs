const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const vm = require('node:vm')
const { spawnSync } = require('node:child_process')
const { readArtifact } = require('../read-artifact.cjs')
const { trustedGit, git } = require('../trusted-git.cjs')
const pkg = require('../package.cjs')
const zip = require('../zip.cjs')
const ROOT = path.resolve(__dirname, '../../..')
function scratch(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'verifika-security-'))
  t.after(() => {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()))
    assert.match(path.basename(root), /^verifika-security-/)
    fs.rmSync(root, { recursive: true, force: true })
  })
  return root
}
function fixture(directory) {
  const entries = ['host.json', 'package.json', 'package-lock.json'].map(
    (name) => ({
      name,
      data: fs.readFileSync(path.join(ROOT, 'api', name)),
    })
  )
  entries.push({
    name: 'src/functions/verify.js',
    data: Buffer.from('// fixture'),
  })
  const lock = JSON.parse(entries[2].data)
  for (const [name, value] of Object.entries(lock.packages))
    if (name)
      entries.push({
        name: name + '/package.json',
        data: Buffer.from(JSON.stringify({ version: value.version })),
      })
  const sorted = zip.canonical(entries)
  const bytes = zip.encode(sorted)
  const manifest = {
    schemaVersion: 1,
    artifact: {
      name: 'verifika-backend.zip',
      bytes: bytes.length,
      sha256: pkg.sha(bytes),
    },
    source: { commit: 'a'.repeat(40), lockSha256: pkg.sha(entries[2].data) },
    files: pkg.metadata(sorted),
  }
  fs.writeFileSync(path.join(directory, 'verifika-backend.zip'), bytes)
  fs.writeFileSync(
    path.join(directory, 'manifest.json'),
    JSON.stringify(manifest)
  )
  return { bytes, manifest }
}
function cli(directory, extra = []) {
  return spawnSync(
    process.execPath,
    [
      path.join(ROOT, 'scripts/packaging/package.cjs'),
      'verify',
      directory,
      ...extra,
    ],
    {
      encoding: 'utf8',
      cwd: ROOT,
    }
  )
}
test('CLI verifica carpeta externa con espacios sin alterar archivos', (t) => {
  const root = scratch(t),
    directory = path.join(root, 'download with spaces')
  fs.mkdirSync(directory)
  const before = fixture(directory)
  const result = cli(directory)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(JSON.parse(result.stdout).verified, true)
  assert.deepEqual(readArtifact(directory), {
    zip: before.bytes,
    manifest: before.manifest,
  })
  assert.equal(cli(path.relative(ROOT, directory)).status, 1) // traversal rejected
})
test('lector rechaza entradas invalidas y componentes parent', (t) => {
  const root = scratch(t)
  for (const input of [
    undefined,
    '',
    1,
    '\0',
    path.join(root, 'child') + path.sep + '..',
  ])
    assert.throws(() => readArtifact(input), /UNSAFE_ARTIFACT_DIRECTORY/)
})
test('nombres fijos: no admite rutas de archivo ni segundo argumento', (t) => {
  const root = scratch(t)
  fixture(root)
  assert.throws(
    () => readArtifact(path.join(root, 'manifest.json')),
    /UNSAFE_ARTIFACT_DIRECTORY/
  )
  assert.equal(cli(root, ['other.json']).status, 1)
})
for (const name of ['verifika-backend.zip', 'manifest.json']) {
  test('rechaza directorio en lugar de ' + name, (t) => {
    const root = scratch(t)
    fixture(root)
    fs.unlinkSync(path.join(root, name))
    fs.mkdirSync(path.join(root, name))
    assert.throws(() => readArtifact(root), /UNSAFE_ARTIFACT_FILE/)
  })
  test('rechaza enlace de archivo ' + name, (t) => {
    const root = scratch(t),
      inside = path.join(root, 'inside'),
      outside = path.join(root, 'inside-other')
    fs.mkdirSync(inside)
    fs.mkdirSync(outside)
    fixture(inside)
    fixture(outside)
    fs.unlinkSync(path.join(inside, name))
    try {
      fs.symlinkSync(path.join(outside, name), path.join(inside, name), 'file')
    } catch (error) {
      if (error.code === 'EPERM') {
        t.skip('File symlink privilege unavailable')
        return
      }
      throw error
    }
    assert.throws(() => readArtifact(inside), /UNSAFE_ARTIFACT_FILE/)
  })
}
test('rechaza junction o symlink de directorio incluso en un ancestro', (t) => {
  const root = scratch(t),
    outside = path.join(root, 'real'),
    linked = path.join(root, 'linked')
  fs.mkdirSync(outside)
  fs.mkdirSync(path.join(outside, 'nested'))
  fixture(path.join(outside, 'nested'))
  fs.symlinkSync(
    outside,
    linked,
    process.platform === 'win32' ? 'junction' : 'dir'
  )
  assert.throws(
    () => readArtifact(path.join(linked, 'nested')),
    /UNSAFE_ARTIFACT_DIRECTORY/
  )
})
test('CLI sanea errores de parser y archivo ausente', (t) => {
  const root = scratch(t)
  fixture(root)
  const sentinel = 'PRIVATE_FIXTURE_NEVER_LOG'
  fs.writeFileSync(path.join(root, 'manifest.json'), sentinel)
  let result = cli(root)
  assert.equal(result.status, 1)
  assert.equal(result.stderr.trim(), 'PACKAGING_FAILED')
  assert.equal((result.stdout + result.stderr).includes(sentinel), false)
  fs.unlinkSync(path.join(root, 'manifest.json'))
  result = cli(root)
  assert.equal(result.status, 1)
  assert.equal(result.stderr.includes(root), false)
})
test('CLI conserva rechazo por integridad del ZIP y manifiesto', (t) => {
  const root = scratch(t)
  const { manifest } = fixture(root)
  fs.appendFileSync(path.join(root, 'verifika-backend.zip'), 'changed')
  assert.match(cli(root).stderr, /ARTIFACT_MISMATCH/)
  fixture(root)
  manifest.files = []
  fs.writeFileSync(path.join(root, 'manifest.json'), JSON.stringify(manifest))
  assert.match(cli(root).stderr, /MANIFEST_FILES_MISMATCH/)
})
function policy(platform, overrides = {}) {
  const paths = platform === 'win32' ? path.win32 : path.posix
  const executable =
    platform === 'win32'
      ? 'C:\\Program Files\\Git\\cmd\\git.exe'
      : '/usr/bin/git'
  const calls = []
  const filesystem = {
    constants: { X_OK: 1 },
    existsSync: () => true,
    lstatSync: (file) => ({
      isSymbolicLink: () => false,
      isFile: () => file === executable,
      isDirectory: () => file !== executable,
      uid: 0,
      mode: 0o755,
    }),
    realpathSync: (file) => file,
    accessSync: () => {},
    ...overrides,
  }
  const module = { exports: {} }
  vm.runInNewContext(
    fs.readFileSync(path.join(__dirname, '../trusted-git.cjs'), 'utf8'),
    {
      module,
      __dirname,
      process: {
        platform,
        env: { PATH: '/attacker', GIT_EXECUTABLE: '/attacker/git' },
      },
      require: (name) => {
        if (name === 'node:fs') return filesystem
        if (name === 'node:path') return paths
        if (name === 'node:child_process')
          return {
            spawnSync: (...args) => {
              calls.push(args)
              return { status: 0, stdout: 'ok' }
            },
          }
        if (name === './zip.cjs') return zip
        throw new Error('UNEXPECTED_IMPORT')
      },
    }
  )
  return { ...module.exports, calls, executable }
}
for (const platform of ['linux', 'win32']) {
  test('politica Git explicita sin PATH en ' + platform, () => {
    const p = policy(platform)
    assert.equal(p.trustedGit(), p.executable)
    p.git(['rev-parse', 'HEAD'])
    assert.equal(p.calls[0][0], p.executable)
    assert.equal(p.calls[0][2].shell, false)
  })
  test('Git inexistente y enlaces fallan cerrado en ' + platform, () => {
    assert.throws(
      () => policy(platform, { existsSync: () => false }).trustedGit(),
      /TRUSTED_GIT_NOT_FOUND/
    )
    assert.throws(
      () =>
        policy(platform, {
          lstatSync: () => ({ isSymbolicLink: () => true }),
        }).trustedGit(),
      /UNTRUSTED_GIT_PATH/
    )
  })
}
test('Git Linux rechaza propietario o permisos inseguros', () => {
  for (const state of [
    { uid: 1000, mode: 0o755 },
    { uid: 0, mode: 0o777 },
  ])
    assert.throws(
      () =>
        policy('linux', {
          lstatSync: () => ({
            isSymbolicLink: () => false,
            isFile: () => true,
            isDirectory: () => true,
            ...state,
          }),
        }).trustedGit(),
      /UNTRUSTED_GIT_PATH/
    )
})
test('no hay fallback para plataformas no admitidas', () => {
  assert.throws(() => policy('other').trustedGit(), /GIT_PLATFORM_UNSUPPORTED/)
})
test('Git real ignora PATH y conserva salida binaria para blobs', () => {
  assert.equal(path.isAbsolute(trustedGit()), true)
  const result = git(['rev-parse', 'HEAD'], {
    env: { ...process.env, PATH: '' },
  }).trim()
  assert.match(result, /^[a-f0-9]{40}$/)
  assert.ok(
    Buffer.isBuffer(
      git(['cat-file', 'blob', 'HEAD:api/package.json'], { encoding: null })
    )
  )
})
test('CI mantiene instalacion sin scripts, condiciones y ejecutable compartido', () => {
  const yaml = fs.readFileSync(path.join(ROOT, 'azure-pipelines.yml'), 'utf8')
  assert.match(yaml, /npm ci --ignore-scripts --no-audit --no-fund/)
  assert.match(yaml, /ne\(variables\['Build.Reason'\], 'PullRequest'\)/)
  for (const file of [
    'scripts/ci-package.cjs',
    'scripts/packaging/package.cjs',
  ]) {
    const source = fs.readFileSync(path.join(ROOT, file), 'utf8')
    assert.match(source, /require\('[^']*trusted-git\.cjs'\)/)
    assert.doesNotMatch(source, /(?:execFileSync|spawnSync|run)\('git'/)
  }
})

function reader(overrides = {}) {
  let reads = 0,
    closes = 0,
    opens = 0
  const stat = {
    isFile: () => true,
    isSymbolicLink: () => false,
    dev: 1,
    ino: 2,
  }
  const filesystem = {
    constants: { O_RDONLY: 0, O_NOFOLLOW: 1, O_NONBLOCK: 2 },
    lstatSync: (file) =>
      file.endsWith('.zip') || file.endsWith('.json')
        ? stat
        : { isDirectory: () => true, isSymbolicLink: () => false },
    realpathSync: (file) => file,
    openSync: () => {
      opens++
      return 7
    },
    fstatSync: () => stat,
    readFileSync: () => {
      reads++
      return Buffer.from('{}')
    },
    closeSync: () => {
      closes++
    },
    ...overrides,
  }
  const module = { exports: {} }
  vm.runInNewContext(
    fs.readFileSync(path.join(__dirname, '../read-artifact.cjs'), 'utf8'),
    {
      module,
      require: (name) => {
        if (name === 'node:fs') return filesystem
        if (name === 'node:path') return path.posix
        if (name === './zip.cjs') return zip
        throw new Error('UNEXPECTED_IMPORT')
      },
    }
  )
  return { ...module.exports, counts: () => ({ reads, closes, opens }) }
}
for (const name of ['verifika-backend.zip', 'manifest.json']) {
  test('lector simulado bloquea symlink ' + name + ' antes de leerlo', () => {
    const r = reader({
      lstatSync: (file) => ({
        isFile: () => true,
        isDirectory: () => true,
        isSymbolicLink: () => file.endsWith('/' + name),
        dev: 1,
        ino: 2,
      }),
    })
    assert.throws(() => r.readArtifact('/downloads'), /UNSAFE_ARTIFACT_FILE/)
    assert.equal(r.counts().reads, name.endsWith('.zip') ? 0 : 1)
  })
}
test('contencion canonica rechaza directorio hermano con prefijo similar', () => {
  const r = reader({
    realpathSync: (file) =>
      file.endsWith('.zip') ? '/downloads-other/verifika-backend.zip' : file,
  })
  assert.throws(() => r.readArtifact('/downloads'), /UNSAFE_ARTIFACT_FILE/)
  assert.deepEqual(r.counts(), { reads: 0, opens: 0, closes: 0 })
})
test('cambio de archivo entre validacion y apertura falla y cierra descriptor', () => {
  const r = reader({
    fstatSync: () => ({ isFile: () => true, dev: 1, ino: 99 }),
  })
  assert.throws(() => r.readArtifact('/downloads'), /UNSAFE_ARTIFACT_FILE/)
  assert.deepEqual(r.counts(), { reads: 0, opens: 1, closes: 1 })
})
test('error de lectura siempre cierra descriptor', () => {
  const r = reader({
    readFileSync: () => {
      throw new Error('READ_FAILED')
    },
  })
  assert.throws(() => r.readArtifact('/downloads'), /READ_FAILED/)
  assert.equal(r.counts().closes, 1)
})
