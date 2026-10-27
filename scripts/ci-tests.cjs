// Agrupa los casos para el JUnit nativo: testsuites/testsuite/testcase.
const { suite } = require('node:test')
const { readdirSync } = require('node:fs')
const path = require('node:path')
const groups = [
  { directory: path.join(__dirname, '../tests'), prefix: '' },
  { directory: path.join(__dirname, 'packaging/test'), prefix: 'packaging/' },
]
for (const { directory, prefix } of groups) {
  const files = readdirSync(directory)
    .filter((name) => name.endsWith('.test.cjs'))
    .sort()
  if (files.length === 0)
    throw new Error('No se encontraron pruebas en un grupo obligatorio')
  for (const file of files)
    suite(prefix + file, () => require(path.join(directory, file)))
}
