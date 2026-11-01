'use strict'
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { spawnSync } = require('node:child_process')
const { check, safeName, encode, decode, walk, extract } = require('./zip.cjs')
const ROOT = path.resolve(__dirname, '../..')
const sha = (data) => crypto.createHash('sha256').update(data).digest('hex')
function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 180000,
    maxBuffer: 16 * 1024 * 1024,
    ...options,
  })
  // No propagar stderr, stdout, URLs ni entorno en errores.
  check(!result.error && result.status === 0, 'SUBPROCESS_FAILED')
  return result.stdout
}
function git(args, options) {
  return run('git', args, options)
}
function cleanEnv(home) {
  const env = {
    HOME: home,
    USERPROFILE: home,
    TEMP: home,
    TMP: home,
    TMPDIR: home,
    NODE_ENV: 'production',
  }
  for (const key of [
    'PATH',
    'SystemRoot',
    'SYSTEMROOT',
    'WINDIR',
    'COMSPEC',
    'PATHEXT',
  ]) {
    if (process.env[key]) env[key] = process.env[key]
  }
  return env
}
function npmCli() {
  const candidates = [
    path.join(
      path.dirname(process.execPath),
      'node_modules/npm/bin/npm-cli.js'
    ),
  ]
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    candidates.push(path.join(dir, 'node_modules/npm/bin/npm-cli.js'))
    const executable = path.join(dir, 'npm')
    if (fs.existsSync(executable)) candidates.push(fs.realpathSync(executable))
  }
  const file = candidates.find(
    (p) => fs.existsSync(p) && fs.statSync(p).isFile()
  )
  check(file, 'NPM_NOT_FOUND')
  return file
}
function installationScripts(pkg) {
  return ['preinstall', 'install', 'postinstall', 'prepare'].some(
    (key) => pkg.scripts?.[key]
  )
}
function validateLock(lock) {
  check(
    lock.lockfileVersion === 3 && lock.packages && lock.packages[''],
    'LOCK_FORMAT'
  )
  for (const [name, pkg] of Object.entries(lock.packages)) {
    if (!name) continue
    safeName(name)
    check(
      name.startsWith('node_modules/') && !pkg.link && !pkg.hasInstallScript,
      'LOCK_UNSUPPORTED_PACKAGE'
    )
    check(
      !pkg.os && !pkg.cpu && !pkg.optional,
      'PLATFORM_DEPENDENCY_REQUIRES_REVIEW'
    )
    let url
    try {
      url = new URL(pkg.resolved)
    } catch {
      throw new Error('LOCK_REGISTRY')
    }
    check(
      url.origin === 'https://registry.npmjs.org' &&
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash &&
        /^sha512-[A-Za-z0-9+/]+=*$/.test(pkg.integrity || ''),
      'LOCK_REGISTRY'
    )
  }
}
// Herramienta CLI de decodificacion de logs, no runtime. Revisada en 5.27.0.
// No permitir scripts globalmente ni eliminar archivos de node_modules instalado.
const MSAL_AUXILIARY = new Set([
  'node_modules/@azure/msal-browser/scripts/README.md',
  'node_modules/@azure/msal-browser/scripts/decode-logs.cjs',
])
// Ejemplos JSDoc PEM con cuerpo "..."; archivos de fuente/tipos, no runtime.
// Mantener todos los demas archivos y revisar de nuevo al actualizar MSAL Node.
const MSAL_NODE_DOCUMENTARY = new Set([
  'node_modules/@azure/msal-node/src/config/Configuration.ts',
  'node_modules/@azure/msal-node/types/config/Configuration.d.ts',
])
function omitReviewedAuxiliary(entries, lock) {
  if (entries.some((entry) => MSAL_AUXILIARY.has(entry.name)))
    check(
      lock.packages['node_modules/@azure/msal-browser']?.version === '5.27.0',
      'MSAL_AUXILIARY_REQUIRES_REVIEW'
    )
  if (entries.some((entry) => MSAL_NODE_DOCUMENTARY.has(entry.name)))
    check(
      lock.packages['node_modules/@azure/msal-node']?.version === '7.1.2',
      'MSAL_NODE_DOCUMENTARY_REQUIRES_REVIEW'
    )
  return entries.filter(
    (entry) =>
      !MSAL_AUXILIARY.has(entry.name) && !MSAL_NODE_DOCUMENTARY.has(entry.name)
  )
}
function allowed(name) {
  if (name === 'node_modules/.bin' || name.startsWith('node_modules/.bin/'))
    return false
  const parts = name.split('/')
  if (
    parts.some((p) =>
      /^(\.env($|\.)|local\.settings($|\.)|\.npmrc$|\.git$|tests?$|__tests__$|fixtures$|scripts$|\.vscode$|\.azure$)/i.test(
        p
      )
    ) ||
    /\.(pem|key|pfx|p12|log|tmp|node)$/i.test(name)
  )
    return false
  return (
    ['host.json', 'package.json', 'package-lock.json'].includes(name) ||
    /^src\/(functions|lib)\/[A-Za-z0-9_/-]+\.js$/.test(name) ||
    name.startsWith('node_modules/')
  )
}
function inspect(entries, requireDependencies = true) {
  check(
    entries.every((e) => allowed(e.name)),
    'FORBIDDEN_CONTENT'
  )
  for (const e of entries) {
    const text = e.data.toString('utf8')
    check(
      !/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(text) &&
        !/\bAIza[A-Za-z0-9_-]{35}\b/.test(text) &&
        !/\bAccountKey=[A-Za-z0-9+/]{20,}={0,2}/.test(text) &&
        !/\b(?:GEMINI_API_KEY|TAVILY_API_KEY)\s*[:=]\s*["'][^"']+["']/.test(
          text
        ),
      'SENSITIVE_CONTENT'
    )
  }
  const map = new Map(entries.map((e) => [e.name, e.data]))
  for (const file of [
    'host.json',
    'package.json',
    'package-lock.json',
    'src/functions/verify.js',
  ]) {
    check(map.has(file), 'MISSING_REQUIRED_FILE')
  }
  const host = JSON.parse(map.get('host.json'))
  const pkg = JSON.parse(map.get('package.json'))
  const lock = JSON.parse(map.get('package-lock.json'))
  check(
    host.version === '2.0' && pkg.main === 'src/functions/*.js',
    'FUNCTIONS_LAYOUT'
  )
  check(!installationScripts(pkg), 'INSTALL_SCRIPTS_REQUIRE_REVIEW')
  validateLock(lock)
  for (const e of entries.filter(
    (e) =>
      e.name.startsWith('node_modules/') && e.name.endsWith('/package.json')
  )) {
    check(
      !installationScripts(JSON.parse(e.data)),
      'INSTALL_SCRIPTS_REQUIRE_REVIEW'
    )
  }
  if (requireDependencies) {
    for (const [name, dependency] of Object.entries(lock.packages)) {
      if (!name || dependency.dev) continue
      check(map.has(name + '/package.json'), 'DEPENDENCY_MISSING')
      check(
        JSON.parse(map.get(name + '/package.json')).version ===
          dependency.version,
        'DEPENDENCY_VERSION'
      )
    }
    for (const e of entries.filter((e) => e.name.startsWith('node_modules/'))) {
      check(
        Object.keys(lock.packages).some(
          (name) =>
            name && !lock.packages[name].dev && e.name.startsWith(name + '/')
        ),
        'UNLOCKED_DEPENDENCY'
      )
    }
  }
  // Dependencias puramente JavaScript: rechazar binarios nativos hasta validar Linux.
  return { pkg, lock }
}
function metadata(entries) {
  return entries.map((e) => ({
    path: e.name,
    bytes: e.data.length,
    sha256: sha(e.data),
    mode: '100644',
  }))
}
function verify(zip, manifest) {
  check(
    manifest.schemaVersion === 1 &&
      manifest.artifact?.name === 'verifika-backend.zip',
    'MANIFEST_FORMAT'
  )
  check(
    manifest.artifact.bytes === zip.length &&
      manifest.artifact.sha256 === sha(zip),
    'ARTIFACT_MISMATCH'
  )
  const entries = decode(zip)
  inspect(entries)
  check(
    JSON.stringify(manifest.files) === JSON.stringify(metadata(entries)),
    'MANIFEST_FILES_MISMATCH'
  )
  check(/^[a-f0-9]{40}$/.test(manifest.source?.commit || ''), 'MANIFEST_SOURCE')
  check(
    manifest.source.lockSha256 ===
      sha(entries.find((e) => e.name === 'package-lock.json').data),
    'MANIFEST_LOCK'
  )
  return entries
}
function loadCheck(root, env) {
  const script = path.join(__dirname, 'load-check.cjs')
  const output = run(
    process.execPath,
    [
      '--permission',
      '--allow-fs-read=' + root,
      '--allow-fs-read=' + script,
      script,
      root,
    ],
    { cwd: root, env }
  )
  check(output.includes('MODULE_LOAD_OK'), 'MODULE_LOAD_FAILED')
}
function build() {
  check(process.versions.node.split('.')[0] === '24', 'NODE_24_REQUIRED')
  check(!git(['status', '--porcelain', '--', 'api']).trim(), 'DIRTY_API')
  const commit = git(['rev-parse', 'HEAD']).trim()
  const records = git(['ls-tree', '-r', 'HEAD', '--', 'api']).trim().split('\n')
  const source = []
  for (const record of records) {
    const match = /^([0-9]+) blob ([a-f0-9]+)\tapi\/(.+)$/.exec(record)
    check(match, 'SOURCE_TREE')
    const [, mode, object, name] = match
    // Nunca leer el ejemplo de configuracion, ni archivos locales.
    if (name === 'local.settings.json.example') continue
    check(
      mode === '100644' && allowed(name) && !name.startsWith('node_modules/'),
      'SOURCE_NOT_ALLOWLISTED'
    )
    source.push({
      name,
      data: git(['cat-file', 'blob', object], { encoding: null }),
    })
  }
  const { lock } = inspect(source, false)
  const outputParent = path.join(ROOT, 'artifacts', 'packages')
  for (const directory of [path.join(ROOT, 'artifacts'), outputParent]) {
    if (fs.existsSync(directory))
      check(!fs.lstatSync(directory).isSymbolicLink(), 'UNSAFE_DIRECTORY')
    else fs.mkdirSync(directory)
  }
  check(
    !fs.lstatSync(path.join(ROOT, 'artifacts')).isSymbolicLink() &&
      !fs.lstatSync(outputParent).isSymbolicLink(),
    'UNSAFE_DIRECTORY'
  )
  const output = fs.mkdtempSync(path.join(outputParent, 'build-'))
  const stage = path.join(output, 'stage')
  const home = path.join(output, 'isolated-home')
  fs.mkdirSync(stage)
  fs.mkdirSync(home)
  const env = cleanEnv(home)
  for (const e of source) {
    safeName(e.name)
    const target = path.join(stage, e.name)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, e.data, { flag: 'wx' })
  }
  const npm = npmCli()
  const userConfig = path.join(home, 'user.npmrc'),
    globalConfig = path.join(home, 'global.npmrc')
  fs.writeFileSync(userConfig, '')
  fs.writeFileSync(globalConfig, '')
  const config = [
    '--userconfig=' + userConfig,
    '--globalconfig=' + globalConfig,
    '--registry=https://registry.npmjs.org',
    '--cache=' + path.join(home, 'cache'),
  ]
  const npmVersion = run(process.execPath, [npm, '--version'], { env }).trim()
  run(
    process.execPath,
    [
      npm,
      'ci',
      '--omit=dev',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      ...config,
    ],
    { cwd: stage, env }
  )
  run(
    process.execPath,
    [npm, 'ls', '--omit=dev', '--all', '--json', ...config],
    { cwd: stage, env }
  )
  let entries = omitReviewedAuxiliary(
    walk(stage, '', { omitNpmBin: true }).filter(
      (e) => e.name !== 'node_modules/.package-lock.json'
    ),
    lock
  )
  inspect(entries)
  for (const original of source) {
    check(
      entries.find((e) => e.name === original.name)?.data.equals(original.data),
      'SOURCE_CHANGED'
    )
  }
  for (const [name, pkg] of Object.entries(lock.packages)) {
    if (!name || pkg.dev) continue
    const installed = JSON.parse(
      fs.readFileSync(path.join(stage, name, 'package.json'))
    )
    check(installed.version === pkg.version, 'DEPENDENCY_VERSION')
  }
  for (const e of source.filter((e) => e.name.endsWith('.js'))) {
    run(process.execPath, ['--check', path.join(stage, e.name)], { env })
  }
  loadCheck(stage, env)
  // Metadato interno de npm: no necesario en runtime, puede variar entre versiones.
  entries = entries.filter((e) => e.name !== 'node_modules/.package-lock.json')
  const zip = encode(entries)
  const manifest = {
    schemaVersion: 1,
    createdAt: new Date().toISOString(),
    source: {
      repository: 'IngSoftware-Backend',
      commit,
      apiTree: git(['rev-parse', 'HEAD:api']).trim(),
      workingTreeDirty: Boolean(git(['status', '--porcelain']).trim()),
      lockSha256: sha(source.find((e) => e.name === 'package-lock.json').data),
    },
    tools: {
      node: process.version,
      npm: npmVersion,
      platform: process.platform,
      arch: process.arch,
      loadCheckerSha256: sha(
        fs.readFileSync(path.join(__dirname, 'load-check.cjs'))
      ),
      packagerSha256: sha(fs.readFileSync(__filename)),
      zipWriterSha256: sha(fs.readFileSync(path.join(__dirname, 'zip.cjs'))),
    },
    format: {
      method: 'STORE',
      timestamp: '1980-01-01T00:00:00',
      permissions: '100644',
      zip64: false,
    },
    dependencies: Object.entries(lock.packages)
      .filter(([name, p]) => name && !p.dev)
      .map(([name, p]) => ({
        path: name,
        version: p.version,
        integrity: p.integrity,
      })),
    artifact: {
      name: 'verifika-backend.zip',
      bytes: zip.length,
      sha256: sha(zip),
    },
    files: metadata(entries),
  }
  verify(zip, manifest)
  fs.writeFileSync(path.join(output, 'verifika-backend.zip'), zip, {
    flag: 'wx',
  })
  fs.writeFileSync(
    path.join(output, 'manifest.json'),
    JSON.stringify(manifest, null, 2) + '\n',
    { flag: 'wx' }
  )
  const extracted = extract(zip, output)
  check(
    JSON.stringify(metadata(walk(extracted))) ===
      JSON.stringify(manifest.files),
    'EXTRACTION_MISMATCH'
  )
  loadCheck(extracted, env)
  return {
    output,
    ...manifest.artifact,
    files: entries.length,
    sourceCommit: commit,
    extracted,
  }
}
if (require.main === module) {
  try {
    if (process.argv[2] === 'build')
      console.log(JSON.stringify(build(), null, 2))
    else if (process.argv[2] === 'verify' && process.argv.length === 5) {
      const zip = fs.readFileSync(process.argv[3])
      const manifest = JSON.parse(fs.readFileSync(process.argv[4], 'utf8'))
      const entries = verify(zip, manifest)
      console.log(
        JSON.stringify({
          verified: true,
          files: entries.length,
          ...manifest.artifact,
        })
      )
    } else throw new Error('USAGE_BUILD_OR_VERIFY_ZIP_MANIFEST')
  } catch (error) {
    // Solo codigos propios. Errores de parser/OS pueden contener datos del archivo.
    console.error(
      /^[A-Z][A-Z0-9_]+$/.test(error.message)
        ? error.message
        : 'PACKAGING_FAILED'
    )
    process.exitCode = 1
  }
}
module.exports = {
  sha,
  cleanEnv,
  validateLock,
  allowed,
  omitReviewedAuxiliary,
  loadCheck,
  inspect,
  metadata,
  verify,
  build,
}
