const { CATEGORIES } = require('./searchPolicy')
const {
  parseGeminiResponse,
  validateExtraction,
} = require('./responseValidation')
const {
  fetchJson,
  ProviderError,
  GEMINI_TIMEOUT_MS,
} = require('./providerHttp')
const {
  getGeminiModels,
  geminiEndpoint,
  reportGeminiFailure,
} = require('./geminiConfig')

const RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    claim: {
      type: 'STRING',
      description:
        'La afirmación factual más específica y verificable del texto, resumida en una frase corta optimizada para buscarla en la web (sin emojis, sin relleno). Si el texto es pura opinión sin afirmación factual, usa el tema principal.',
    },
    category: {
      type: 'STRING',
      enum: CATEGORIES,
      description:
        'Tema dominante; general si es ambiguo, mixto o no cubierto.',
    },
    requiresOriginalSource: {
      type: 'BOOLEAN',
      description:
        'Comprobar una publicacion, declaracion o anuncio original; no implica una red social.',
    },
    isLikelySatire: {
      type: 'BOOLEAN',
      description:
        'true si el texto es claramente humor, sátira, meme o broma (tono absurdo a propósito, exageración evidente, contexto claramente no serio), no una afirmación que pretenda pasar por hecho real.',
    },
  },
  required: ['claim', 'isLikelySatire', 'category', 'requiresOriginalSource'],
}

function buildPrompt(text) {
  return `Analiza el siguiente texto de una red social.

TEXTO:
"${text}"

Reglas de fidelidad:
- Conserva aproximaciones ("aproximadamente", "alrededor de", "cerca de"), negaciones, cantidades, unidades y condiciones del texto original.
- No transformes una afirmación aproximada en una afirmación exacta ni añadas una precisión que el texto no exige. Conserva también las exigencias explícitas de exactitud.
- Resume el significado completo de la afirmación, no palabras aisladas; no omitas matices para optimizar la búsqueda.

Tareas:
1. Identifica la afirmación factual más específica y comprobable que contiene (no el tema general — el dato puntual que se podría verificar). Resúmela en una frase corta, clara, optimizada para buscarla en un motor de búsqueda.
2. Determina si el texto es claramente humor, sátira o una broma evidente (exageración absurda a propósito, no busca ser creída literalmente), a diferencia de una afirmación seria que sí pretende pasar por información real.
3. Clasifica el tema dominante: science (ciencia), health (salud), news (acontecimientos), politics_law (politica y derecho), economy (economia), history_geography (historia y geografia), technology (tecnologia) o general (ambiguo, mixto o no cubierto). No clasifiques solo por la plataforma donde se publico.
4. Indica requiresOriginalSource=true si la afirmacion exige comprobar que alguien publico, declaro o anuncio algo. Una afirmacion factual vista en Instagram no lo requiere automaticamente. Comprobar una declaracion original no demuestra la verdad de su contenido. No inventes entidades, fechas ni jurisdicciones. Esta clasificacion orienta la busqueda, no el veredicto.`
}

/**
 * Paso previo a la búsqueda (US04): evita que afirmaciones puntuales dentro
 * de un post largo se diluyan en la búsqueda por usar el texto completo.
 */
async function extractClaim(text, signal, report) {
  const { primary } = getGeminiModels()
  const apiKey = process.env.GEMINI_API_KEY
  if (!apiKey) {
    throw new ProviderError('CONFIGURATION')
  }

  try {
    const data = await fetchJson(
      geminiEndpoint(primary),
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: buildPrompt(text) }] }],
          generationConfig: {
            responseMimeType: 'application/json',
            responseSchema: RESPONSE_SCHEMA,
            temperature: 0.1,
          },
        }),
      },
      GEMINI_TIMEOUT_MS,
      signal
    )
    return validateExtraction(parseGeminiResponse(data))
  } catch (error) {
    reportGeminiFailure(report, primary, 'extract', error)
    throw error
  }
}

module.exports = { extractClaim }
