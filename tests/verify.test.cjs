// Pruebas del handler real con módulos simulados: no cargan proveedores ni red.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const source = fs.readFileSync(
  path.join(__dirname, '../api/src/functions/verify.js'),
  'utf8'
)
const plain = (value) => JSON.parse(JSON.stringify(value))

function fixture(failAt) {
  const calls = []
  const errors = []
  let registration
  const sources = [
    {
      title: 'Fuente A',
      url: 'https://www.example.org/a',
      content: 'Evidencia simulada',
    },
    {
      title: 'Fuente B',
      url: 'https://example.net/b',
      content: 'Contexto simulado',
    },
  ]
  const analysis = {
    verdict: 'caution',
    confidence: 54,
    explanation: 'Evaluación simulada',
    evidence: 'Evidencia de prueba',
    sourceStances: [{ url: sources[0].url, stance: 'supports' }],
  }
  const dependency =
    (name, result) =>
    async (...args) => {
      if (name !== 'search') {
        assert.ok(args.at(-2) instanceof AbortSignal)
        assert.equal(typeof args.at(-1), 'function')
      }
      calls.push({
        name,
        args: plain(name === 'search' ? [args[0], args[2]] : args.slice(0, -2)),
      })
      if (failAt === name)
        throw new Error(
          'Fallo simulado interno SECRET_CANARY user-content https://secret.invalid/?key=CANARY'
        )
      return result
    }
  const modules = {
    '../lib/demoAccess': {
      authorizeDemo: () => ({}),
      reserveDemo: async () => ({}),
      finishDemo: async () => {},
      demoErrorResponse: () => ({ status: 503 }),
    },
    '../lib/evidencePreparation': require('../api/src/lib/evidencePreparation'),
    '../lib/providerHttp': require('../api/src/lib/providerHttp'),
    '@azure/functions': {
      app: {
        http: (name, options) => {
          registration = { name, ...options }
        },
      },
    },
    '../lib/claimExtraction': {
      extractClaim: dependency('extract', {
        claim: 'Afirmación',
        isLikelySatire: false,
      }),
    },
    '../lib/tavily': { searchSources: dependency('search', sources) },
    '../lib/gemini': { analyzeClaim: dependency('analyze', analysis) },
  }
  vm.runInNewContext(
    source,
    {
      URL,
      require: (name) => {
        if (!Object.hasOwn(modules, name))
          throw new Error(`Dependencia no permitida: ${name}`)
        return modules[name]
      },
      fetch: () => {
        throw new Error('Red prohibida en pruebas')
      },
    },
    { filename: 'verify.js', timeout: 1000 }
  )
  return {
    registration,
    calls,
    errors,
    sources,
    analysis,
    run: (body) =>
      registration.handler(
        { json: async () => body },
        { error: (...args) => errors.push(args) }
      ),
  }
}

test('registra verify como POST anónimo en la ruta verify', () => {
  const { registration } = fixture()
  assert.equal(registration.name, 'verify')
  assert.equal(registration.route, 'verify')
  assert.deepEqual(plain(registration.methods), ['POST'])
  assert.equal(registration.authLevel, 'anonymous')
})

test('JSON inválido produce 400 sin invocar proveedores', async () => {
  const f = fixture()
  const result = await f.registration.handler(
    {
      json: async () => {
        throw new SyntaxError('JSON inválido')
      },
    },
    { error: () => assert.fail('No debe registrar error de proveedor') }
  )
  assert.equal(result.status, 400)
  assert.equal(typeof result.jsonBody.error, 'string')
  assert.equal(f.calls.length, 0)
})

for (const [name, body] of [
  ['cuerpo nulo', null],
  ['sin texto', {}],
  ['texto nulo', { text: null }],
  ['texto vacío', { text: '' }],
  ['espacios', { text: '  ' }],
  ['nueve caracteres', { text: '123456789' }],
]) {
  test(`${name}: 400 sin proveedores`, async () => {
    const f = fixture()
    assert.equal((await f.run(body)).status, 400)
    assert.equal(f.calls.length, 0)
  })
}

test('diez caracteres y espacios: flujo y contrato de respuesta compatibles', async () => {
  const f = fixture()
  const result = plain(await f.run({ text: '  1234567890  ' }))
  assert.equal(result.status, 200)
  assert.deepEqual(
    f.calls.map((c) => c.name),
    ['extract', 'search', 'analyze']
  )
  assert.deepEqual(f.calls[0].args, ['1234567890'])
  assert.deepEqual(f.calls[1].args, ['Afirmación', {}])
  assert.deepEqual(f.calls[2].args, [
    'Afirmación',
    '1234567890',
    f.sources,
    false,
  ])
  assert.deepEqual(result.jsonBody, {
    verdict: 'caution',
    confidence: 54,
    explanation: 'Evaluación simulada',
    evidence: 'Evidencia de prueba',
    sources: [
      {
        name: 'Fuente A',
        domain: 'example.org',
        url: 'https://www.example.org/a',
        stance: 'supports',
      },
      {
        name: 'Fuente B',
        domain: 'example.net',
        url: 'https://example.net/b',
        stance: 'context',
      },
    ],
  })
})

for (const failAt of ['extract', 'search', 'analyze']) {
  test(`fallo en ${failAt}: 502 genérico y detención del flujo`, async () => {
    const f = fixture(failAt)
    const result = await f.run({ text: '1234567890' })
    assert.equal(result.status, 502)
    assert.equal(typeof result.jsonBody.error, 'string')
    assert.ok(!result.jsonBody.error.includes('Fallo simulado interno'))
    assert.equal(f.errors.length, 1)
    assert.deepEqual(plain(f.errors[0]), [
      'verify_failed',
      { operation: failAt, code: 'INTERNAL_ERROR' },
    ])
    assert.equal(f.calls.at(-1).name, failAt)
  })
}

for (const text of [42, true, [], {}]) {
  test(`text de tipo ${Array.isArray(text) ? 'array' : typeof text}: 400 sin proveedores`, async () => {
    const f = fixture()
    const result = await f.run({ text })
    assert.equal(result.status, 400)
    assert.deepEqual(plain(result.jsonBody), {
      error: 'Falta el texto a verificar (mínimo 10 caracteres).',
    })
    assert.equal(f.calls.length, 0)
    assert.equal(f.errors.length, 0)
  })
}

for (const length of [10, 11, 49999, 50000, 50001]) {
  test('limite de entrada ' + length, async () => {
    const f = fixture()
    const result = await f.run({ text: '  ' + 'x'.repeat(length) + '  ' })
    assert.equal(result.status, length > 50000 ? 400 : 200)
    assert.equal(f.calls.length, length > 50000 ? 0 : 3)
    assert.equal(f.errors.length, 0)
    if (length > 50000)
      assert.deepEqual(plain(result.jsonBody), {
        error: 'El texto a verificar supera el máximo de 50000 caracteres.',
      })
  })
}

for (const [name, references, expected] of [
  [
    'validas',
    [
      ['a', 'supports'],
      ['b', 'contradicts'],
    ],
    ['supports', 'contradicts'],
  ],
  ['ausentes', [], ['context', 'context']],
  ['desconocida', [['unknown', 'supports']], ['context', 'context']],
  [
    'mezcla valida y desconocida',
    [
      ['a', 'contradicts'],
      ['unknown', 'supports'],
    ],
    ['contradicts', 'context'],
  ],
  [
    'duplicada identica',
    [
      ['a', 'supports'],
      ['a', 'supports'],
    ],
    ['context', 'context'],
  ],
  [
    'duplicada contradictoria',
    [
      ['a', 'supports'],
      ['a', 'contradicts'],
      ['b', 'supports'],
    ],
    ['context', 'supports'],
  ],
  [
    'duplicada invertida',
    [
      ['a', 'contradicts'],
      ['a', 'supports'],
    ],
    ['context', 'context'],
  ],
  [
    'triplicada',
    [
      ['a', 'supports'],
      ['a', 'contradicts'],
      ['a', 'supports'],
    ],
    ['context', 'context'],
  ],
  [
    'URL similar no equivalente',
    [['similar', 'supports']],
    ['context', 'context'],
  ],
]) {
  test('referencias: ' + name, async () => {
    const f = fixture()
    const urls = {
      a: f.sources[0].url,
      b: f.sources[1].url,
      unknown: 'https://unknown.example/source',
      similar: f.sources[0].url + '/',
    }
    f.analysis.sourceStances = references.map(([key, stance]) => ({
      url: urls[key],
      stance,
    }))
    const result = plain(await f.run({ text: 'Texto sintetico de prueba' }))
    assert.equal(result.status, 200)
    assert.deepEqual(
      result.jsonBody.sources.map((s) => s.stance),
      expected
    )
    assert.deepEqual(
      result.jsonBody.sources.map((s) => s.url),
      f.sources.map((s) => s.url)
    )
    for (const field of ['verdict', 'confidence', 'explanation', 'evidence']) {
      assert.equal(result.jsonBody[field], f.analysis[field])
    }
    assert.equal(f.errors.length, 0)
    assert.deepEqual(
      f.calls.map((c) => c.name),
      ['extract', 'search', 'analyze']
    )
  })
}
