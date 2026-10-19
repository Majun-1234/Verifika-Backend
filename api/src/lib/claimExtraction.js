const GEMINI_MODEL = 'gemini-3.5-flash-lite'
const GEMINI_ENDPOINT = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`

const RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    claim: {
      type: 'STRING',
      description:
        'La afirmación factual más específica y verificable del texto, resumida en una frase corta optimizada para buscarla en la web (sin emojis, sin relleno). Si el texto es pura opinión sin afirmación factual, usa el tema principal.',
    },
    isLikelySatire: {
      type: 'BOOLEAN',
      description:
        'true si el texto es claramente humor, sátira, meme o broma (tono absurdo a propósito, exageración evidente, contexto claramente no serio), no una afirmación que pretenda pasar por hecho real.',
    },
  },
  required: ['claim', 'isLikelySatire'],
}

function buildPrompt(text) {
  return `Analiza el siguiente texto de una red social.

TEXTO:
"${text}"

Tareas:
1. Identifica la afirmación factual más específica y comprobable que contiene (no el tema general — el dato puntual que se podría verificar). Resúmela en una frase corta, clara, optimizada para buscarla en un motor de búsqueda.
2. Determina si el texto es claramente humor, sátira o una broma evidente (exageración absurda a propósito, no busca ser creída literalmente), a diferencia de una afirmación seria que sí pretende pasar por información real.`
}

/**
 * Paso previo a la búsqueda (US04): evita que afirmaciones puntuales dentro
 * de un post largo se diluyan en la búsqueda por usar el texto completo.
 */
async function extractClaim(text) {
  const apiKey = process.env.GEMINI_API_KEY
  if (!apiKey) {
    throw new Error('Falta configurar GEMINI_API_KEY')
  }

  const response = await fetch(GEMINI_ENDPOINT, {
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
  })

  if (!response.ok) {
    const errorText = await response.text().catch(() => '')
    throw new Error(`Gemini (extracción) respondió ${response.status}: ${errorText}`)
  }

  const data = await response.json()
  const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text
  if (!rawText) {
    throw new Error('Gemini no devolvió una afirmación extraíble')
  }

  return JSON.parse(rawText)
}

module.exports = { extractClaim }