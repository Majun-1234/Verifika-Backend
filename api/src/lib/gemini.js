const { prepareEvidenceFragment } = require('./evidencePreparation')
const {
  parseGeminiResponse,
  validateAnalysis,
  validateSourceJustifications,
} = require('./responseValidation')
const {
  fetchJson,
  ProviderError,
  GEMINI_TIMEOUT_MS,
  createDeadline,
  safeHttpStatus,
  safeErrorCode,
} = require('./providerHttp')
const {
  getGeminiModels,
  geminiEndpoint,
  reportGeminiFailure,
} = require('./geminiConfig')

const RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    verdict: {
      type: 'STRING',
      enum: ['trust', 'caution', 'alert', 'neutral'],
      description:
        'trust=probablemente confiable, caution=cuestionable, alert=probablemente falsa, neutral=no hay evidencia suficiente',
    },
    confidence: {
      type: 'INTEGER',
      description: 'Nivel de confianza del análisis, de 0 a 100.',
    },
    explanation: {
      type: 'STRING',
      description:
        'Una o dos frases simples explicando el veredicto a alguien sin contexto técnico.',
    },
    evidence: {
      type: 'STRING',
      description:
        'Párrafo breve citando qué encontraron las fuentes y cómo se relaciona con la afirmación.',
    },
    sourceStances: {
      type: 'ARRAY',
      description:
        'Para cada fuente recibida, cómo se relaciona con la afirmación.',
      items: {
        type: 'OBJECT',
        properties: {
          url: { type: 'STRING' },
          quote: {
            type: 'STRING',
            description:
              'Cita literal continua del fragmento de esta fuente, maximo 300 caracteres. Para context puede estar vacia.',
          },
          reason: {
            type: 'STRING',
            description:
              'Justificacion individual de la postura, maximo 300 caracteres. Para context puede estar vacia.',
          },
          stance: {
            type: 'STRING',
            enum: ['supports', 'contradicts', 'context'],
          },
        },
        required: ['url', 'stance', 'quote', 'reason'],
      },
    },
  },
  required: [
    'verdict',
    'confidence',
    'explanation',
    'evidence',
    'sourceStances',
  ],
}

function buildPrompt(claim, originalText, sources, isLikelySatire, fragments) {
  const sourcesBlock = sources
    .map(
      (s, i) =>
        `[${i + 1}] ${s.title}\nURL: ${s.url}\nContenido: ${fragments[i]}`
    )
    .join('\n\n')

  const satireNote = isLikelySatire
    ? `\nNOTA: este texto fue preclasificado como probable humor/sátira (tono absurdo, no busca pasar por información real). Si al revisar las fuentes confirmas que efectivamente es una broma o exageración evidente y no una afirmación seria, usa el veredicto "caution" (no "alert"), y dilo explícitamente en la explicación — algo como "esto es contenido humorístico, no una noticia real" — para que el usuario entienda que no es un intento de engañar, aunque igual conviene aclararlo si se comparte fuera de contexto.\n`
    : ''

  return `Eres un verificador de datos imparcial. Evalúa la siguiente afirmación usando ÚNICAMENTE la evidencia de las fuentes entregadas abajo. No inventes información que no esté en ellas.

TEXTO ORIGINAL DE LA PUBLICACIÓN:
"${originalText}"

AFIRMACIÓN ESPECÍFICA A VERIFICAR:
"${claim}"
${satireNote}
FUENTES ENCONTRADAS (sobre la afirmación específica):
${sourcesBlock || '(no se encontraron fuentes relacionadas)'}

Instrucciones:
- Para cada supports o contradicts, proporciona quote (cita literal continua del Contenido de esa misma fuente) y reason (justificacion individual), cada uno de maximo 300 caracteres. No traduzcas ni parafrasees la cita, no agregues puntos suspensivos ni combines pasajes. Si no puedes aportar ambos, usa context.
- El orden de las fuentes y la procedencia del dominio no certifican autoridad ni veracidad. Comprueba la pertinencia del fragmento, qué dato aporta y si responde a la afirmación; una página institucional no relacionada tampoco es respaldo.
- Varias URL que reproducen el mismo contenido no son evidencias independientes. No uses el número de fuentes como prueba de veracidad.
- Una publicación social puede ser fuente primaria sobre lo publicado o sucedido allí, pero no prueba automáticamente la verdad de lo que afirma. Distingue ambas preguntas según el texto original.
- Si solo hay repeticiones, menciones o fragmentos insuficientes para evaluar la afirmación, clasifícalos como "context", usa "neutral" y expresa la limitación. No presentes confianza elevada por falta de evidencia ni inventes una calibración estadística.
- Evalúa el significado completo de la afirmación, no palabras aisladas. Conserva aproximaciones, negaciones, cantidades, unidades y condiciones.
- Si la afirmación extraída difiere del texto original, prevalece el texto original: no evalúes una versión más tajante o precisa que la que el usuario expresó.
- "Aproximadamente", "alrededor de" y "cerca de" no significan "exactamente". Una diferencia de precisión compatible con una aproximación razonable no es por sí sola una contradicción factual ni motivo para un veredicto cuestionable.
- Juzga si la aproximación es razonable según la evidencia, las unidades y el contexto; no aceptes cualquier diferencia por incluir una aproximación. Si el texto exige exactitud, evalúa esa exigencia sin suavizarla. Si falta evidencia para decidir, usa "neutral".
- Una fuente que simplemente repite o menciona la afirmación no es automáticamente evidencia de respaldo. Asigna "supports" o "contradicts" solo cuando el contenido aportado contenga datos que sustenten esa relación; en otro caso usa "context".
- Explica qué dato de las fuentes justifica la conclusión sobre el texto original y mantén la explicación coherente con el veredicto, sin inventar evidencia.
- Si las fuentes respaldan la afirmación con claridad, usa "trust".
- Si hay evidencia mixta, contexto faltante, o la afirmación exagera algo real, usa "caution".
- Si las fuentes contradicen la afirmación o señalan manipulación, usa "alert".
- Si no hay fuentes suficientes para concluir, usa "neutral" y confidence bajo.
- Sé conservador: ante la duda, no afirmes algo como falso sin evidencia clara.
- Responde en español, en tono simple y directo, sin tecnicismos.`
}

// A cancelled wait never starts another request and leaves no timer/listener behind.
function waitForRetry(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new ProviderError('TIMEOUT'))
    const cleanup = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
    }
    const onAbort = () => {
      cleanup()
      reject(new ProviderError('TIMEOUT'))
    }
    const timer = setTimeout(() => {
      cleanup()
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Analiza una afirmación contra las fuentes recolectadas (US04, US08, US09).
 * claim: frase específica extraída para buscar (más precisa que el texto crudo).
 * originalText: el post completo, como contexto adicional para el modelo.
 * isLikelySatire: señal del paso de extracción, para calibrar el veredicto.
 */
async function analyzeClaim(
  claim,
  originalText,
  sources,
  isLikelySatire,
  signal,
  report
) {
  const models = getGeminiModels()
  const apiKey = process.env.GEMINI_API_KEY
  if (!apiKey) {
    throw new ProviderError('CONFIGURATION')
  }

  const fragments = sources.map((source) =>
    prepareEvidenceFragment(source, claim)
  )
  const options = {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify({
      contents: [
        {
          role: 'user',
          parts: [
            {
              text: buildPrompt(
                claim,
                originalText,
                sources,
                isLikelySatire,
                fragments
              ),
            },
          ],
        },
      ],
      generationConfig: {
        responseMimeType: 'application/json',
        responseSchema: RESPONSE_SCHEMA,
        temperature: 0.2,
      },
    }),
  }
  // Both attempts and the jitter share this budget; the parent bounds all providers.
  const deadline = createDeadline(GEMINI_TIMEOUT_MS, signal)
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (deadline.signal.aborted) throw new ProviderError('TIMEOUT')
      const model = attempt === 0 ? models.primary : models.fallback
      try {
        const data = await fetchJson(
          geminiEndpoint(model),
          options,
          attempt === 0 ? 18_000 : GEMINI_TIMEOUT_MS,
          deadline.signal
        )
        return validateSourceJustifications(
          validateAnalysis(parseGeminiResponse(data)),
          sources,
          fragments
        )
      } catch (error) {
        reportGeminiFailure(report, model, 'analyze', error)
        if (deadline.signal.aborted) throw new ProviderError('TIMEOUT')
        if (
          attempt !== 0 ||
          !(
            [503, 429].includes(safeHttpStatus(error)) ||
            safeErrorCode(error) === 'TIMEOUT'
          )
        )
          throw error
        await waitForRetry(
          500 + Math.floor(Math.random() * 501),
          deadline.signal
        )
      }
    }
  } finally {
    deadline.dispose()
  }
}

module.exports = { analyzeClaim }
