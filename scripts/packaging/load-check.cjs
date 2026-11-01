'use strict'
// Carga real del SDK y modulos, sin host Azure ni invocacion del handler.
// El padre elimina credenciales; Node restringe filesystem y subprocesos.
const fs = require('node:fs')
const path = require('node:path')
const root = path.resolve(process.argv[2])
// Impedir que una dependencia faltante se resuelva desde el repo o NODE_PATH.
const Module = require('node:module')
const originalResolve = Module._resolveFilename
Module._resolveFilename = function (request, ...args) {
  const resolved = originalResolve.call(this, request, ...args)
  if (!Module.isBuiltin(resolved)) {
    const relative = path.relative(root, fs.realpathSync(resolved))
    if (
      relative === '..' ||
      relative.startsWith('..' + path.sep) ||
      path.isAbsolute(relative)
    )
      throw new Error('EXTERNAL_DEPENDENCY_FORBIDDEN')
  }
  return resolved
}
const denyNetwork = () => {
  throw new Error('NETWORK_FORBIDDEN')
}
globalThis.fetch = denyNetwork
for (const name of ['node:http', 'node:https']) {
  const transport = require(name)
  transport.request = denyNetwork
  transport.get = denyNetwork
}
const net = require('node:net')
net.connect = denyNetwork
net.createConnection = denyNetwork
net.Socket.prototype.connect = denyNetwork
function load(directory) {
  for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, item.name)
    if (item.isDirectory()) load(file)
    else if (file.endsWith('.js')) require(file)
  }
}
require(path.join(root, 'node_modules/@azure/functions'))
const { ManagedIdentityCredential } = require(
  path.join(root, 'node_modules/@azure/identity')
)
const credential = new ManagedIdentityCredential({
  retryOptions: { maxRetries: 0 },
})
if (typeof credential.getToken !== 'function')
  throw new Error('IDENTITY_LOAD_FAILED')
// Solo construir: no solicitar token ni acceder al endpoint de identidad.
load(path.join(root, 'src'))
process.stdout.write('MODULE_LOAD_OK\n')
