const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

// Cada modulo real se carga sin red, sin entorno del proceso y con reloj manual.
function fixture(
  fetchImpl,
  env = { GEMINI_API_KEY: 'FAKE_KEY', TAVILY_API_KEY: 'FAKE_KEY' }
) {
  let now = 0
  let id = 0
  let registration
  const timers = new Map()
  const cache = new Map()
  const requests = []
  const errors = []
  const warnings = []
  const quota = { reserved: 0, finished: 0 }
  function load(file) {
    file = path.resolve(__dirname, '../api/src', file)
    if (cache.has(file)) return cache.get(file)
    const module = { exports: {} }
    const sandbox = {
      module,
      exports: module.exports,
      URL,
      AbortController,
      AbortSignal,
      SyntaxError,
      process: { env },
      setTimeout: (fn, ms) => {
        const key = ++id
        timers.set(key, { at: now + ms, fn })
        return key
      },
      clearTimeout: (key) => timers.delete(key),
      fetch: async (url, options) => {
        requests.push({ url, options })
        return fetchImpl(url, options, requests.length)
      },
      require: (name) => {
        // La proteccion real se prueba por separado en demo-access.test.cjs.
        if (name === '../lib/demoAccess')
          return {
            authorizeDemo: () => ({}),
            reserveDemo: async () => {
              quota.reserved++
              return {}
            },
            finishDemo: async () => {
              quota.finished++
            },
            demoErrorResponse: () => ({ status: 503 }),
          }
        if (name === '@azure/functions')
          return {
            app: {
              http: (_, options) => {
                registration = options
              },
            },
          }
        if (!name.startsWith('.')) throw new Error('Forbidden dependency')
        return load(
          path.relative(
            path.resolve(__dirname, '../api/src'),
            path.resolve(path.dirname(file), name + '.js')
          )
        )
      },
    }
    vm.runInNewContext(fs.readFileSync(file, 'utf8'), sandbox, {
      filename: file,
    })
    cache.set(file, module.exports)
    return module.exports
  }
  return {
    load,
    requests,
    errors,
    warnings,
    quota,
    timers,
    tick(ms) {
      now += ms
      // oxlint-disable-next-line unicorn/no-useless-spread -- Conserva la instantanea: los callbacks pueden modificar el Map durante la iteracion.
      for (const [key, timer] of [...timers])
        if (timer.at <= now) {
          timers.delete(key)
          timer.fn()
        }
    },
    run(text = 'USER_PRIVATE_TEXT') {
      load('functions/verify.js')
      return registration.handler(
        { json: async () => ({ text }) },
        {
          error: (...args) => errors.push(args),
          warn: (...args) => warnings.push(args),
        }
      )
    },
  }
}
const flush = () => new Promise((resolve) => setImmediate(resolve))
const pending = (signal) =>
  new Promise((_, reject) => {
    signal.throwIfAborted()
    signal.addEventListener('abort', () => reject(signal.reason), {
      once: true,
    })
  })
const providers = [
  [
    'claimExtraction.js',
    'extractClaim',
    ['USER_PRIVATE_TEXT'],
    30000,
    {
      candidates: [
        {
          content: {
            parts: [{ text: '{"claim":"claim","isLikelySatire":false}' }],
          },
        },
      ],
    },
  ],
  [
    'gemini.js',
    'analyzeClaim',
    ['claim', 'USER_PRIVATE_TEXT', [], false],
    30000,
    {
      candidates: [
        {
          content: {
            parts: [
              {
                text: '{"verdict":"neutral","confidence":0,"explanation":"e","evidence":"e","sourceStances":[]}',
              },
            ],
          },
        },
      ],
    },
  ],
  [
    'tavily.js',
    'searchSources',
    ['claim'],
    15000,
    {
      results: [{ title: 'source', url: 'https://example.org', content: 'e' }],
    },
  ],
]
for (const [file, method, args, budget, data] of providers) {
  test(
    method + ': respuesta satisfactoria simulada y temporizador liberado',
    async () => {
      const f = fixture(async () => ({ ok: true, json: async () => data }))
      const result = await f.load('lib/' + file)[method](...args)
      assert.ok(result)
      assert.equal(f.requests.length, 1)
      assert.ok(f.requests[0].options.signal instanceof AbortSignal)
      assert.equal(f.timers.size, 0)
    }
  )
  for (const stage of ['headers', 'body']) {
    test(
      method + ': timeout durante ' + stage + ' cancela la solicitud',
      async () => {
        const f = fixture(async (_, { signal }) =>
          stage === 'headers'
            ? pending(signal)
            : { ok: true, json: () => pending(signal) }
        )
        const promise = f.load('lib/' + file)[method](...args)
        const check = assert.rejects(
          promise,
          (e) => e.code === 'TIMEOUT' && !e.message.includes('PRIVATE')
        )
        await flush()
        if (method === 'analyzeClaim' || method === 'extractClaim') {
          f.tick(18000)
          await flush()
          f.tick(1000)
          await flush()
          f.tick(11000)
          await check
          assert.equal(f.requests.length, 2)
          assert.equal(f.timers.size, 0)
          return
        }
        f.tick(budget - 1)
        assert.equal(f.requests[0].options.signal.aborted, false)
        f.tick(1)
        await check
        assert.equal(f.requests[0].options.signal.aborted, true)
        assert.equal(f.timers.size, 0)
      }
    )
  }
  test(method + ': error HTTP no lee el cuerpo sensible', async () => {
    let cancelled = false
    const f = fixture(async () => ({
      ok: false,
      status: 429,
      text: () => assert.fail('No leer cuerpo'),
      body: {
        cancel: async () => {
          cancelled = true
        },
      },
    }))
    const promise = f.load('lib/' + file)[method](...args)
    const check = assert.rejects(
      promise,
      (e) => e.code === 'HTTP_ERROR' && e.message === 'HTTP_ERROR'
    )
    if (method === 'analyzeClaim' || method === 'extractClaim') {
      await flush()
      f.tick(1000)
    }
    await check
    assert.equal(cancelled, true)
    assert.equal(f.timers.size, 0)
  })
}
test('presupuesto total cancela el analisis y conserva HTTP 502 sin filtrar datos', async () => {
  let thirdStarted
  const f = fixture(async (_, { signal }, count) => {
    if (count === 1)
      return {
        ok: true,
        json: async () => {
          f.tick(29000)
          return providers[0][4]
        },
      }
    if (count === 2)
      return {
        ok: true,
        json: async () => {
          f.tick(14000)
          return providers[2][4]
        },
      }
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
  assert.deepEqual(JSON.parse(JSON.stringify(f.errors)), [
    ['verify_failed', { operation: 'analyze', code: 'TIMEOUT' }],
  ])
  assert.equal(f.timers.size, 0)
  assert.equal(f.requests.length, 3)
})
for (const kind of ['network', 'json', 'model']) {
  test(kind + ': logs y respuesta no contienen errores sensibles', async () => {
    const secret = 'PRIVATE_TEXT FAKE_KEY https://private.invalid/?token=SECRET'
    const f = fixture(async () => {
      if (kind === 'network') throw new Error(secret)
      return {
        ok: true,
        json: async () => {
          if (kind === 'json') throw new SyntaxError(secret)
          return { candidates: [{ content: { parts: [{ text: secret }] } }] }
        },
      }
    })
    const result = await f.run()
    assert.equal(result.status, 502)
    const output = JSON.stringify([result, f.errors])
    for (const marker of [
      'PRIVATE_TEXT',
      'FAKE_KEY',
      'SECRET',
      'private.invalid',
    ])
      assert.equal(output.includes(marker), false)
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
    verdict: 'neutral',
    confidence: 0,
    explanation: 'e',
    evidence: 'e',
    sources: [
      {
        name: 'source',
        domain: 'example.org',
        url: 'https://example.org',
        stance: 'context',
      },
    ],
  })
  assert.equal(f.requests.length, 3)
  assert.equal(f.errors.length, 0)
  assert.equal(f.timers.size, 0)
})

// Esquemas: modulos reales, claves ficticias y fetch aislado por fixture.
const wrapGemini = (value) => ({
  candidates: [{ content: { parts: [{ text: JSON.stringify(value) }] } }],
})
const validAnalysis = {
  verdict: 'neutral',
  confidence: 0,
  explanation: '',
  evidence: '',
  sourceStances: [],
}
const invalidAnalyses = [
  ['vacio', {}],
  ['null', null],
  ['array', []],
  ...Object.keys(validAnalysis).map((key) => [
    'sin ' + key,
    Object.fromEntries(
      Object.entries(validAnalysis).filter(([k]) => k !== key)
    ),
  ]),
  ...['0', null, true, -1, 101].map((confidence) => [
    'confidence ' + String(confidence),
    { ...validAnalysis, confidence },
  ]),
  ...['explanation', 'evidence'].flatMap((key) =>
    [null, [], {}, 42].map((value) => [
      key + ' ' + JSON.stringify(value),
      { ...validAnalysis, [key]: value },
    ])
  ),
  ['verdict desconocido', { ...validAnalysis, verdict: 'unknown' }],
  ['stances objeto', { ...validAnalysis, sourceStances: {} }],
  ['stance nula', { ...validAnalysis, sourceStances: [null] }],
  [
    'stance desconocida',
    {
      ...validAnalysis,
      sourceStances: [{ url: 'https://example.org', stance: 'unknown' }],
    },
  ],
  [
    'stance sin url',
    { ...validAnalysis, sourceStances: [{ stance: 'context' }] },
  ],
  [
    'stance sin tipo',
    { ...validAnalysis, sourceStances: [{ url: 'https://example.org' }] },
  ],
]
const invalidExtractions = [
  ['vacio', {}],
  ['null', null],
  ['array', []],
  ['sin claim', { isLikelySatire: false }],
  ['sin satire', { claim: 'claim' }],
  ...[null, [], {}, 42].map((claim) => [
    'claim ' + JSON.stringify(claim),
    { claim, isLikelySatire: false },
  ]),
  ['satire texto', { claim: 'claim', isLikelySatire: 'false' }],
]
const validSource = { title: 'Fuente', url: 'https://example.org', content: '' }
const invalidSearches = [
  ['vacio', {}],
  ['null', null],
  ['array', []],
  ['results null', { results: null }],
  ['results objeto', { results: {} }],
  ...[
    null,
    {},
    { url: 'https://example.org' },
    { title: 'Fuente' },
    { ...validSource, title: [] },
    { ...validSource, url: {} },
    { ...validSource, content: 42 },
  ].map((value, i) => ['fuente ' + i, { results: [validSource, value] }]),
]
for (const [operation, number, cases, wrap] of [
  ['extract', 1, invalidExtractions, wrapGemini],
  ['search', 2, invalidSearches, (value) => value],
  ['analyze', 3, invalidAnalyses, wrapGemini],
]) {
  for (const [name, value] of cases) {
    test('esquema ' + operation + ': ' + name + ' => 502 seguro', async () => {
      const f = fixture(async (_, options, count) => ({
        ok: true,
        json: async () =>
          count === number ? wrap(value) : providers[[0, 2, 1][count - 1]][4],
      }))
      const result = await f.run()
      assert.equal(result.status, 502)
      assert.equal(
        result.jsonBody.error,
        'No se pudo completar la verificación. Intenta de nuevo en unos segundos.'
      )
      assert.deepEqual(JSON.parse(JSON.stringify(f.errors)), [
        ['verify_failed', { operation, code: 'INVALID_RESPONSE' }],
      ])
      assert.equal(f.requests.length, number)
      assert.equal(f.timers.size, 0)
    })
  }
}
for (const envelope of [
  null,
  {},
  { candidates: {} },
  { candidates: [] },
  { candidates: [null] },
  { candidates: [{ content: { parts: {} } }] },
  { candidates: [{ content: { parts: [] } }] },
  { candidates: [{ content: { parts: [{ text: {} }] } }] },
  {
    candidates: [
      {
        content: { parts: [{ text: 'SECRET_PRIVATE_RESPONSE invalid JSON' }] },
      },
    ],
  },
]) {
  test('envoltura Gemini invalida ' + JSON.stringify(envelope), async () => {
    const f = fixture(async () => ({ ok: true, json: async () => envelope }))
    const result = await f.run()
    assert.equal(result.status, 502)
    assert.equal(f.errors[0][1].code, 'INVALID_RESPONSE')
    assert.equal(
      JSON.stringify([result, f.errors]).includes('SECRET_PRIVATE_RESPONSE'),
      false
    )
  })
}
for (const confidence of [NaN, Infinity, -Infinity]) {
  test('confidence no finita rechazada sin coercion: ' + confidence, () => {
    // JSON no representa NaN/Infinity: comprobar el validador directamente.
    const { validateAnalysis } = require('../api/src/lib/responseValidation')
    assert.throws(
      () => validateAnalysis({ ...validAnalysis, confidence }),
      (error) => error.code === 'INVALID_RESPONSE'
    )
  })
}
for (const confidence of [0, 100, 45.5]) {
  test(
    'analisis valido confidence ' + confidence + ' con evidencia textual',
    async () => {
      const f = fixture(async (_, options, count) => ({
        ok: true,
        json: async () =>
          count === 1
            ? wrapGemini({ claim: '', isLikelySatire: false })
            : count === 2
              ? { results: [{ ...validSource, content: 'Evidencia simulada' }] }
              : wrapGemini({ ...validAnalysis, confidence }),
      }))
      const result = await f.run()
      assert.equal(result.status, 200)
      assert.deepEqual(JSON.parse(JSON.stringify(result.jsonBody)), {
        verdict: 'neutral',
        confidence,
        explanation: '',
        evidence: '',
        sources: [
          {
            name: 'Fuente',
            domain: 'example.org',
            url: 'https://example.org',
            stance: 'context',
          },
        ],
      })
      assert.equal(f.errors.length, 0)
    }
  )
}
for (const stance of ['supports', 'contradicts', 'context']) {
  test(
    'stance antiguo ' + stance + ' sin justificacion queda como contexto',
    async () => {
      const results = [
        { title: '', url: '', content: null },
        { title: 'Fuente', url: 'https://example.org' },
        {
          title: 'Otra',
          url: 'https://example.net',
          content: 'Evidencia simulada',
        },
      ]
      const analysis = {
        ...validAnalysis,
        sourceStances: results.map(({ url }) => ({ url, stance })),
      }
      const f = fixture(async (_, options, count) => ({
        ok: true,
        json: async () =>
          count === 1
            ? providers[0][4]
            : count === 2
              ? { results }
              : wrapGemini(analysis),
      }))
      const result = await f.run()
      assert.equal(result.status, 200)
      assert.equal(result.jsonBody.sources.length, 3)
      assert.ok(
        result.jsonBody.sources.every(
          (source) =>
            source.stance === 'context' &&
            ['name', 'domain', 'url', 'stance'].every(
              (key) => typeof source[key] === 'string'
            )
        )
      )
    }
  )
}
test('esquema invalido con contenido sensible no llega al log ni respuesta', async () => {
  const privateValue =
    'SECRET_PRIVATE_RESPONSE token=CANARY https://private.invalid'
  const f = fixture(async (_, options, count) => ({
    ok: true,
    json: async () =>
      count === 3
        ? wrapGemini({ ...validAnalysis, explanation: { privateValue } })
        : providers[[0, 2, 1][count - 1]][4],
  }))
  const result = await f.run()
  assert.equal(result.status, 502)
  for (const marker of ['SECRET_PRIVATE_RESPONSE', 'CANARY', 'private.invalid'])
    assert.equal(JSON.stringify([result, f.errors]).includes(marker), false)
})

test('Tavily: Bearer sin clave en JSON y parametros conservados', async () => {
  const f = fixture(async () => ({
    ok: true,
    json: async () => ({ results: [] }),
  }))
  await f.load('lib/tavily.js').searchSources('claim')
  assert.equal(f.requests.length, 1)
  const { url, options } = f.requests[0]
  assert.equal(url, 'https://api.tavily.com/search')
  assert.equal(options.method, 'POST')
  assert.equal(options.headers.Authorization, 'Bearer FAKE_KEY')
  assert.equal(options.headers['Content-Type'], 'application/json')
  assert.deepEqual(JSON.parse(options.body), {
    query: 'claim fuentes documentación datos',
    search_depth: 'advanced',
    max_results: 5,
    include_answer: false,
  })
  assert.equal(options.body.includes('FAKE_KEY'), false)
  assert.equal(Object.hasOwn(JSON.parse(options.body), 'api_key'), false)
})

test('Tavily: clave ausente genera CONFIGURATION sin solicitudes', async () => {
  const f = fixture(async () => assert.fail('No debe llamar al proveedor'), {})
  await assert.rejects(
    f.load('lib/tavily.js').searchSources('claim'),
    (error) =>
      error.code === 'CONFIGURATION' && error.message === 'CONFIGURATION'
  )
  assert.equal(f.requests.length, 0)
  assert.equal(f.timers.size, 0)
})

for (const [name, results] of [
  ['cero fuentes', []],
  ['sin contenido', [{ title: 'Fuente', url: 'https://example.org' }]],
  ['contenido null', [{ ...validSource, content: null }]],
  ['contenido vacio', [validSource]],
  ['solo espacios', [{ ...validSource, content: ' \t\n ' }]],
  [
    'fragmento enviado vacio',
    [
      {
        ...validSource,
        content: ' '.repeat(800) + 'Texto fuera del fragmento',
      },
    ],
  ],
]) {
  test(
    'sin evidencia: ' + name + ' conserva 200 neutral y omite analisis',
    async () => {
      const f = fixture(async (_, options, count) => {
        assert.ok(count <= 2, 'No debe invocar el analisis final')
        return {
          ok: true,
          json: async () => (count === 1 ? providers[0][4] : { results }),
        }
      })
      const result = await f.run()
      assert.equal(result.status, 200)
      const body = JSON.parse(JSON.stringify(result.jsonBody))
      assert.deepEqual(Object.keys(body).sort(), [
        'confidence',
        'evidence',
        'explanation',
        'sources',
        'verdict',
      ])
      assert.equal(body.verdict, 'neutral')
      assert.equal(body.confidence, 0)
      assert.ok(body.explanation.includes('evidencia suficiente'))
      assert.ok(body.evidence.length > 0)
      assert.deepEqual(
        body.sources,
        results.map((s) => ({
          name: s.title,
          domain: 'example.org',
          url: s.url,
          stance: 'context',
        }))
      )
      assert.equal(f.requests.length, 2)
      assert.equal(f.errors.length, 0)
      assert.equal(f.timers.size, 0)
    }
  )
}

test('una fuente con texto mantiene analisis sin imponer un veredicto confiable', async () => {
  const results = [
    { ...validSource, content: null },
    {
      ...validSource,
      url: 'https://example.net',
      content: ' Texto utilizable ',
    },
  ]
  const f = fixture(async (_, options, count) => ({
    ok: true,
    json: async () =>
      count === 1
        ? providers[0][4]
        : count === 2
          ? { results }
          : wrapGemini({ ...validAnalysis, verdict: 'alert', confidence: 60 }),
  }))
  const result = await f.run()
  assert.equal(result.status, 200)
  assert.equal(result.jsonBody.verdict, 'alert')
  assert.equal(result.jsonBody.confidence, 60)
  assert.equal(f.requests.length, 3)
})

test('error HTTP real de Tavily no se transforma en neutral', async () => {
  const f = fixture(async (_, options, count) =>
    count === 1
      ? { ok: true, json: async () => providers[0][4] }
      : { ok: false, status: 429, body: { cancel: async () => {} } }
  )
  const result = await f.run()
  assert.equal(result.status, 502)
  assert.equal(typeof result.jsonBody.error, 'string')
  assert.equal(result.jsonBody.verdict, undefined)
  assert.equal(f.requests.length, 2)
  assert.deepEqual(JSON.parse(JSON.stringify(f.errors)), [
    [
      'verify_failed',
      { operation: 'search', code: 'HTTP_ERROR', httpStatus: 429 },
    ],
  ])
})

// Estas pruebas verifican las instrucciones enviadas, no la obediencia del modelo.
for (const [label, original, extracted] of [
  [
    'aproximación',
    'La Tierra tarda aproximadamente 365 días en completar una órbita alrededor del Sol.',
    'La Tierra tarda 365 días en completar una órbita alrededor del Sol.',
  ],
  [
    'exactitud',
    'El trayecto mide exactamente 10 km.',
    'El trayecto mide 10 km.',
  ],
  [
    'negación',
    'El vehículo no supera los 80 km/h.',
    'El vehículo supera los 80 km/h.',
  ],
  [
    'cantidad, unidades y condición',
    'El agua hierve cerca de 100 °C a una presión de 1 atm.',
    'El agua hierve a 100 °C.',
  ],
]) {
  test(
    'interpretación: instrucciones y texto original llegan a Gemini (' +
      label +
      ')',
    async () => {
      const analysis = {
        verdict: 'neutral',
        confidence: 0,
        explanation: 'Respuesta simulada, no evalúa la afirmación.',
        evidence: 'Evidencia simulada.',
        sourceStances: [
          { url: 'https://example.org/source', stance: 'context' },
        ],
      }
      const f = fixture(async (_url, _options, count) => ({
        ok: true,
        json: async () =>
          wrapGemini(
            count === 1 ? { claim: extracted, isLikelySatire: false } : analysis
          ),
      }))
      const extraction = await f
        .load('lib/claimExtraction.js')
        .extractClaim(original)
      const result = await f.load('lib/gemini.js').analyzeClaim(
        extraction.claim,
        original,
        [
          {
            title: 'Fuente simulada',
            url: 'https://example.org/source',
            content: 'Texto que solo menciona la afirmación.',
          },
        ],
        extraction.isLikelySatire
      )
      assert.equal(f.requests.length, 2)
      const bodies = f.requests.map(({ options }) => JSON.parse(options.body))
      const prompts = bodies.map((body) => body.contents[0].parts[0].text)
      for (const prompt of prompts) {
        assert.ok(prompt.includes(original))
        for (const instruction of [
          'aproximaciones',
          'negaciones',
          'cantidades',
          'unidades',
          'condiciones',
          'significado completo',
        ]) {
          assert.ok(prompt.includes(instruction), instruction)
        }
      }
      assert.match(
        prompts[0],
        /No transformes una afirmación aproximada en una afirmación exacta/
      )
      assert.match(prompts[0], /exigencias explícitas de exactitud/)
      assert.ok(prompts[1].includes(extracted))
      assert.match(prompts[1], /prevalece el texto original/)
      assert.match(prompts[1], /no es por sí sola una contradicción factual/)
      assert.match(prompts[1], /no aceptes cualquier diferencia/)
      assert.match(prompts[1], /exactitud, evalúa esa exigencia sin suavizarla/)
      assert.match(prompts[1], /simplemente repite o menciona/)
      assert.match(prompts[1], /en otro caso usa "context"/)
      assert.match(prompts[1], /explicación coherente con el veredicto/)
      assert.equal(bodies[0].generationConfig.temperature, 0.1)
      assert.equal(bodies[1].generationConfig.temperature, 0.2)
      for (const request of f.requests) {
        assert.equal(
          request.url,
          'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent'
        )
        assert.equal(request.options.method, 'POST')
      }
      assert.equal(JSON.stringify(result), JSON.stringify(analysis))
      assert.equal(f.timers.size, 0)
    }
  )
}

for (const claim of [
  'La Tierra tarda aproximadamente 365 días en completar una órbita.',
  'El trayecto mide exactamente 10 km.',
  'El vehículo no supera los 80 km/h.',
  'El agua hierve cerca de 100 °C si la presión es 1 atm.',
]) {
  test('búsqueda documental conserva significado: ' + claim, async () => {
    const f = fixture(async () => ({
      ok: true,
      json: async () => ({ results: [] }),
    }))
    await f.load('lib/tavily.js').searchSources('  ' + claim + '\n')
    assert.equal(f.requests.length, 1)
    const body = JSON.parse(f.requests[0].options.body)
    assert.equal(body.query, claim + ' fuentes documentación datos')
    assert.equal(body.max_results, 5)
    assert.equal(body.search_depth, 'advanced')
    assert.equal(body.include_answer, false)
  })
}

async function selectedSources(
  results,
  claim = 'Duración aproximada de la órbita terrestre'
) {
  const f = fixture(async () => ({ ok: true, json: async () => ({ results }) }))
  const selected = await f.load('lib/tavily.js').searchSources(claim)
  assert.equal(f.requests.length, 1)
  return JSON.parse(JSON.stringify(selected))
}
const candidate = (url, content, score) => ({
  title: 'Fuente simulada',
  url,
  content,
  ...(score === undefined ? {} : { score }),
})

test('selección: contenido, relevancia y procedencia; dominio no vence pertinencia', async () => {
  const results = [
    candidate('https://instagram.com/p/1', 'Datos de una publicación', 0.8),
    candidate('https://institution.example/study', 'Datos documentales', 0.8),
    candidate('https://institution.example/unrelated', 'Otro tema', 0.1),
    candidate('https://example.org/empty', '', 1),
    candidate(
      'https://facebook.com/post/2',
      'Información más pertinente',
      0.95
    ),
  ]
  const selected = await selectedSources(results)
  assert.deepEqual(
    selected.map((s) => s.url),
    [
      results[4].url,
      results[1].url,
      results[0].url,
      results[2].url,
      results[3].url,
    ]
  )
  assert.ok(
    selected.every(
      (s) => Object.keys(s).sort().join(',') === 'content,title,url'
    )
  )
  for (const source of selected)
    assert.equal(
      source.content,
      results.find((r) => r.url === source.url).content
    )
})

test('selección: scores ausentes o inválidos no inventan baja pertinencia', async () => {
  for (const score of [undefined, null, '0.9', NaN, 2]) {
    const results = [
      candidate('https://instagram.com/p/1', 'Social'),
      candidate('https://example.org/1', 'Documento uno', score),
      candidate('https://example.org/2', 'Documento dos', 0.99),
    ]
    const selected = await selectedSources(results)
    assert.deepEqual(
      selected.map((s) => s.url),
      [results[0].url, results[1].url, results[2].url]
    )
  }
})

test('duplicados: URL, seguimiento y fragmentos extensos idénticos; conserva parámetros de contenido', async () => {
  const content =
    'Fragmento documental compartido que describe mediciones, condiciones y resultados de un estudio. '
  const results = [
    candidate('https://example.org/doc?id=1', content, 0.9),
    candidate(
      'https://example.org/doc?id=1&utm_source=feed&utm_medium=social&fbclid=tracking#section',
      '',
      0.99
    ),
    candidate('https://copy.example/doc', content.replaceAll(' ', '  '), 0.8),
    candidate('https://example.org/doc?id=2', 'Contenido distinto', 0.7),
    candidate('https://example.org/doc?id=1', content, 0.6),
  ]
  const selected = await selectedSources(results)
  assert.deepEqual(
    selected.map((s) => s.url),
    [results[0].url, results[3].url]
  )
  assert.equal(selected[0].content, content)
})

test('selección: conserva redes pertinentes y no confunde dominios parecidos', async () => {
  const results = [
    candidate('https://www.instagram.com/p/1', 'Publicación original', 0.8),
    candidate('https://example.org/report', 'Resumen de la publicación', 0.8),
  ]
  for (const claim of [
    'La cuenta anunció una medida en Instagram',
    'La cuenta publicó en X',
    'La publicación está en https://instagram.com/p/1',
  ]) {
    const selected = await selectedSources(results, claim)
    assert.deepEqual(
      selected.map((s) => s.url),
      results.map((s) => s.url)
    )
  }
  const lookalike = [
    candidate('https://notinstagram.com/doc', 'Texto'),
    candidate('https://example.org/doc', 'Otro texto'),
  ]
  assert.deepEqual(
    (await selectedSources(lookalike)).map((s) => s.url),
    lookalike.map((s) => s.url)
  )
})

test('selección: conserva fuentes limitadas, vacías y menciones breves sin fingir independencia', async () => {
  const results = [
    candidate('https://instagram.com/p/1', 'Mención'),
    candidate('https://facebook.com/p/2', 'Mención'),
    candidate('https://example.org/empty', null),
  ]
  assert.equal((await selectedSources(results)).length, 3)
  assert.deepEqual(await selectedSources([]), [])
  const empty = [
    candidate('https://example.org/a', ''),
    candidate('https://example.org/b', null),
  ]
  assert.deepEqual(await selectedSources(empty), empty)
})

test('evidencia limitada: instrucciones llegan a Gemini y contrato HTTP conserva incertidumbre del modelo', async () => {
  const source = candidate(
    'https://instagram.com/p/1',
    'La publicación solo repite la afirmación.'
  )
  const analysis = {
    verdict: 'neutral',
    confidence: 12,
    explanation: 'No hay datos suficientes.',
    evidence: 'Solo hay una mención.',
    sourceStances: [{ url: source.url, stance: 'context' }],
  }
  const f = fixture(async (_url, _options, count) => ({
    ok: true,
    json: async () =>
      count === 1
        ? providers[0][4]
        : count === 2
          ? { results: [source] }
          : wrapGemini(analysis),
  }))
  const result = await f.run()
  assert.equal(f.requests.length, 3)
  assert.equal(result.status, 200)
  assert.equal(result.jsonBody.confidence, 12)
  assert.equal(result.jsonBody.verdict, 'neutral')
  assert.equal(result.jsonBody.sources[0].stance, 'context')
  assert.deepEqual(Object.keys(result.jsonBody).sort(), [
    'confidence',
    'evidence',
    'explanation',
    'sources',
    'verdict',
  ])
  const prompt = JSON.parse(f.requests[2].options.body).contents[0].parts[0]
    .text
  for (const instruction of [
    'no certifican autoridad ni veracidad',
    'no son evidencias independientes',
    'No uses el número de fuentes',
    'puede ser fuente primaria',
    'no prueba automáticamente la verdad',
    'clasifícalos como "context", usa "neutral"',
    'No presentes confianza elevada',
  ]) {
    assert.ok(prompt.includes(instruction), instruction)
  }
})

const PUBLIC_TEST_CLAIM =
  'La Tierra tarda aproximadamente 365 días en completar una órbita alrededor del Sol.'
const preparation = require('../api/src/lib/evidencePreparation')
test('2.4.1: cinco candidatos, grupos y una sola busqueda', async () => {
  const items = [
    candidate('https://es.wikipedia.org/a', 'Dato A', 0.8775715),
    candidate('https://instagram.com/p/a', 'Dato B', 0.86052185),
    candidate('https://instagram.com/p/b', 'Dato C', 0.8524574),
    candidate('https://www.ck12.org/a', 'Dato D', 0.8437023),
    candidate('https://es.wikipedia.org/b', 'Dato E', 0.8399576),
  ]
  assert.deepEqual(
    (await selectedSources(items)).map((s) => s.url),
    [0, 3, 4, 1, 2].map((i) => items[i].url)
  )
  assert.deepEqual(
    (await selectedSources(items, 'Lo publicado en Instagram')).map(
      (s) => s.url
    ),
    items.map((s) => s.url)
  )
})
for (const [score, order] of [
  [0.85, [1, 0, 2]],
  [0.8499, [0, 1, 2]],
]) {
  test('2.4.1: limite de grupo ' + score, async () => {
    const items = [
      candidate('https://instagram.com/a', 'A', 0.9),
      candidate('https://example.org/b', 'B', score),
      candidate('https://example.org/c', 'C', 0.81),
    ]
    assert.deepEqual(
      (await selectedSources(items)).map((s) => s.url),
      order.map((i) => items[i].url)
    )
  })
}
test('2.4.1: grupos anclados, sin encadenar ni saltar relevancia', async () => {
  const items = [
    candidate('https://instagram.com/a', 'A', 0.9),
    candidate('https://instagram.com/b', 'B', 0.86),
    candidate('https://example.org/c', 'C', 0.82),
  ]
  assert.deepEqual(
    (await selectedSources(items)).map((s) => s.url),
    items.map((s) => s.url)
  )
})
test('2.4.1: empates estables y no confundir X matematica con plataforma', async () => {
  const items = [
    candidate('https://instagram.com/a', 'A', 0.8),
    candidate('https://example.org/b', 'B', 0.8),
    candidate('https://example.org/c', 'C', 0.8),
  ]
  assert.deepEqual(
    (await selectedSources(items, 'La variable X vale 2')).map((s) => s.url),
    [items[1].url, items[2].url, items[0].url]
  )
})
test('2.4.1: limpieza exacta conserva matices, comentarios y promociones ambiguas', () => {
  const text =
    'No tarda exactamente 365 d\u00edas; tarda aproximadamente 365 d\u00edas. Distancia: 150 millones de km.'
  const meaningful =
    text +
    '\nFollow the evidence, not popularity.\nSigue nuestra cuenta\nComentario de otra persona'
  const source = candidate(
    'https://www.instagram.com/p/a',
    'Log In\nSign Up\nFollow\nReply\n' + meaningful
  )
  assert.equal(
    preparation.prepareEvidenceFragment(source, 'Periodo orbital'),
    meaningful
  )
  assert.equal(
    preparation.prepareEvidenceFragment(source, 'La interfaz muestra Follow'),
    source.content
  )
})
for (const url of [
  'https://example.org/a',
  'https://notinstagram.com/a',
  'https://facebook.com/a',
]) {
  test('2.4.1: no aplicar limpieza Instagram a ' + url, () => {
    assert.equal(
      preparation.prepareEvidenceFragment(candidate(url, 'Log In\nTexto')),
      'Log In\nTexto'
    )
  })
}
for (const content of [
  null,
  undefined,
  'Log In\nSign Up\nReply',
  'Sign up for Instagram to stay in the loop.',
]) {
  test('2.4.1: contenido ausente o solo ruido ' + String(content), () => {
    assert.equal(
      preparation.hasUsableEvidence(
        [candidate('https://instagram.com/a', content)],
        'Orbita'
      ),
      false
    )
  })
}
test('2.4.1: limpieza antes del limite de 800, sin alterar contenido original', () => {
  const content = 'Log In\n'.repeat(150) + 'A'.repeat(900)
  const source = candidate('https://instagram.com/a', content)
  assert.equal(
    preparation.prepareEvidenceFragment(source, 'Orbita'),
    'A'.repeat(800)
  )
  assert.equal(source.content, content)
})
test('2.4.1: deduplicar contenido original, no fragmentos limpiados', async () => {
  const content = 'Dato original extenso. '.repeat(8)
  const items = [
    candidate('https://instagram.com/a', 'Log In\n' + content, 0.9),
    candidate('https://instagram.com/b', 'Sign Up\n' + content, 0.9),
  ]
  const selected = await selectedSources(items)
  assert.equal(selected.length, 2)
  assert.equal(
    preparation.prepareEvidenceFragment(selected[0]),
    preparation.prepareEvidenceFragment(selected[1])
  )
})
test('2.4.1: fragmento limpio exacto en prompt, contrato y numero de llamadas', async () => {
  const url = 'https://instagram.com/p/synthetic'
  const content = 'Log In\nFollow\n' + PUBLIC_TEST_CLAIM
  const f = fixture(async (_url, _options, count) => ({
    ok: true,
    json: async () =>
      count === 1
        ? wrapGemini({
            claim: PUBLIC_TEST_CLAIM,
            isLikelySatire: false,
          })
        : count === 2
          ? { results: [candidate(url, content, 0.9)] }
          : wrapGemini({
              verdict: 'trust',
              confidence: 80,
              explanation: 'Simulada',
              evidence: 'Simulada',
              sourceStances: [{ url, stance: 'supports' }],
            }),
  }))
  const result = await f.run(PUBLIC_TEST_CLAIM)
  assert.equal(result.status, 200)
  assert.equal(f.requests.length, 3)
  const search = JSON.parse(f.requests[1].options.body)
  assert.equal(search.max_results, 5)
  assert.equal(
    search.query,
    PUBLIC_TEST_CLAIM + ' fuentes documentaci\u00f3n datos'
  )
  const prompt = JSON.parse(f.requests[2].options.body).contents[0].parts[0]
    .text
  assert.ok(prompt.includes('Contenido: ' + PUBLIC_TEST_CLAIM + '\n'))
  assert.equal(prompt.includes('Log In'), false)
  assert.deepEqual(Object.keys(result.jsonBody).sort(), [
    'confidence',
    'evidence',
    'explanation',
    'sources',
    'verdict',
  ])
})
test('2.4.1: solo ruido omite evaluacion final y conserva respuesta neutral', async () => {
  const f = fixture(async (_url, _options, count) => ({
    ok: true,
    json: async () =>
      count === 1
        ? wrapGemini({
            claim: PUBLIC_TEST_CLAIM,
            isLikelySatire: false,
          })
        : {
            results: [
              candidate('https://instagram.com/a', 'Log In\nSign Up', 0.99),
            ],
          },
  }))
  const result = await f.run(PUBLIC_TEST_CLAIM)
  assert.equal(result.jsonBody.verdict, 'neutral')
  assert.equal(f.requests.length, 2)
  assert.equal(result.jsonBody.confidence, 0)
})

const {
  normalizeClassification,
  buildSearchPolicy,
} = require('../api/src/lib/searchPolicy')
const { validateExtraction } = require('../api/src/lib/responseValidation')
const thematicCases = [
  ['science', 'La Tierra tarda aproximadamente 365 dias.', 'estudios datos'],
  [
    'health',
    'El tratamiento no reduce la fiebre en 2 horas.',
    'evidencia cl\u00ednica estudios',
  ],
  ['news', 'El evento ocurrio ayer en Santiago.', 'cobertura fuentes'],
  [
    'politics_law',
    'La norma chilena entro en vigor en 2024.',
    'documentos normativa',
  ],
  [
    'economy',
    'La inflacion fue de aproximadamente 3 %.',
    'estad\u00edsticas datos',
  ],
  [
    'history_geography',
    'La ciudad se fundo en 1900.',
    'referencias documentos',
  ],
  [
    'technology',
    'El equipo admite hasta 16 GB de memoria.',
    'documentaci\u00f3n t\u00e9cnica',
  ],
  [
    'general',
    'La afirmacion contiene varios temas.',
    'fuentes documentaci\u00f3n datos',
  ],
]
for (const [category, claim, suffix] of thematicCases) {
  test('2.4.2: flujo tematico ' + category, async () => {
    const url = 'https://example.org/document'
    const f = fixture(async (_url, _options, count) => ({
      ok: true,
      json: async () =>
        count === 1
          ? wrapGemini({
              claim,
              isLikelySatire: false,
              category,
              requiresOriginalSource: false,
            })
          : count === 2
            ? { results: [candidate(url, 'Contenido sintetico', 0.9)] }
            : wrapGemini({
                verdict: 'neutral',
                confidence: 20,
                explanation: 'Simulada',
                evidence: 'Simulada',
                sourceStances: [{ url, stance: 'context' }],
              }),
    }))
    const response = await f.run(claim)
    assert.equal(response.status, 200)
    assert.equal(f.requests.length, 3)
    const extraction = JSON.parse(f.requests[0].options.body)
    assert.equal(
      extraction.generationConfig.responseSchema.properties.category.enum
        .length,
      8
    )
    assert.ok(
      extraction.contents[0].parts[0].text.includes(
        'requiresOriginalSource=true'
      )
    )
    const search = JSON.parse(f.requests[1].options.body)
    assert.deepEqual(search, {
      query: claim + ' ' + suffix,
      search_depth: 'advanced',
      max_results: 5,
      include_answer: false,
    })
    assert.deepEqual(Object.keys(response.jsonBody).sort(), [
      'confidence',
      'evidence',
      'explanation',
      'sources',
      'verdict',
    ])
  })
}
for (const category of [
  undefined,
  null,
  42,
  {},
  [],
  true,
  'unknown',
  '__proto__',
  'constructor',
]) {
  test('2.4.2: categoria invalida ' + JSON.stringify(category), () => {
    const value = validateExtraction({
      claim: 'Texto no alterado',
      isLikelySatire: false,
      category,
      requiresOriginalSource: false,
    })
    assert.equal(value.category, 'general')
    assert.equal(
      buildSearchPolicy(value.claim, value).query,
      'Texto no alterado fuentes documentaci\u00f3n datos'
    )
  })
}
test('2.4.2: normaliza categoria sin alterar afirmacion', () => {
  const claim =
    '  No son exactamente 365 dias; aproximadamente 1 a\u00f1o, segun la norma de Chile de 2024.\n'
  const value = validateExtraction({
    claim,
    isLikelySatire: false,
    category: ' SCIENCE ',
    requiresOriginalSource: false,
  })
  assert.equal(value.category, 'science')
  assert.equal(value.claim, claim)
  assert.equal(
    buildSearchPolicy(claim, value).query,
    claim.trim() + ' estudios datos'
  )
})
for (const input of [undefined, null, 'false', 'true', 0, 1, {}, []]) {
  test('2.4.2: original desconocido ' + JSON.stringify(input), () => {
    const normalized = normalizeClassification({
      category: 'health',
      requiresOriginalSource: input,
    })
    assert.equal(normalized.requiresOriginalSource, null)
    assert.equal(
      buildSearchPolicy('No cambia 2 mg', normalized).query,
      'No cambia 2 mg fuentes documentaci\u00f3n datos'
    )
  })
}
test('2.4.2: factual frente a declaracion del mismo tema, fuentes primarias conservadas', async () => {
  const claim = 'La institucion anuncio un descubrimiento'
  const sources = [
    candidate(
      'https://instagram.com/p/primary',
      'Log In\nAnuncio original',
      0.9
    ),
    candidate('https://example.org/summary', 'Resumen', 0.88),
  ]
  for (const original of [true, false, null]) {
    const f = fixture(async () => ({
      ok: true,
      json: async () => ({ results: sources }),
    }))
    const selected = await f
      .load('lib/tavily.js')
      .searchSources(claim, undefined, {
        category: 'science',
        requiresOriginalSource: original,
      })
    assert.equal(f.requests.length, 1)
    const query = JSON.parse(f.requests[0].options.body).query
    assert.equal(
      query,
      claim +
        ' ' +
        (original === true
          ? 'publicaci\u00f3n declaraci\u00f3n original'
          : original === false
            ? 'estudios datos'
            : 'fuentes documentaci\u00f3n datos')
    )
    assert.equal(
      selected[0].url,
      original === true ? sources[0].url : sources[1].url
    )
    const primary = selected.find((s) => s.url === sources[0].url)
    assert.equal(
      preparation.prepareEvidenceFragment(primary, claim),
      'Anuncio original'
    )
  }
})
test('2.4.2: contrato antiguo sigue valido y campos base siguen estrictos', () => {
  assert.deepEqual(
    validateExtraction({ claim: 'Afirmacion', isLikelySatire: false }),
    {
      claim: 'Afirmacion',
      isLikelySatire: false,
      category: 'general',
      requiresOriginalSource: null,
    }
  )
  for (const value of [
    { claim: 42, isLikelySatire: false },
    { claim: 'A', isLikelySatire: 'false' },
    null,
  ])
    assert.throws(
      () => validateExtraction(value),
      (error) => error.code === 'INVALID_RESPONSE'
    )
})

for (const status of [300, 400, 401, 403, 429, 500, 599]) {
  for (const [operation, failAt] of [
    ['extract', 1],
    ['search', 2],
    ['analyze', 3],
  ]) {
    test('HTTP status seguro ' + status + ' en ' + operation, async () => {
      let cancelled = 0
      const f = fixture(async (_, __, count) => {
        if (
          count !== failAt &&
          !(operation !== 'search' && status === 429 && count > failAt)
        )
          return {
            ok: true,
            json: async () => (count === 1 ? providers[0][4] : providers[2][4]),
          }
        return {
          ok: false,
          status,
          get headers() {
            return assert.fail('No leer cabeceras')
          },
          get url() {
            return assert.fail('No leer URL')
          },
          json() {
            assert.fail('No leer JSON privado')
          },
          text() {
            assert.fail('No leer cuerpo privado')
          },
          body: {
            async cancel() {
              cancelled++
            },
          },
        }
      })
      const promise = f.run('PRIVATE_PROMPT')
      if (operation !== 'search' && status === 429) {
        await flush()
        f.tick(1000)
      }
      const response = await promise
      assert.deepEqual(JSON.parse(JSON.stringify(response)), {
        status: 502,
        jsonBody: {
          error:
            'No se pudo completar la verificación. Intenta de nuevo en unos segundos.',
        },
      })
      assert.deepEqual(JSON.parse(JSON.stringify(f.errors)), [
        [
          'verify_failed',
          { operation, code: 'HTTP_ERROR', httpStatus: status },
        ],
      ])
      const extra = operation !== 'search' && status === 429 ? 1 : 0
      assert.equal(f.requests.length, failAt + extra)
      assert.equal(cancelled, 1 + extra)
      assert.equal(f.timers.size, 0)
      assert.equal(
        JSON.stringify([response, f.errors]).includes('FAKE_KEY'),
        false
      )
      assert.equal(
        JSON.stringify([response, f.errors]).includes('PRIVATE_PROMPT'),
        false
      )
    })
  }
}
test('HTTP status rechaza tipos, rangos y errores ajenos sin coercion', () => {
  const { ProviderError, safeHttpStatus } = fixture(() =>
    assert.fail('No red')
  ).load('lib/providerHttp.js')
  for (const status of [
    undefined,
    null,
    '429',
    true,
    299,
    600,
    400.5,
    NaN,
    Infinity,
    {},
    {
      valueOf() {
        assert.fail('No coercion')
      },
    },
  ]) {
    const error = new ProviderError('HTTP_ERROR', status)
    assert.equal(Object.hasOwn(error, 'httpStatus'), false)
    error.httpStatus = status
    assert.equal(safeHttpStatus(error), undefined)
  }
  for (const code of [
    'TIMEOUT',
    'NETWORK_ERROR',
    'INVALID_RESPONSE',
    'CONFIGURATION',
    'OTHER',
  ]) {
    const error = new ProviderError(code, 429)
    assert.equal(Object.hasOwn(error, 'httpStatus'), false)
    error.httpStatus = 429
    assert.equal(safeHttpStatus(error), undefined)
  }
  for (const error of [
    null,
    undefined,
    { code: 'HTTP_ERROR', httpStatus: 429 },
    new Error('PRIVATE'),
  ])
    assert.equal(safeHttpStatus(error), undefined)
})

const analysisArgs = ['claim', 'USER_PRIVATE_TEXT', [], false]
function httpFailure(status) {
  return {
    ok: false,
    status,
    json: () => assert.fail('Do not read provider error body'),
    text: () => assert.fail('Do not read provider error body'),
    body: { cancel: async () => {} },
  }
}
for (const succeeds of [true, false]) {
  test(`analyze 503 retry: success=${succeeds}, same request and one quota admission`, async () => {
    const f = fixture(async (_, options, count) => {
      if (count === 1) return { ok: true, json: async () => providers[0][4] }
      if (count === 2) return { ok: true, json: async () => providers[2][4] }
      if (count === 3 || !succeeds) return httpFailure(503)
      return { ok: true, json: async () => providers[1][4] }
    })
    const promise = f.run()
    await flush()
    assert.equal(f.requests.length, 3)
    f.tick(499)
    await flush()
    assert.equal(f.requests.length, 3)
    f.tick(501)
    const result = await promise
    assert.equal(result.status, succeeds ? 200 : 502)
    assert.equal(f.requests.length, 4)
    assert.match(f.requests[2].url, /gemini-3\.1-flash-lite:/)
    assert.match(f.requests[3].url, /gemini-3\.5-flash-lite:/)
    for (const key of ['method', 'body', 'headers'])
      assert.deepEqual(f.requests[2].options[key], f.requests[3].options[key])
    assert.deepEqual(f.quota, { reserved: 1, finished: 1 })
    assert.equal(f.timers.size, 0)
    assert.equal(f.errors.length, succeeds ? 0 : 1)
    if (!succeeds) {
      assert.deepEqual(JSON.parse(JSON.stringify(f.errors)), [
        [
          'verify_failed',
          { operation: 'analyze', code: 'HTTP_ERROR', httpStatus: 503 },
        ],
      ])
      assert.equal(
        result.jsonBody.error,
        'No se pudo completar la verificaci\u00f3n. Intenta de nuevo en unos segundos.'
      )
    }
    assert.doesNotMatch(
      JSON.stringify([f.errors, result]),
      /FAKE_KEY|USER_PRIVATE_TEXT/
    )
  })
}
for (const status of [400, 401, 403, 500, 502, 504]) {
  test(`analyze does not retry HTTP ${status}`, async () => {
    const f = fixture(async () => httpFailure(status))
    await assert.rejects(
      f.load('lib/gemini.js').analyzeClaim(...analysisArgs),
      (e) => e.httpStatus === status
    )
    assert.equal(f.requests.length, 1)
    assert.equal(f.timers.size, 0)
  })
}
for (const phase of ['before', 'wait', 'second']) {
  test(`analyze cancellation ${phase} prevents further requests`, async () => {
    const controller = new AbortController()
    const f = fixture(async (_, { signal }, count) => {
      if (count === 1) {
        if (phase === 'before') controller.abort()
        return httpFailure(503)
      }
      return pending(signal)
    })
    const promise = f
      .load('lib/gemini.js')
      .analyzeClaim(...analysisArgs, controller.signal)
    const check = assert.rejects(promise, (e) => e.code === 'TIMEOUT')
    await flush()
    if (phase === 'second') {
      f.tick(1000)
      await flush()
    }
    controller.abort()
    await check
    assert.equal(f.requests.length, phase === 'second' ? 2 : 1)
    assert.equal(f.timers.size, 0)
  })
}
for (const duringWait of [true, false]) {
  test(`analysis shared 30s budget expires during ${duringWait ? 'wait' : 'second attempt'}`, async () => {
    const f = fixture(async (_, { signal }, count) => {
      if (count === 1) {
        f.tick(duringWait ? 29900 : 20000)
        return httpFailure(503)
      }
      return pending(signal)
    })
    const promise = f.load('lib/gemini.js').analyzeClaim(...analysisArgs)
    const check = assert.rejects(promise, (e) => e.code === 'TIMEOUT')
    await flush()
    if (!duringWait) {
      f.tick(1000)
      await flush()
    }
    f.tick(duringWait ? 100 : 9000)
    await check
    assert.equal(f.requests.length, duringWait ? 1 : 2)
    assert.equal(f.timers.size, 0)
  })
}
test('global 60s budget bounds retry and releases quota', async () => {
  const f = fixture(async (_, { signal }, count) => {
    if (count <= 2) {
      f.tick(count === 1 ? 29000 : 14000)
      return { ok: true, json: async () => providers[count === 1 ? 0 : 2][4] }
    }
    if (count === 3) return httpFailure(503)
    return pending(signal)
  })
  const promise = f.run()
  await flush()
  f.tick(1000)
  await flush()
  assert.equal(f.requests.length, 4)
  f.tick(16000)
  const result = await promise
  assert.equal(result.status, 502)
  assert.deepEqual(f.quota, { reserved: 1, finished: 1 })
  assert.equal(f.timers.size, 0)
  assert.equal(f.errors[0][1].code, 'TIMEOUT')
})
const analysisRetryCases = ['network', 'invalid-json', 'invalid-analysis']
for (const kind of analysisRetryCases) {
  test(`analyze does not retry ${kind}`, async () => {
    const f = fixture(async () => {
      if (kind === 'network') throw new Error('PRIVATE_KEY')
      return {
        ok: true,
        json: async () => {
          if (kind === 'invalid-json') throw new SyntaxError('PRIVATE_KEY')
          return { candidates: [] }
        },
      }
    })
    await assert.rejects(f.load('lib/gemini.js').analyzeClaim(...analysisArgs))
    assert.equal(f.requests.length, 1)
    assert.equal(f.timers.size, 0)
  })
}
test('abort after jitter timer fires prevents second fetch', async () => {
  const controller = new AbortController()
  const f = fixture(async () => httpFailure(503))
  const promise = f
    .load('lib/gemini.js')
    .analyzeClaim(...analysisArgs, controller.signal)
  const check = assert.rejects(promise, (e) => e.code === 'TIMEOUT')
  await flush()
  f.tick(1000)
  controller.abort()
  await check
  assert.equal(f.requests.length, 1)
  assert.equal(f.timers.size, 0)
})
test('already aborted analysis starts no request', async () => {
  const controller = new AbortController()
  controller.abort()
  const f = fixture(async () => assert.fail('No request allowed'))
  await assert.rejects(
    f.load('lib/gemini.js').analyzeClaim(...analysisArgs, controller.signal),
    (e) => e.code === 'TIMEOUT'
  )
  assert.equal(f.requests.length, 0)
  assert.equal(f.timers.size, 0)
})

const justificationUrl = 'https://instagram.com/p/public-evidence'
const justificationFragment =
  'La Tierra no tarda exactamente 365 dias. Aproximadamente 365 dias por orbita.'
const validJustification = {
  url: justificationUrl,
  stance: 'supports',
  quote: 'Aproximadamente 365 dias por orbita.',
  reason: 'El fragmento indica una duracion aproximada.',
}
for (const [name, changes, expected] of [
  ['literal', {}, 'supports'],
  ['contradiction', { stance: 'contradicts' }, 'contradicts'],
  [
    'whitespace',
    { quote: 'Aproximadamente\n 365\t dias por orbita.' },
    'supports',
  ],
  [
    'changed number',
    { quote: 'Aproximadamente 366 dias por orbita.' },
    'context',
  ],
  [
    'removed negation',
    { quote: 'La Tierra tarda exactamente 365 dias.' },
    'context',
  ],
  [
    'changed case',
    { quote: 'aproximadamente 365 dias por orbita.' },
    'context',
  ],
  [
    'changed punctuation',
    { quote: 'Aproximadamente 365 dias por orbita!' },
    'context',
  ],
  ['paraphrase', { quote: 'Un giro dura alrededor de un anio.' }, 'context'],
  ['ellipsis', { quote: 'La Tierra...365 dias.' }, 'context'],
  ['missing quote', { quote: undefined }, 'context'],
  ['missing reason', { reason: undefined }, 'context'],
  ['empty quote', { quote: '  \n' }, 'context'],
  ['empty reason', { reason: '  ' }, 'context'],
  ['quote object', { quote: {} }, 'context'],
  ['reason array', { reason: [] }, 'context'],
  ['quote null', { quote: null }, 'context'],
  ['reason numeric', { reason: 12 }, 'context'],
  ['quote too long', { quote: 'x'.repeat(301) }, 'context'],
  ['reason too long', { reason: 'x'.repeat(301) }, 'context'],
  ['reason boundary', { reason: 'x'.repeat(300) }, 'supports'],
]) {
  test('justification: ' + name, () => {
    const f = fixture(async () => assert.fail('No network'))
    const { validateAnalysis, validateSourceJustifications } = f.load(
      'lib/responseValidation.js'
    )
    const analysis = {
      ...validAnalysis,
      sourceStances: [{ ...validJustification, ...changes }],
    }
    const result = validateSourceJustifications(
      validateAnalysis(analysis),
      [{ url: justificationUrl }],
      [justificationFragment]
    )
    assert.equal(result.sourceStances[0].stance, expected)
  })
}
for (const content of ['', '  ', null]) {
  test('justification: empty prepared fragment ' + String(content), () => {
    const f = fixture(async () => assert.fail('No network'))
    const { prepareEvidenceFragment } = f.load('lib/evidencePreparation.js')
    const { validateSourceJustifications } = f.load('lib/responseValidation.js')
    const source = { url: justificationUrl, content }
    for (const stance of ['supports', 'contradicts']) {
      const result = validateSourceJustifications(
        {
          ...validAnalysis,
          sourceStances: [{ ...validJustification, stance }],
        },
        [source],
        [prepareEvidenceFragment(source)]
      )
      assert.equal(result.sourceStances[0].stance, 'context')
    }
  })
}
for (const quote of ['x'.repeat(300), 'x'.repeat(301)]) {
  test('justification: quote length boundary ' + quote.length, () => {
    const f = fixture(async () => assert.fail('No network'))
    const result = f
      .load('lib/responseValidation.js')
      .validateSourceJustifications(
        { ...validAnalysis, sourceStances: [{ ...validJustification, quote }] },
        [{ url: justificationUrl }],
        ['x'.repeat(800)]
      )
    assert.equal(
      result.sourceStances[0].stance,
      quote.length === 300 ? 'supports' : 'context'
    )
  })
}
test('justification: accents and units are not normalized away', () => {
  const f = fixture(async () => assert.fail('No network'))
  const validate = f.load(
    'lib/responseValidation.js'
  ).validateSourceJustifications
  const fragment = 'Duraci\u00f3n: 365 d\u00edas; velocidad: 30 km/s.'
  for (const quote of ['Duracion: 365 dias', 'velocidad: 30 m/s.']) {
    assert.equal(
      validate(
        { ...validAnalysis, sourceStances: [{ ...validJustification, quote }] },
        [{ url: justificationUrl }],
        [fragment]
      ).sourceStances[0].stance,
      'context'
    )
  }
})
test('justification: mixed sources, exact prepared prompt and unchanged HTTP contract', async () => {
  const url2 = 'https://facebook.com/post/2'
  const url3 = 'https://example.org/truncated'
  const results = [
    {
      title: 'Social primary',
      url: justificationUrl,
      content: 'Log In\nFollow\n' + justificationFragment,
    },
    { title: 'Different source', url: url2, content: 'Un texto distinto.' },
    {
      title: 'Truncated',
      url: url3,
      content: 'x'.repeat(800) + 'HIDDEN_QUOTE',
    },
  ]
  const analysis = {
    ...validAnalysis,
    verdict: 'trust',
    confidence: 95,
    sourceStances: [
      validJustification,
      { ...validJustification, url: url2 },
      { ...validJustification, url: url3, quote: 'HIDDEN_QUOTE' },
      { ...validJustification, url: 'https://unknown.example' },
    ],
  }
  const f = fixture(async (_, options, count) => ({
    ok: true,
    json: async () =>
      count === 1
        ? providers[0][4]
        : count === 2
          ? { results }
          : wrapGemini(analysis),
  }))
  const result = await f.run()
  assert.equal(result.status, 200)
  assert.equal(f.requests.length, 3)
  assert.deepEqual(
    result.jsonBody.sources.map((x) => x.stance),
    ['supports', 'context', 'context']
  )
  assert.equal(result.jsonBody.confidence, 95)
  const prompt = JSON.parse(f.requests[2].options.body).contents[0].parts[0]
    .text
  assert.ok(prompt.includes('Contenido: ' + justificationFragment))
  assert.ok(!prompt.includes('Log In'))
  assert.ok(!prompt.includes('HIDDEN_QUOTE'))
  assert.doesNotMatch(JSON.stringify(result.jsonBody), /"quote"|"reason"/)
  assert.deepEqual(Object.keys(result.jsonBody).sort(), [
    'confidence',
    'evidence',
    'explanation',
    'sources',
    'verdict',
  ])
})
test('justification: all context does not recalibrate high confidence (known limitation)', async () => {
  const analysis = {
    ...validAnalysis,
    verdict: 'trust',
    confidence: 99,
    sourceStances: [{ ...validJustification, quote: 'NOT_IN_FRAGMENT' }],
  }
  const f = fixture(async (_, options, count) => ({
    ok: true,
    json: async () =>
      count === 1
        ? providers[0][4]
        : count === 2
          ? {
              results: [
                {
                  title: 'Source',
                  url: justificationUrl,
                  content: justificationFragment,
                },
              ],
            }
          : wrapGemini(analysis),
  }))
  const result = await f.run()
  assert.equal(result.jsonBody.sources[0].stance, 'context')
  assert.equal(result.jsonBody.verdict, 'trust')
  assert.equal(result.jsonBody.confidence, 99)
})
test('justification: duplicate matching references still degrade to context', async () => {
  const analysis = {
    ...validAnalysis,
    sourceStances: [validJustification, validJustification],
  }
  const f = fixture(async (_, options, count) => ({
    ok: true,
    json: async () =>
      count === 1
        ? providers[0][4]
        : count === 2
          ? {
              results: [
                {
                  title: 'Source',
                  url: justificationUrl,
                  content: justificationFragment,
                },
              ],
            }
          : wrapGemini(analysis),
  }))
  assert.equal((await f.run()).jsonBody.sources[0].stance, 'context')
})
test('justification: validation reuses the exact prompt fragments without preparing again', async () => {
  const source = {
    title: 'Source',
    url: justificationUrl,
    content: justificationFragment,
  }
  let prepared = 0
  const f = fixture(async (_, options) => {
    const prompt = JSON.parse(options.body).contents[0].parts[0].text
    assert.ok(prompt.includes('Contenido: ' + justificationFragment))
    source.content = 'Changed after request preparation'
    return {
      ok: true,
      json: async () =>
        wrapGemini({ ...validAnalysis, sourceStances: [validJustification] }),
    }
  })
  const preparation = f.load('lib/evidencePreparation.js')
  const original = preparation.prepareEvidenceFragment
  preparation.prepareEvidenceFragment = (...args) => {
    prepared++
    return original(...args)
  }
  const result = await f
    .load('lib/gemini.js')
    .analyzeClaim('claim', 'public text', [source], false)
  assert.equal(prepared, 1)
  assert.equal(result.sourceStances[0].stance, 'supports')
})
test('justification: 503 retry preserves new schema, request and validated stance', async () => {
  const f = fixture(async (_, options, count) =>
    count === 1
      ? httpFailure(503)
      : {
          ok: true,
          json: async () =>
            wrapGemini({
              ...validAnalysis,
              sourceStances: [validJustification],
            }),
        }
  )
  const promise = f.load('lib/gemini.js').analyzeClaim(
    'claim',
    'public text',
    [
      {
        title: 'Source',
        url: justificationUrl,
        content: justificationFragment,
      },
    ],
    false
  )
  await flush()
  f.tick(1000)
  const result = await promise
  assert.equal(result.sourceStances[0].stance, 'supports')
  assert.equal(f.requests.length, 2)
  assert.equal(f.requests[0].options.body, f.requests[1].options.body)
  const schema = JSON.parse(f.requests[0].options.body).generationConfig
    .responseSchema.properties.sourceStances.items
  assert.ok(
    schema.required.includes('quote') && schema.required.includes('reason')
  )
  assert.equal(f.timers.size, 0)
})

for (const failure of [503, 429, 'TIMEOUT']) {
  test(`provider resilience: primary ${failure} uses fallback within shared budget`, async () => {
    const logs = []
    const f = fixture(async (_, { signal }, count) => {
      if (count === 1)
        return failure === 'TIMEOUT' ? pending(signal) : httpFailure(failure)
      return { ok: true, json: async () => providers[1][4] }
    })
    const promise = f
      .load('lib/gemini.js')
      .analyzeClaim(...analysisArgs, undefined, (data) => logs.push(data))
    await flush()
    if (failure === 'TIMEOUT') {
      f.tick(17999)
      await flush()
      assert.equal(f.requests[0].options.signal.aborted, false)
      f.tick(1)
      await flush()
      assert.equal(f.requests[0].options.signal.aborted, true)
    }
    f.tick(1000)
    await promise
    assert.equal(f.requests.length, 2)
    assert.match(
      f.requests[0].url,
      /models\/gemini-3\.1-flash-lite:generateContent$/
    )
    assert.match(
      f.requests[1].url,
      /models\/gemini-3\.5-flash-lite:generateContent$/
    )
    assert.equal(f.requests[0].options.body, f.requests[1].options.body)
    assert.equal(logs.length, 1)
    assert.equal(logs[0].provider, 'gemini')
    assert.equal(logs[0].model, 'gemini-3.1-flash-lite')
    assert.equal(logs[0].operation, 'analyze')
    assert.equal(logs[0].code, failure === 'TIMEOUT' ? 'TIMEOUT' : 'HTTP_ERROR')
    assert.doesNotMatch(JSON.stringify(logs), /FAKE_KEY|USER_PRIVATE_TEXT/)
    assert.equal(f.timers.size, 0)
  })
}
for (const key of ['GEMINI_MODEL', 'GEMINI_FALLBACK_MODEL']) {
  for (const value of [
    '',
    'https://invalid.example',
    '../private',
    'gemini-ok?key=PRIVATE',
    'gemini-ok\n',
    'x'.repeat(101),
  ]) {
    test(`model configuration rejects ${key} invalid value without fetching`, async () => {
      const f = fixture(() => assert.fail('No network'), {
        GEMINI_API_KEY: 'FAKE_KEY',
        [key]: value,
      })
      for (const [file, method, args] of [
        ['gemini.js', 'analyzeClaim', analysisArgs],
        ['claimExtraction.js', 'extractClaim', ['text']],
      ])
        await assert.rejects(
          f.load('lib/' + file)[method](...args),
          (e) =>
            e.code === 'CONFIGURATION' &&
            !e.message.includes(value || 'PRIVATE')
        )
      assert.equal(f.requests.length, 0)
    })
  }
}
test('configured models are shared by extraction and analysis, logs reach context', async () => {
  const f = fixture(
    async (_, options, count) => {
      if (count === 1) return { ok: true, json: async () => providers[0][4] }
      if (count === 2) return { ok: true, json: async () => providers[2][4] }
      if (count === 3) return httpFailure(503)
      return { ok: true, json: async () => providers[1][4] }
    },
    {
      GEMINI_API_KEY: 'FAKE_KEY',
      TAVILY_API_KEY: 'FAKE_KEY',
      GEMINI_MODEL: 'gemini-primary',
      GEMINI_FALLBACK_MODEL: 'gemini-backup',
    }
  )
  const promise = f.run()
  await flush()
  f.tick(1000)
  assert.equal((await promise).status, 200)
  assert.match(f.requests[0].url, /models\/gemini-primary:/)
  assert.match(f.requests[2].url, /models\/gemini-primary:/)
  assert.match(f.requests[3].url, /models\/gemini-backup:/)
  assert.equal(f.warnings.length, 1)
  assert.equal(f.warnings[0][1].model, 'gemini-primary')
  assert.doesNotMatch(JSON.stringify(f.warnings), /FAKE_KEY|USER_PRIVATE_TEXT/)
})

for (const failure of [503, 429, 'TIMEOUT']) {
  test(`extraction resilience: primary ${failure} uses fallback within shared budget`, async () => {
    const logs = []
    const f = fixture(async (_, { signal }, count) => {
      if (count === 1)
        return failure === 'TIMEOUT' ? pending(signal) : httpFailure(failure)
      return { ok: true, json: async () => providers[0][4] }
    })
    const promise = f
      .load('lib/claimExtraction.js')
      .extractClaim('USER_PRIVATE_TEXT', undefined, (data) => logs.push(data))
    await flush()
    if (failure === 'TIMEOUT') {
      f.tick(17999)
      await flush()
      assert.equal(f.requests[0].options.signal.aborted, false)
      f.tick(1)
      await flush()
      assert.equal(f.requests[0].options.signal.aborted, true)
    }
    f.tick(1000)
    await promise
    assert.equal(f.requests.length, 2)
    assert.match(
      f.requests[0].url,
      /models\/gemini-3\.1-flash-lite:generateContent$/
    )
    assert.match(
      f.requests[1].url,
      /models\/gemini-3\.5-flash-lite:generateContent$/
    )
    assert.equal(f.requests[0].options.body, f.requests[1].options.body)
    assert.equal(logs.length, 1)
    assert.equal(logs[0].provider, 'gemini')
    assert.equal(logs[0].model, 'gemini-3.1-flash-lite')
    assert.equal(logs[0].operation, 'extract')
    assert.equal(logs[0].code, failure === 'TIMEOUT' ? 'TIMEOUT' : 'HTTP_ERROR')
    assert.doesNotMatch(JSON.stringify(logs), /FAKE_KEY|USER_PRIVATE_TEXT/)
    assert.equal(f.timers.size, 0)
  })
}

test('extraction fallback: global cancellation during wait prevents backup', async () => {
  const f = fixture(async () => httpFailure(503))
  const parent = new AbortController()
  const promise = f
    .load('lib/claimExtraction.js')
    .extractClaim('USER_PRIVATE_TEXT', parent.signal)
  const check = assert.rejects(promise, (e) => e.code === 'TIMEOUT')
  await flush()
  parent.abort()
  await check
  f.tick(1000)
  assert.equal(f.requests.length, 1)
  assert.equal(f.timers.size, 0)
})

test('extraction fallback: both 503 failures consume only one admission', async () => {
  const f = fixture(async () => httpFailure(503))
  const promise = f.run()
  await flush()
  f.tick(1000)
  assert.equal((await promise).status, 502)
  assert.equal(f.requests.length, 2)
  assert.equal(f.quota.reserved, 1)
  assert.equal(f.quota.finished, 1)
  assert.equal(f.errors[0][1].operation, 'extract')
  assert.equal(f.warnings.length, 2)
  assert.equal(f.timers.size, 0)
})
