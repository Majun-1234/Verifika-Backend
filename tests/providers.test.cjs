const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

// Cada modulo real se carga sin red, sin entorno del proceso y con reloj manual.
function fixture(fetchImpl) {
  let now = 0
  let id = 0
  let registration
  const timers = new Map()
  const cache = new Map()
  const requests = []
  const errors = []
  function load(file) {
    file = path.resolve(__dirname, '../api/src', file)
    if (cache.has(file)) return cache.get(file)
    const module = { exports: {} }
    const sandbox = {
      module, exports: module.exports, URL, AbortController, AbortSignal, SyntaxError,
      process: { env: { GEMINI_API_KEY: 'FAKE_KEY', TAVILY_API_KEY: 'FAKE_KEY' } },
      setTimeout: (fn, ms) => { const key = ++id; timers.set(key, { at: now + ms, fn }); return key },
      clearTimeout: (key) => timers.delete(key),
      fetch: async (url, options) => { requests.push({ url, options }); return fetchImpl(url, options, requests.length) },
      require: (name) => {
        if (name === '@azure/functions') return { app: { http: (_, options) => { registration = options } } }
        if (!name.startsWith('.')) throw new Error('Forbidden dependency')
        return load(path.relative(path.resolve(__dirname, '../api/src'), path.resolve(path.dirname(file), name + '.js')))
      },
    }
    vm.runInNewContext(fs.readFileSync(file, 'utf8'), sandbox, { filename: file })
    cache.set(file, module.exports)
    return module.exports
  }
  return {
    load, requests, errors, timers,
    tick(ms) {
      now += ms
      for (const [key, timer] of [...timers]) if (timer.at <= now) { timers.delete(key); timer.fn() }
    },
    run() { load('functions/verify.js'); return registration.handler({ json: async () => ({ text: 'USER_PRIVATE_TEXT' }) }, { error: (...args) => errors.push(args) }) },
  }
}
const flush = () => new Promise((resolve) => setImmediate(resolve))
const pending = (signal) => new Promise((_, reject) => {
  signal.throwIfAborted()
  signal.addEventListener('abort', () => reject(signal.reason), { once: true })
})
const providers = [
  ['claimExtraction.js', 'extractClaim', ['USER_PRIVATE_TEXT'], 30000, { candidates: [{ content: { parts: [{ text: '{"claim":"claim","isLikelySatire":false}' }] } }] }],
  ['gemini.js', 'analyzeClaim', ['claim', 'USER_PRIVATE_TEXT', [], false], 30000, { candidates: [{ content: { parts: [{ text: '{"verdict":"neutral","confidence":0,"explanation":"e","evidence":"e","sourceStances":[]}' }] } }] }],
  ['tavily.js', 'searchSources', ['claim'], 15000, { results: [{ title: 'source', url: 'https://example.org', content: 'e' }] }],
]
for (const [file, method, args, budget, data] of providers) {
  test(method + ': respuesta satisfactoria simulada y temporizador liberado', async () => {
    const f = fixture(async () => ({ ok: true, json: async () => data }))
    const result = await f.load('lib/' + file)[method](...args)
    assert.ok(result)
    assert.equal(f.requests.length, 1)
    assert.ok(f.requests[0].options.signal instanceof AbortSignal)
    assert.equal(f.timers.size, 0)
  })
  for (const stage of ['headers', 'body']) {
    test(method + ': timeout durante ' + stage + ' cancela la solicitud', async () => {
      const f = fixture(async (_, { signal }) => stage === 'headers' ? pending(signal) : { ok: true, json: () => pending(signal) })
      const promise = f.load('lib/' + file)[method](...args)
      const check = assert.rejects(promise, (e) => e.code === 'TIMEOUT' && !e.message.includes('PRIVATE'))
      await flush()
      f.tick(budget - 1)
      assert.equal(f.requests[0].options.signal.aborted, false)
      f.tick(1)
      await check
      assert.equal(f.requests[0].options.signal.aborted, true)
      assert.equal(f.timers.size, 0)
    })
  }
  test(method + ': error HTTP no lee el cuerpo sensible', async () => {
    let cancelled = false
    const f = fixture(async () => ({ ok: false, status: 429, text: () => assert.fail('No leer cuerpo'), body: { cancel: async () => { cancelled = true } } }))
    await assert.rejects(f.load('lib/' + file)[method](...args), (e) => e.code === 'HTTP_ERROR' && e.message === 'HTTP_ERROR')
    assert.equal(cancelled, true)
    assert.equal(f.timers.size, 0)
  })
}
test('presupuesto total cancela el analisis y conserva HTTP 502 sin filtrar datos', async () => {
  let thirdStarted
  const f = fixture(async (_, { signal }, count) => {
    if (count === 1) return { ok: true, json: async () => { f.tick(29000); return providers[0][4] } }
    if (count === 2) return { ok: true, json: async () => { f.tick(14000); return providers[2][4] } }
    thirdStarted = signal
    return pending(signal)
  })
  const promise = f.run()
  await flush()
  assert.ok(thirdStarted)
  f.tick(16999)
  assert.equal(thirdStarted.aborted, false)
  f.tick(1)
  const result = await promise
  assert.equal(result.status, 502)
  assert.deepEqual(JSON.parse(JSON.stringify(f.errors)), [['verify_failed', { operation: 'analyze', code: 'TIMEOUT' }]])
  assert.equal(f.timers.size, 0)
  assert.equal(f.requests.length, 3)
})
for (const kind of ['network', 'json', 'model']) {
  test(kind + ': logs y respuesta no contienen errores sensibles', async () => {
    const secret = 'PRIVATE_TEXT FAKE_KEY https://private.invalid/?token=SECRET'
    const f = fixture(async () => {
      if (kind === 'network') throw new Error(secret)
      return { ok: true, json: async () => {
        if (kind === 'json') throw new SyntaxError(secret)
        return { candidates: [{ content: { parts: [{ text: secret }] } }] }
      } }
    })
    const result = await f.run()
    assert.equal(result.status, 502)
    const output = JSON.stringify([result, f.errors])
    for (const marker of ['PRIVATE_TEXT', 'FAKE_KEY', 'SECRET', 'private.invalid']) assert.equal(output.includes(marker), false)
    assert.equal(f.errors.length, 1)
    assert.equal(f.timers.size, 0)
  })
}

test('flujo completo con modulos reales y fetch simulado conserva contrato 200', async () => {
  const f = fixture(async (_, options, count) => {
    assert.equal(options.method, 'POST')
    return { ok: true, json: async () => providers[[0, 2, 1][count - 1]][4] }
  })
  const result = await f.run()
  assert.equal(result.status, 200)
  assert.deepEqual(JSON.parse(JSON.stringify(result.jsonBody)), {
    verdict: 'neutral', confidence: 0, explanation: 'e', evidence: 'e',
    sources: [{ name: 'source', domain: 'example.org', url: 'https://example.org', stance: 'context' }],
  })
  assert.equal(f.requests.length, 3)
  assert.equal(f.errors.length, 0)
  assert.equal(f.timers.size, 0)
})
