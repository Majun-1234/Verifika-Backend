const { validateSearch } = require('./responseValidation')
const {
  fetchJson,
  ProviderError,
  TAVILY_TIMEOUT_MS,
} = require('./providerHttp')
const TAVILY_ENDPOINT = 'https://api.tavily.com/search'
// Procedencia, no autoridad: nunca determina un veredicto ni excluye redes.
const SOCIAL_HOSTS = [
  'facebook.com',
  'instagram.com',
  'x.com',
  'twitter.com',
  'tiktok.com',
]
const normalizeSpaces = (text) => text.replace(/\s+/g, ' ').trim()
function sourceIdentity(url) {
  try {
    const parsed = new URL(url)
    const social = SOCIAL_HOSTS.some(
      (host) => parsed.hostname === host || parsed.hostname.endsWith('.' + host)
    )
    // Solo fragmentos y seguimiento conocido: conservar parámetros de contenido.
    parsed.hash = ''
    // oxlint-disable-next-line unicorn/no-useless-spread -- Instantánea necesaria: delete modifica el iterador de parámetros.
    for (const key of [...parsed.searchParams.keys()]) {
      if (/^utm_/i.test(key) || /^(fbclid|gclid)$/i.test(key))
        parsed.searchParams.delete(key)
    }
    parsed.searchParams.sort()
    return { key: parsed.href, social }
  } catch {
    return { key: url, social: false }
  }
}
function selectSources(results, claim) {
  // La mención explícita conserva la prioridad social: no certifica fuente primaria.
  const socialContext =
    /\b(facebook|instagram|twitter|tiktok)\b|\bX\b|\bx\.com\b/i.test(claim)
  const ranked = results.map((source, index) => ({
    source,
    index,
    ...sourceIdentity(source.url),
    usable:
      typeof source.content === 'string' &&
      source.content.slice(0, 800).trim().length > 0,
    relevance:
      Number.isFinite(source.score) && source.score >= 0 && source.score <= 1
        ? source.score
        : null,
  }))
  // No equiparar un score ausente a baja pertinencia. Si faltan scores,
  // no compararlos: conservar el orden del buscador dentro de cada categoría.
  const comparableScores = ranked.every((item) => item.relevance !== null)
  ranked.sort(
    (a, b) =>
      Number(b.usable) - Number(a.usable) ||
      (comparableScores ? b.relevance - a.relevance : 0) ||
      (socialContext ? 0 : Number(a.social) - Number(b.social)) ||
      a.index - b.index
  )
  const urls = new Set()
  const contents = new Set()
  return ranked
    .filter(({ source, key }) => {
      const content =
        typeof source.content === 'string'
          ? normalizeSpaces(source.content)
          : ''
      // No colapsar menciones breves coincidentes: no demuestran contenido duplicado.
      const fingerprint = content.length >= 80 ? content : null
      const duplicate =
        (key && urls.has(key)) || (fingerprint && contents.has(fingerprint))
      if (key) urls.add(key)
      if (fingerprint) contents.add(fingerprint)
      return !duplicate
    })
    .map(({ source }) => ({
      title: source.title,
      url: source.url,
      content: source.content,
    }))
}

/**
 * Busca fuentes reales relacionadas con una afirmación (US06, US07).
 * Devuelve resultados ya con el contenido extraído, listos para pasarle
 * al modelo como contexto (evita depender del "grounding" pago de Gemini).
 */
async function searchSources(claim, signal) {
  const apiKey = process.env.TAVILY_API_KEY
  if (!apiKey) {
    throw new ProviderError('CONFIGURATION')
  }

  const data = await fetchJson(
    TAVILY_ENDPOINT,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        query: `${normalizeSpaces(claim)} fuentes documentación datos`,
        search_depth: 'advanced',
        max_results: 5,
        include_answer: false,
      }),
    },
    TAVILY_TIMEOUT_MS,
    signal
  )

  return selectSources(validateSearch(data), claim)
}

module.exports = { searchSources }
