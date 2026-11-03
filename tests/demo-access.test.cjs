const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const access = require('../api/src/lib/demoAccess')
// Credencial y SAS sinteticos: nunca se envian a la red.
const token = 'A'.repeat(43)
const env = {
  VERIFIKA_DEMO_ENABLED: '1',
  VERIFIKA_DEMO_QUOTA_AUTH_MODE: 'sas',
  VERIFIKA_DEMO_TOKEN_SHA256: createHash('sha256').update(token).digest('hex'),
  VERIFIKA_DEMO_EXPIRES_UTC: '2035-01-01T00:00:00Z',
  VERIFIKA_DEMO_QUOTA_BLOB_URL:
    'https://synthetic.blob.core.windows.net/verifika-demo-control/quota.json',
  VERIFIKA_DEMO_QUOTA_SAS:
    'sp=rw&sr=b&spr=https&se=2035-01-01T00%3A00%3A00Z&sig=SYNTHETIC',
}
const now = Date.parse('2030-01-01T00:00:00Z')
const request = (credential = token) => ({
  headers: new Headers(
    credential === null ? {} : { Authorization: 'Bearer ' + credential }
  ),
  json: async () => ({ text: 'Una afirmacion sintetica valida' }),
})
const config = () => access.authorizeDemo(request(), env, now)
function store(initial = {}) {
  let state = {
    version: 1,
    enabled: true,
    limit: 3,
    used: 0,
    active: null,
    ...initial,
  }
  let revision = 1
  const calls = []
  const fetchImpl = async (_url, options) => {
    calls.push(options)
    assert.equal(options.redirect, 'error')
    assert.ok(options.signal instanceof AbortSignal)
    if (options.method === 'GET')
      return new Response(JSON.stringify(state), {
        headers: { ETag: '"' + revision + '"' },
      })
    assert.equal(options.method, 'PUT')
    if (options.headers['If-Match'] !== '"' + revision + '"')
      return new Response(null, { status: 412 })
    state = JSON.parse(options.body)
    revision++
    return new Response(null, { status: 201 })
  }
  return {
    fetchImpl,
    calls,
    get state() {
      return state
    },
  }
}
function handler(
  settings = env,
  storage = store(),
  failAt,
  implementation = access
) {
  let registered
  const calls = []
  const errors = []
  const modules = {
    '@azure/functions': {
      app: {
        http: (_name, value) => {
          registered = value.handler
        },
      },
    },
    '../lib/demoAccess': {
      ...implementation,
      authorizeDemo: (req) => implementation.authorizeDemo(req, settings, now),
      reserveDemo: (cfg) =>
        implementation.reserveDemo(cfg, storage.fetchImpl, () => now),
      finishDemo: (reservation) =>
        implementation.finishDemo(reservation, storage.fetchImpl),
    },
    '../lib/providerHttp': require('../api/src/lib/providerHttp'),
    '../lib/evidencePreparation': require('../api/src/lib/evidencePreparation'),
    '../lib/claimExtraction': {
      extractClaim: async () => {
        calls.push('extract')
        if (failAt === 'extract') throw new Error('SECRET_CANARY')
        return {
          claim: 'Afirmacion',
          isLikelySatire: false,
          category: 'science',
          requiresOriginalSource: false,
        }
      },
    },
    '../lib/tavily': {
      searchSources: async (_claim, _signal, classification) => {
        calls.push('search')
        if (failAt === 'search') throw new Error('SECRET_CANARY')
        assert.equal(classification.category, 'science')
        return [
          { title: 'Fuente', url: 'https://example.org', content: 'Contenido' },
        ]
      },
    },
    '../lib/gemini': {
      analyzeClaim: async () => {
        calls.push('analyze')
        if (failAt === 'analyze') throw new Error('SECRET_CANARY')
        return {
          verdict: 'neutral',
          confidence: 0,
          explanation: 'Simulada',
          evidence: 'Simulada',
          sourceStances: [],
        }
      },
    },
  }
  vm.runInNewContext(
    fs.readFileSync(
      path.join(__dirname, '../api/src/functions/verify.js'),
      'utf8'
    ),
    {
      URL,
      require: (name) => {
        assert.ok(Object.hasOwn(modules, name))
        return modules[name]
      },
    }
  )
  return {
    calls,
    errors,
    run: (req = request()) =>
      registered(req, { error: (...args) => errors.push(args) }),
  }
}
for (const credential of [
  null,
  'B'.repeat(43),
  '',
  'short',
  'A'.repeat(1000),
]) {
  test(
    'demo: rechaza credencial ' + String(credential?.length ?? 'ausente'),
    async () => {
      const s = store()
      const h = handler(env, s)
      const response = await h.run(request(credential))
      assert.equal(response.status, 401)
      assert.equal(h.calls.length, 0)
      assert.equal(s.calls.length, 0)
      assert.equal(h.errors.length, 0)
      assert.equal(JSON.stringify(response).includes(token), false)
    }
  )
}
for (const key of Object.keys(env).filter(
  (key) => key !== 'VERIFIKA_DEMO_EXPIRES_UTC'
)) {
  test('demo: falta configuracion ' + key, async () => {
    const settings = { ...env }
    delete settings[key]
    const h = handler(settings)
    assert.equal((await h.run()).status, 503)
    assert.equal(h.calls.length, 0)
  })
}
for (const settings of [
  {},
  { ...env, VERIFIKA_DEMO_ENABLED: '0' },
  { ...env, VERIFIKA_DEMO_EXPIRES_UTC: '2020-01-01T00:00:00Z' },
  { ...env, VERIFIKA_DEMO_EXPIRES_UTC: '2035-02-30T00:00:00Z' },
  { ...env, VERIFIKA_DEMO_EXPIRES_UTC: '2035-01-01T00:00:00' },
  { ...env, VERIFIKA_DEMO_TOKEN_SHA256: token },
  { ...env, VERIFIKA_DEMO_QUOTA_BLOB_URL: 'http://127.0.0.1:10000/quota' },
  {
    ...env,
    VERIFIKA_DEMO_QUOTA_BLOB_URL:
      'https://synthetic.blob.core.windows.net/tfstate/quota.json',
  },
  {
    ...env,
    VERIFIKA_DEMO_QUOTA_SAS: env.VERIFIKA_DEMO_QUOTA_SAS.replace(
      'sp=rw',
      'sp=rwd'
    ),
  },
]) {
  test(
    'demo: configuracion cerrada o invalida ' + JSON.stringify(settings).length,
    async () => {
      const h = handler(settings)
      assert.equal((await h.run()).status, 503)
      assert.equal(h.calls.length, 0)
    }
  )
}
test('demo: expiracion exacta y revocacion del hash', () => {
  assert.throws(() =>
    access.authorizeDemo(
      request(),
      env,
      Date.parse(env.VERIFIKA_DEMO_EXPIRES_UTC)
    )
  )
  assert.throws(() =>
    access.authorizeDemo(
      request(),
      { ...env, VERIFIKA_DEMO_TOKEN_SHA256: '0'.repeat(64) },
      now
    )
  )
})
test('demo: autorizada conserva contrato, tres llamadas y libera reserva sin devolver cuota', async () => {
  const s = store()
  const h = handler(env, s)
  const response = await h.run()
  assert.equal(response.status, 200)
  assert.deepEqual(h.calls, ['extract', 'search', 'analyze'])
  assert.deepEqual(Object.keys(response.jsonBody).sort(), [
    'confidence',
    'evidence',
    'explanation',
    'sources',
    'verdict',
  ])
  assert.equal(s.state.used, 1)
  assert.equal(s.state.active, null)
  assert.equal(s.calls.length, 4)
})
test('demo: entrada invalida no reserva cuota', async () => {
  const s = store()
  const h = handler(env, s)
  const req = request()
  req.json = async () => ({ text: 'x' })
  assert.equal((await h.run(req)).status, 400)
  assert.equal(s.calls.length, 0)
  assert.equal(h.calls.length, 0)
})
for (const state of [
  { limit: 1, used: 1 },
  { active: '11111111-1111-1111-1111-111111111111' },
]) {
  test('demo: agotamiento o reserva persistente rechazan antes de proveedores', async () => {
    const h = handler(env, store(state))
    assert.equal((await h.run()).status, 429)
    assert.equal(h.calls.length, 0)
  })
}
test('demo: interruptor persistente deshabilitado', async () => {
  const h = handler(env, store({ enabled: false }))
  assert.equal((await h.run()).status, 503)
  assert.equal(h.calls.length, 0)
})
test('demo: CAS concurrente admite una sola reserva y no supera el ultimo cupo', async () => {
  const s = store({ limit: 1 })
  const attempts = await Promise.allSettled(
    Array.from({ length: 20 }, () =>
      access.reserveDemo(config(), s.fetchImpl, () => now)
    )
  )
  assert.equal(attempts.filter((r) => r.status === 'fulfilled').length, 1)
  assert.equal(s.state.used, 1)
  assert.equal(attempts.filter((r) => r.status === 'rejected').length, 19)
  await access.finishDemo(
    attempts.find((r) => r.status === 'fulfilled').value,
    s.fetchImpl
  )
  await assert.rejects(access.reserveDemo(config(), s.fetchImpl, () => now))
})
test('demo: errores de almacenamiento saneados, sin llamadas ni token en logs', async () => {
  const h = handler(env, {
    fetchImpl: async () => {
      throw new Error('SECRET_CANARY ' + token + env.VERIFIKA_DEMO_QUOTA_SAS)
    },
  })
  const response = await h.run()
  assert.equal(response.status, 503)
  assert.equal(h.calls.length, 0)
  assert.equal(h.errors.length, 0)
  assert.equal(JSON.stringify(response).includes('SECRET_CANARY'), false)
})
for (const mode of ['missing', 'etag', 'json', 'invalid-state', 'redirect']) {
  test('demo: lectura control invalida ' + mode, async () => {
    const s = store()
    const h = handler(env, {
      fetchImpl: async () => {
        if (mode === 'missing') return new Response(null, { status: 404 })
        if (mode === 'redirect') return new Response(null, { status: 302 })
        return new Response(
          mode === 'json'
            ? 'no-json'
            : JSON.stringify(
                mode === 'invalid-state' ? { ...s.state, used: -1 } : s.state
              ),
          { headers: mode === 'etag' ? {} : { ETag: '"1"' } }
        )
      },
    })
    assert.equal((await h.run()).status, 503)
    assert.equal(h.calls.length, 0)
  })
}
test('demo: escritura incierta consume reserva, no llama proveedores ni reintenta', async () => {
  const s = store()
  const h = handler(env, {
    fetchImpl: async (...args) => {
      const response = await s.fetchImpl(...args)
      if (args[1].method === 'PUT') throw new Error('respuesta perdida')
      return response
    },
  })
  assert.equal((await h.run()).status, 503)
  assert.equal(h.calls.length, 0)
  assert.equal(s.state.used, 1)
  assert.notEqual(s.state.active, null)
  assert.equal(s.calls.length, 2)
})
test('demo: fallo de liberacion no divulga error y mantiene bloqueo conservador', async () => {
  const s = store()
  let count = 0
  const h = handler(env, {
    fetchImpl: async (...args) => {
      if (++count === 3) throw new Error('SECRET_CANARY')
      return s.fetchImpl(...args)
    },
  })
  assert.equal((await h.run()).status, 200)
  assert.equal(s.state.used, 1)
  assert.notEqual(s.state.active, null)
  assert.equal(JSON.stringify(h.errors), '[["demo_control_release_failed"]]')
  const blocked = handler(env, s)
  assert.equal((await blocked.run()).status, 429)
  assert.equal(blocked.calls.length, 0)
})
test('demo: liberacion no puede borrar reserva ajena', async () => {
  const s = store({ active: '11111111-1111-1111-1111-111111111111' })
  await assert.rejects(
    access.finishDemo(
      { config: config(), id: '22222222-2222-2222-2222-222222222222' },
      s.fetchImpl
    )
  )
  assert.equal(s.calls.length, 1)
})

for (const stage of ['extract', 'search', 'analyze']) {
  test(
    'demo: fallo proveedor ' +
      stage +
      ' conserva cuota consumida y libera reserva',
    async () => {
      const s = store()
      const h = handler(env, s, stage)
      const response = await h.run()
      assert.equal(response.status, 502)
      assert.equal(s.state.used, 1)
      assert.equal(s.state.active, null)
      assert.equal(
        JSON.stringify([response, h.errors]).includes('SECRET_CANARY'),
        false
      )
      assert.equal(
        h.calls.length,
        ['extract', 'search', 'analyze'].indexOf(stage) + 1
      )
    }
  )
}
test('demo: handlers concurrentes no duplican llamadas a proveedores', async () => {
  const s = store({ limit: 1 })
  const handlers = Array.from({ length: 10 }, () => handler(env, s))
  const responses = await Promise.all(handlers.map((h) => h.run()))
  assert.equal(responses.filter((r) => r.status === 200).length, 1)
  assert.equal(responses.filter((r) => r.status === 429).length, 9)
  assert.equal(
    handlers.reduce((sum, h) => sum + h.calls.length, 0),
    3
  )
  assert.equal(s.state.used, 1)
})
test('demo: expiracion durante escritura nunca autoriza proveedores', async () => {
  const s = store()
  let clock = now
  const cfg = config()
  await assert.rejects(
    access.reserveDemo(
      cfg,
      async (...args) => {
        const response = await s.fetchImpl(...args)
        if (args[1].method === 'PUT') clock = cfg.expires
        return response
      },
      () => clock
    )
  )
  assert.equal(s.state.used, 1)
  assert.notEqual(s.state.active, null)
})
test('demo: ausencia de Bearer se rechaza sin leer cuerpo', async () => {
  const h = handler()
  const req = request(null)
  req.json = () => assert.fail('No debe leer datos sin autorizacion')
  assert.equal((await h.run(req)).status, 401)
})
test('demo: Development no introduce bypass anonimo', async () => {
  const h = handler({
    NODE_ENV: 'development',
    AZURE_FUNCTIONS_ENVIRONMENT: 'Development',
  })
  assert.equal((await h.run(request(null))).status, 503)
  assert.equal(h.calls.length, 0)
})

function identityAccess(getAuthorization) {
  const module = { exports: {} }
  vm.runInNewContext(
    fs.readFileSync(
      path.join(__dirname, '../api/src/lib/demoAccess.js'),
      'utf8'
    ),
    {
      module,
      URL,
      URLSearchParams,
      Buffer,
      AbortSignal,
      require: (name) => {
        if (name === 'node:crypto') return require(name)
        assert.equal(name, './quotaIdentity')
        return { quotaAuthorization: getAuthorization }
      },
    }
  )
  return module.exports
}
const miEnv = { ...env, VERIFIKA_DEMO_QUOTA_AUTH_MODE: 'managed-identity' }
for (const mode of [undefined, '', 'unknown', 'Managed-Identity']) {
  test('quota: modo ausente o invalido cierra acceso: ' + mode, () => {
    assert.throws(() =>
      access.authorizeDemo(
        request(),
        {
          ...env,
          VERIFIKA_DEMO_QUOTA_AUTH_MODE: mode,
        },
        now
      )
    )
  })
}
test('quota: MI ignora SAS residual, preserva contrato y libera reserva', async () => {
  let authCalls = 0
  const implementation = identityAccess(async (signal) => {
    assert.ok(signal instanceof AbortSignal)
    authCalls++
    return 'Bearer SYNTHETIC_IDENTITY'
  })
  const s = store()
  const storage = {
    fetchImpl: async (url, options) => {
      assert.equal(new URL(url).search, '')
      assert.equal(options.headers.Authorization, 'Bearer SYNTHETIC_IDENTITY')
      return s.fetchImpl(url, options)
    },
  }
  const h = handler(
    { ...miEnv, VERIFIKA_DEMO_QUOTA_SAS: 'INVALID_UNUSED' },
    storage,
    undefined,
    implementation
  )
  const response = await h.run()
  assert.equal(response.status, 200)
  assert.deepEqual(h.calls, ['extract', 'search', 'analyze'])
  assert.equal(s.state.used, 1)
  assert.equal(s.state.active, null)
  assert.equal(authCalls, 4)
  assert.equal(JSON.stringify(response).includes('SYNTHETIC_IDENTITY'), false)
})
test('quota: fallo MI no recurre a SAS ni llama Storage o proveedores', async () => {
  const implementation = identityAccess(async () => {
    throw new Error('SECRET_CANARY')
  })
  const s = store()
  const h = handler(miEnv, s, undefined, implementation)
  const response = await h.run()
  assert.equal(response.status, 503)
  assert.equal(s.calls.length, 0)
  assert.equal(h.calls.length, 0)
  assert.equal(h.errors.length, 0)
  assert.equal(JSON.stringify(response).includes('SECRET_CANARY'), false)
})
for (const status of [401, 403, 404, 500]) {
  test('quota: error Storage con MI saneado ' + status, async () => {
    const implementation = identityAccess(async () => 'Bearer SYNTHETIC')
    const h = handler(
      miEnv,
      { fetchImpl: async () => new Response('SECRET_CANARY', { status }) },
      undefined,
      implementation
    )
    const response = await h.run()
    assert.equal(response.status, 503)
    assert.equal(h.calls.length, 0)
    assert.equal(JSON.stringify(response).includes('SECRET_CANARY'), false)
  })
}
test('quota: CAS con MI conserva exclusividad entre handlers', async () => {
  const implementation = identityAccess(async () => 'Bearer SYNTHETIC')
  const s = store({ limit: 1 })
  const handlers = Array.from({ length: 20 }, () =>
    handler(miEnv, s, undefined, implementation)
  )
  const responses = await Promise.all(handlers.map((h) => h.run()))
  assert.equal(responses.filter((r) => r.status === 200).length, 1)
  assert.equal(responses.filter((r) => r.status === 429).length, 19)
  assert.equal(
    handlers.reduce((n, h) => n + h.calls.length, 0),
    3
  )
  assert.equal(s.state.used, 1)
  assert.equal(s.state.active, null)
})
test('quota: SAS explicito no solicita identidad', async () => {
  const implementation = identityAccess(() => assert.fail('No MI'))
  const s = store()
  const h = handler(env, s, undefined, implementation)
  assert.equal((await h.run()).status, 200)
  assert.ok(s.calls.every((c) => !c.headers.Authorization))
})

for (const value of [undefined, '']) {
  test(
    'demo: vencimiento opcional conserva contrato y cuota: ' + String(value),
    async () => {
      const settings = { ...env, VERIFIKA_DEMO_EXPIRES_UTC: value }
      if (value === undefined) delete settings.VERIFIKA_DEMO_EXPIRES_UTC
      const cfg = access.authorizeDemo(request(), settings, now)
      assert.equal(cfg.expires, null)
      const s = store()
      const h = handler(settings, s)
      const response = await h.run()
      assert.equal(response.status, 200)
      assert.deepEqual(h.calls, ['extract', 'search', 'analyze'])
      assert.deepEqual(Object.keys(response.jsonBody).sort(), [
        'confidence',
        'evidence',
        'explanation',
        'sources',
        'verdict',
      ])
      assert.equal(s.state.used, 1)
      assert.equal(s.state.active, null)
      assert.equal(s.calls.length, 4)
      // No caduca por coercion de null a cero, ni al avanzar el reloj.
      const reservation = await access.reserveDemo(cfg, s.fetchImpl, () =>
        Date.parse('2040-01-01T00:00:00Z')
      )
      await access.finishDemo(reservation, s.fetchImpl)
      assert.equal(s.state.used, 2)
      assert.equal(s.state.active, null)
    }
  )
}
for (const value of [
  ' ',
  '\t',
  null,
  false,
  0,
  'invalid',
  '2035-01-01T00:00:00.000Z',
  '2035-01-01T00:00:00+00:00',
  '2035-01-01T00:00:00Z ',
]) {
  test(
    'demo: expiracion no vacia invalida cierra: ' + JSON.stringify(value),
    async () => {
      const s = store()
      const h = handler({ ...env, VERIFIKA_DEMO_EXPIRES_UTC: value }, s)
      const response = await h.run()
      assert.equal(response.status, 503)
      assert.deepEqual(response.jsonBody, {
        error: 'Demostracion no disponible.',
      })
      assert.equal(response.headers['Cache-Control'], 'no-store')
      assert.equal(s.calls.length, 0)
      assert.equal(h.calls.length, 0)
      assert.equal(h.errors.length, 0)
    }
  )
}
test('demo: fecha configurada conserva limite exacto antes y despues de autorizar', async () => {
  const deadline = Date.parse(env.VERIFIKA_DEMO_EXPIRES_UTC)
  const settings = { ...env, VERIFIKA_DEMO_QUOTA_AUTH_MODE: 'managed-identity' }
  const cfg = access.authorizeDemo(request(), settings, deadline - 1)
  assert.equal(cfg.expires, deadline)
  for (const time of [deadline, deadline + 1]) {
    assert.throws(() => access.authorizeDemo(request(), settings, time), {
      status: 503,
    })
  }
  // SAS simulado mantiene el aislamiento de red durante la reserva.
  const s = store()
  await assert.rejects(
    access.reserveDemo(config(), s.fetchImpl, () => deadline),
    { status: 503 }
  )
  assert.equal(s.calls.length, 1)
  assert.equal(s.state.used, 0)
  assert.equal(s.state.active, null)
})
test('demo: sin vencimiento conserva Bearer, interruptor y rotacion', async () => {
  const settings = { ...env, VERIFIKA_DEMO_EXPIRES_UTC: '' }
  const rotated = 'B'.repeat(43)
  const rotatedSettings = {
    ...settings,
    VERIFIKA_DEMO_TOKEN_SHA256: createHash('sha256')
      .update(rotated)
      .digest('hex'),
  }
  assert.equal(
    access.authorizeDemo(request(rotated), rotatedSettings, now).expires,
    null
  )
  for (const [configuration, credential, status] of [
    [settings, null, 401],
    [rotatedSettings, token, 401],
    [{ ...settings, VERIFIKA_DEMO_ENABLED: 'false' }, token, 503],
    [{ ...settings, VERIFIKA_DEMO_TOKEN_SHA256: '' }, token, 503],
  ]) {
    const s = store()
    const h = handler(configuration, s)
    const req = request(credential)
    req.json = () => assert.fail('No debe leer cuerpo')
    assert.equal((await h.run(req)).status, status)
    assert.equal(h.calls.length, 0)
    assert.equal(s.calls.length, 0)
  }
})
test('quota: sin vencimiento y con MI conserva CAS y contrato sin SAS', async () => {
  const implementation = identityAccess(async () => 'Bearer SYNTHETIC')
  const settings = { ...miEnv }
  delete settings.VERIFIKA_DEMO_EXPIRES_UTC
  delete settings.VERIFIKA_DEMO_QUOTA_SAS
  const s = store({ limit: 1 })
  const handlers = Array.from({ length: 20 }, () =>
    handler(settings, s, undefined, implementation)
  )
  const responses = await Promise.all(handlers.map((h) => h.run()))
  assert.equal(responses.filter((r) => r.status === 200).length, 1)
  assert.equal(responses.filter((r) => r.status === 429).length, 19)
  assert.equal(
    handlers.reduce((n, h) => n + h.calls.length, 0),
    3
  )
  assert.equal(s.state.used, 1)
  assert.equal(s.state.active, null)
})
