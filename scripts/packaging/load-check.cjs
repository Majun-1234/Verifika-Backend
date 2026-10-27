'use strict'
// Carga real del SDK y modulos, sin host Azure ni invocacion del handler.
// El padre elimina credenciales; Node restringe filesystem y subprocesos.
const fs = require('node:fs')
const path = require('node:path')
const root = path.resolve(process.argv[2])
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
load(path.join(root, 'src'))
process.stdout.write('MODULE_LOAD_OK\n')
