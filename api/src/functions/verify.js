const {
  authorizeDemo,
  reserveDemo,
  finishDemo,
  demoErrorResponse,
} = require('../lib/demoAccess')
const { hasUsableEvidence } = require('../lib/evidencePreparation')
const {
  createDeadline,
  safeErrorCode,
  safeHttpStatus,
  OPERATION_TIMEOUT_MS,
} = require('../lib/providerHttp')
const { app } = require('@azure/functions')
const { extractClaim } = require('../lib/claimExtraction')
const { searchSources } = require('../lib/tavily')
const { analyzeClaim } = require('../lib/gemini')

function extractDomain(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

/**
 * Combina las fuentes reales (Tavily) con el análisis del modelo (Gemini)
 * en la misma forma que espera ResultPanel en el frontend.
 */
function buildResponsePayload(sources, analysis) {
  const suppliedUrls = new Set(sources.map((source) => source.url))
  const stanceByUrl = new Map()
  // Coincidencia exacta: no inventar equivalencias ni aceptar URLs ajenas.
  // Toda referencia repetida queda como contexto, independientemente del orden.
  for (const reference of analysis.sourceStances ?? []) {
    if (!suppliedUrls.has(reference.url)) continue
    if (stanceByUrl.has(reference.url)) {
      stanceByUrl.set(reference.url, 'context')
    } else {
      stanceByUrl.set(
        reference.url,
        ['supports', 'contradicts', 'context'].includes(reference.stance)
          ? reference.stance
          : 'context'
      )
    }
  }

  const payload = {
    verdict: analysis.verdict,
    confidence: analysis.confidence,
    explanation: analysis.explanation,
    evidence: analysis.evidence,
    sources: sources.map((s) => ({
      name: s.title,
      domain: extractDomain(s.url),
      url: s.url,
      stance: stanceByUrl.get(s.url) ?? 'context',
    })),
  }
  return payload
}

app.http('verify', {
  methods: ['POST'],
  authLevel: 'anonymous',
  route: 'verify',
  handler: async (request, context) => {
    let demoConfig
    try {
      demoConfig = authorizeDemo(request)
    } catch (error) {
      return demoErrorResponse(error)
    }
    let body
    try {
      body = await request.json()
    } catch {
      return {
        status: 400,
        jsonBody: { error: 'El cuerpo de la solicitud debe ser JSON válido.' },
      }
    }

    const text = typeof body?.text === 'string' ? body.text.trim() : ''
    if (!text || text.length < 10) {
      return {
        status: 400,
        jsonBody: {
          error: 'Falta el texto a verificar (mínimo 10 caracteres).',
        },
      }
    }

    if (text.length > 50_000) {
      return {
        status: 400,
        jsonBody: {
          error: 'El texto a verificar supera el máximo de 50000 caracteres.',
        },
      }
    }

    let reservation
    try {
      reservation = await reserveDemo(demoConfig)
    } catch (error) {
      return demoErrorResponse(error)
    }
    const deadline = createDeadline(OPERATION_TIMEOUT_MS)
    let operation = 'extract'
    const reportGemini = (details) =>
      context.warn('gemini_attempt_failed', details)
    try {
      // 1) Identificar la afirmación puntual a verificar (US04) — evita que se
      //    diluya en posts largos con mucho contexto alrededor de un solo dato.
      const { claim, isLikelySatire, category, requiresOriginalSource } =
        await extractClaim(text, deadline.signal, reportGemini)

      // 2) Buscar fuentes sobre esa afirmación específica, no sobre el post entero.
      operation = 'search'
      deadline.signal.throwIfAborted()
      const sources = await searchSources(claim, deadline.signal, {
        category,
        requiresOriginalSource,
      })

      // Comprobar el mismo fragmento que recibe Gemini; no mide calidad ni veracidad.
      const hasUsableContent = hasUsableEvidence(sources, claim)
      if (!hasUsableContent) {
        return {
          status: 200,
          jsonBody: buildResponsePayload(sources, {
            verdict: 'neutral',
            confidence: 0, // Ausencia de evidencia; no es una probabilidad calibrada.
            explanation:
              'No hay evidencia suficiente para evaluar esta afirmación.',
            evidence:
              'La búsqueda no proporcionó fuentes con contenido textual utilizable. No se puede concluir si la afirmación es verdadera o falsa.',
            sourceStances: [],
          }),
        }
      }

      // 3) Analizar con el texto completo como contexto + la señal de sátira.
      operation = 'analyze'
      deadline.signal.throwIfAborted()
      const analysis = await analyzeClaim(
        claim,
        text,
        sources,
        isLikelySatire,
        deadline.signal,
        reportGemini
      )

      return {
        status: 200,
        jsonBody: buildResponsePayload(sources, analysis),
      }
    } catch (err) {
      const httpStatus = safeHttpStatus(err)
      context.error('verify_failed', {
        operation,
        code: safeErrorCode(err),
        ...(httpStatus === undefined ? {} : { httpStatus }),
      })
      return {
        status: 502,
        jsonBody: {
          error:
            'No se pudo completar la verificación. Intenta de nuevo en unos segundos.',
        },
      }
    } finally {
      deadline.dispose()
      try {
        await finishDemo(reservation)
      } catch {
        context.error('demo_control_release_failed')
      }
    }
  },
})
