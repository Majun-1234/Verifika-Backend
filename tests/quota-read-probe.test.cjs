const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const source = fs.readFileSync(
  path.join(__dirname, '../api/src/functions/quotaReadProbe.js'),
  'utf8'
)
const url =
  'https://verifikargad7a.blob.core.windows.net/verifika-demo-control/quota.json'
const enabled = {
  VERIFIKA_QUOTA_READ_PROBE: '1',
  VERIFIKA_DEMO_ENABLED: 'false',
  VERIFIKA_DEMO_QUOTA_AUTH_MODE: 'managed-identity',
  VERIFIKA_DEMO_QUOTA_BLOB_URL: url,
  WEBSITE_SITE_NAME: 'verifika-api',
}
const state = { version: 1, enabled: false, limit: 10, used: 1, active: null }
function setup({ env = enabled, identity, fetchImpl, logger, uuid } = {}) {
  let hook,
    timeout,
    cleared = false
  const logs = [],
    requests = [],
    identityCalls = []
  vm.runInNewContext(source, {
    process: { env },
    AbortController,
    Buffer,
    setTimeout(fn, ms) {
      assert.equal(ms, 5000)
      timeout = fn
      return 1
    },
    clearTimeout() {
      cleared = true
    },
    console: {
      log(line) {
        logs.push(JSON.parse(line))
        logger?.()
      },
    },
    fetch: async (target, options) => {
      requests.push({ target, options })
      return fetchImpl
        ? fetchImpl(target, options)
        : new Response(JSON.stringify(state), {
            headers: { etag: '"synthetic"' },
          })
    },
    require(name) {
      if (name === '@azure/functions')
        return {
          app: {
            hook: {
              appStart(fn) {
                hook = fn
              },
            },
          },
        }
      if (name === 'node:crypto')
        return { randomUUID: uuid || (() => 'synthetic-run-id') }
      assert.equal(name, '../lib/quotaIdentity')
      return {
        quotaAuthorization: async (signal) => {
          identityCalls.push(signal)
          return identity ? identity(signal) : 'Bearer SYNTHETIC_SECRET'
        },
      }
    },
  })
  return {
    run: () => hook(),
    expire: () => timeout(),
    logs,
    requests,
    identityCalls,
    cleared: () => cleared,
  }
}
for (const flag of [undefined, '', '0', 'true']) {
  test('sonda desactivada sin flag exacto: ' + flag, async () => {
    const p = setup({ env: { ...enabled, VERIFIKA_QUOTA_READ_PROBE: flag } })
    await p.run()
    assert.equal(p.logs.length + p.requests.length + p.identityCalls.length, 0)
  })
}
for (const [key, value] of [
  ['VERIFIKA_DEMO_ENABLED', '1'],
  ['VERIFIKA_DEMO_ENABLED', undefined],
  ['VERIFIKA_DEMO_ENABLED', '0'],
  ['VERIFIKA_DEMO_QUOTA_AUTH_MODE', 'sas'],
  ['VERIFIKA_DEMO_QUOTA_AUTH_MODE', undefined],
  ['VERIFIKA_DEMO_QUOTA_BLOB_URL', url + '?sig=SYNTHETIC'],
  ['WEBSITE_SITE_NAME', 'another-app'],
]) {
  test(
    'sonda bloquea configuracion no admitida: ' + key + ' ' + value,
    async () => {
      const p = setup({ env: { ...enabled, [key]: value } })
      await p.run()
      assert.equal(p.logs[0].status, 'CONFIG_BLOCKED')
      assert.equal(p.requests.length + p.identityCalls.length, 0)
    }
  )
}
test('sonda hace un solo GET con MI, sin endpoint ni reservas; salida limitada', async () => {
  const p = setup()
  await Promise.all([p.run(), p.run()])
  await p.run()
  assert.equal(p.identityCalls.length, 1)
  assert.equal(p.requests.length, 1)
  const { target, options } = p.requests[0]
  assert.equal(target, url)
  assert.equal(options.method, 'GET')
  assert.equal(options.redirect, 'error')
  assert.equal(options.body, undefined)
  assert.equal(options.headers.Authorization, 'Bearer SYNTHETIC_SECRET')
  assert.equal(options.signal, p.identityCalls[0])
  assert.equal(p.logs.length, 1)
  assert.equal(p.logs[0].status, 'READ_OK')
  assert.deepEqual(
    Object.keys(p.logs[0]).sort(),
    [
      'event',
      'runId',
      'status',
      'tokenObtained',
      'httpStatus',
      'etagValid',
      'schemaValid',
      'expectedState',
    ].sort()
  )
  assert.equal(JSON.stringify(p.logs).includes('SYNTHETIC_SECRET'), false)
  assert.equal(p.cleared(), true)
})
for (const status of [401, 403, 404, 500, 302]) {
  test('sonda sanea error Storage ' + status, async () => {
    const p = setup({
      fetchImpl: async () => new Response('PRIVATE_BLOB_SECRET', { status }),
    })
    await p.run()
    assert.equal(p.logs[0].status, 'STORAGE_FAILED')
    assert.equal(p.logs[0].httpStatus, status)
    assert.equal(JSON.stringify(p.logs).includes('PRIVATE_BLOB_SECRET'), false)
    assert.equal(p.requests.length, 1)
  })
}
for (const stage of ['identity', 'fetch']) {
  test('sonda aisla excepcion privada: ' + stage, async () => {
    const fail = async () => {
      throw new Error('PRIVATE_SECRET')
    }
    const p = setup(
      stage === 'identity' ? { identity: fail } : { fetchImpl: fail }
    )
    await p.run()
    await p.run()
    assert.equal(p.logs.length, 1)
    assert.equal(
      p.logs[0].status,
      stage === 'identity' ? 'IDENTITY_FAILED' : 'STORAGE_FAILED'
    )
    assert.equal(JSON.stringify(p.logs).includes('PRIVATE_SECRET'), false)
  })
}
for (const body of [
  'invalid PRIVATE_SECRET',
  'x'.repeat(4097),
  JSON.stringify({ ...state, used: 2 }),
  JSON.stringify({ ...state, enabled: true }),
  JSON.stringify({ ...state, active: 'unknown' }),
  'null',
]) {
  test('sonda rechaza contenido invalido o estado distinto sin publicarlo', async () => {
    const p = setup({
      fetchImpl: async () => new Response(body, { headers: { etag: '"e"' } }),
    })
    await p.run()
    assert.equal(p.logs[0].status, 'INVALID_BLOB')
    assert.equal(p.logs[0].expectedState, false)
    assert.equal(JSON.stringify(p.logs).includes('PRIVATE_SECRET'), false)
  })
}
test('sonda no aprueba lectura sin ETag', async () => {
  const p = setup({
    fetchImpl: async () => new Response(JSON.stringify(state)),
  })
  await p.run()
  assert.equal(p.logs[0].status, 'INVALID_BLOB')
  assert.equal(p.logs[0].etagValid, false)
})
for (const stage of ['identity', 'fetch', 'body']) {
  test(
    'sonda timeout acotado aunque dependencia no responda: ' + stage,
    async () => {
      const hang = () => new Promise(() => {})
      const p = setup(
        stage === 'identity'
          ? { identity: hang }
          : {
              fetchImpl:
                stage === 'fetch'
                  ? hang
                  : async () => ({
                      status: 200,
                      headers: new Headers({ etag: '"e"' }),
                      body: { getReader: () => ({ read: hang }) },
                    }),
            }
      )
      const pending = p.run()
      await new Promise((resolve) => setImmediate(resolve))
      p.expire()
      await pending
      assert.equal(p.logs[0].status, 'TIMEOUT')
      assert.equal(p.identityCalls[0].aborted, true)
      assert.equal(p.cleared(), true)
    }
  )
}
test('sonda no impide arranque si falla logging o identificador', async () => {
  await setup({
    logger: () => {
      throw new Error('PRIVATE_SECRET')
    },
  }).run()
  const p = setup({
    uuid: () => {
      throw new Error('PRIVATE_SECRET')
    },
  })
  await p.run()
  assert.equal(p.requests.length, 0)
})
