const { test } = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const fs = require('node:fs')
const path = require('node:path')
function adapter(getToken) {
  const module = { exports: {} }
  let constructors = 0
  vm.runInNewContext(
    fs.readFileSync(
      path.join(__dirname, '../api/src/lib/quotaIdentity.js'),
      'utf8'
    ),
    {
      module,
      require(name) {
        assert.equal(name, '@azure/identity')
        return {
          ManagedIdentityCredential: class {
            constructor(options) {
              constructors++
              assert.equal(options.clientId, undefined)
              assert.equal(options.retryOptions.maxRetries, 0)
              assert.equal(
                options.loggingOptions.enableUnsafeSupportLogging,
                false
              )
            }
            getToken(scope, options) {
              assert.equal(scope, 'https://storage.azure.com/.default')
              return getToken(options.abortSignal)
            }
          },
        }
      },
    }
  )
  return { ...module.exports, count: () => constructors }
}
test('identidad: SDK explicito, reutiliza instancia y solicita token para cada operacion', async () => {
  let calls = 0
  const a = adapter(async (signal) => {
    assert.ok(signal instanceof AbortSignal)
    calls++
    return { token: 'SYNTHETICrn', expiresOnTimestamp: Date.now() + 60000 }
  })
  assert.equal(a.count(), 0)
  for (let i = 0; i < 2; i++)
    assert.equal(
      await a.quotaAuthorization(new AbortController().signal),
      'Bearer SYNTHETICrn'
    )
  assert.equal(a.count(), 1)
  assert.equal(calls, 2)
})
for (const value of [
  null,
  { token: '' },
  { token: 'x', expiresOnTimestamp: 0 },
  {
    token: 'x' + String.fromCharCode(13, 10) + 'y',
    expiresOnTimestamp: Date.now() + 60000,
  },
]) {
  test('identidad: token ausente, vencido o invalido se rechaza', async () => {
    const a = adapter(async () => value)
    await assert.rejects(a.quotaAuthorization(new AbortController().signal), {
      message: 'QUOTA_IDENTITY_UNAVAILABLE',
    })
  })
}
test('identidad: error SDK saneado', async () => {
  const a = adapter(async () => {
    throw new Error('SECRET_CANARY')
  })
  await assert.rejects(a.quotaAuthorization(new AbortController().signal), {
    message: 'QUOTA_IDENTITY_UNAVAILABLE',
  })
})
test('identidad: aborto acota SDK aunque no resuelva y no reintenta', async () => {
  let calls = 0
  const a = adapter(() => {
    calls++
    return new Promise(() => {})
  })
  const controller = new AbortController()
  const pending = a.quotaAuthorization(controller.signal)
  controller.abort()
  await assert.rejects(pending, { message: 'QUOTA_IDENTITY_UNAVAILABLE' })
  assert.equal(calls, 1)
})
test('identidad: se?al ya abortada no instancia SDK', async () => {
  const a = adapter(() => assert.fail('No SDK'))
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(a.quotaAuthorization(controller.signal))
  assert.equal(a.count(), 0)
})
