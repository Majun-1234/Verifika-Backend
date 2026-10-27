'use strict'
// Adaptador CI: construye con el commit real y prepara solo los dos archivos publicables.
// No publica ni despliega; la condicion de publicacion pertenece al YAML.
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { build, verify } = require('./packaging/package.cjs')
const { check } = require('./packaging/zip.cjs')
const ROOT = path.resolve(__dirname, '..')
function prepareDeployment(expectedCommit, outputRoot) {
  check(/^[a-f0-9]{40}$/.test(expectedCommit || ''), 'EXPECTED_COMMIT_REQUIRED')
  check(
    typeof outputRoot === 'string' && path.isAbsolute(outputRoot),
    'OUTPUT_ROOT_REQUIRED'
  )
  const git = (args) =>
    execFileSync('git', args, {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
  check(git(['rev-parse', 'HEAD']) === expectedCommit, 'CI_COMMIT_MISMATCH')
  check(git(['status', '--porcelain']) === '', 'DIRTY_CHECKOUT')
  check(
    fs.lstatSync(outputRoot).isDirectory() &&
      !fs.lstatSync(outputRoot).isSymbolicLink(),
    'UNSAFE_OUTPUT_ROOT'
  )
  const result = build() // Incluye instalacion aislada, sintaxis y carga del ZIP extraido.
  const zip = fs.readFileSync(path.join(result.output, 'verifika-backend.zip'))
  const manifestBytes = fs.readFileSync(
    path.join(result.output, 'manifest.json')
  )
  const manifest = JSON.parse(manifestBytes)
  verify(zip, manifest)
  check(
    result.sourceCommit === expectedCommit &&
      manifest.source.commit === expectedCommit,
    'CI_COMMIT_MISMATCH'
  )
  check(manifest.source.workingTreeDirty === false, 'DIRTY_CHECKOUT')
  const destination = path.join(outputRoot, 'backend-deployment')
  fs.mkdirSync(destination) // No reutilizar ni sobrescribir una carpeta anterior.
  fs.writeFileSync(path.join(destination, 'verifika-backend.zip'), zip, {
    flag: 'wx',
  })
  fs.writeFileSync(path.join(destination, 'manifest.json'), manifestBytes, {
    flag: 'wx',
  })
  check(
    fs.readdirSync(destination).sort().join(',') ===
      'manifest.json,verifika-backend.zip',
    'UNEXPECTED_ARTIFACT_FILES'
  )
  verify(
    fs.readFileSync(path.join(destination, 'verifika-backend.zip')),
    JSON.parse(fs.readFileSync(path.join(destination, 'manifest.json')))
  )
  return {
    sourceCommit: expectedCommit,
    files: result.files,
    bytes: result.bytes,
    sha256: result.sha256,
    node: manifest.tools.node,
    npm: manifest.tools.npm,
    platform: manifest.tools.platform,
    verified: true,
    extractedModulesLoaded: true,
  }
}
if (require.main === module) {
  try {
    console.log(
      JSON.stringify(
        prepareDeployment(
          process.env.EXPECTED_COMMIT,
          process.env.DEPLOYMENT_OUTPUT_ROOT
        ),
        null,
        2
      )
    )
  } catch (error) {
    console.error(
      /^[A-Z][A-Z0-9_]+$/.test(error.message)
        ? error.message
        : 'CI_PACKAGE_FAILED'
    )
    process.exitCode = 1
  }
}
module.exports = { prepareDeployment }
