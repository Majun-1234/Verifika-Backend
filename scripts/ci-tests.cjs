// Agrupa los casos para el JUnit nativo: testsuites/testsuite/testcase.
const { suite } = require('node:test')
const { readdirSync } = require('node:fs')
const path = require('node:path')
const directory = path.join(__dirname, '../tests')
const files = readdirSync(directory).filter((name) => name.endsWith('.test.cjs')).sort()
if (files.length === 0) throw new Error('No se encontraron pruebas')
for (const file of files) suite(file, () => require(path.join(directory, file)))
