const { buildSearchPolicy } = require('./searchPolicy')
const {
  socialPlatform,
  requiresSocialSource,
  prepareEvidenceFragment,
} = require('./evidencePreparation')
const { validateSearch } = require('./responseValidation')
const {
  fetchJson,
  ProviderError,
  TAVILY_TIMEOUT_MS,
} = require('./providerHttp')
const TAVILY_ENDPOINT = 'https://api.tavily.com/search'
// Procedencia, no autoridad: nunca determina un veredicto ni excluye redes.
const normalizeSpaces = (text) => text.replace(/\s+/g, ' ').trim()
function sourceIdentity(url) {
  try {
    const parsed = new URL(url)
    const social = Boolean(socialPlatform(url))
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
function selectSources(results, claim, policy) {
  // La mención explícita conserva la prioridad social: no certifica fuente primaria.
  const socialContext =
    policy.requiresOriginalSource === true || requiresSocialSource(claim)
  const ranked = results.map((source, index) => ({
    source,
    index,
    ...sourceIdentity(source.url),
    usable: prepareEvidenceFragment(source, claim).trim().length > 0,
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
      a.index - b.index
  )
  if (comparableScores && !socialContext) {
    // Margen experimental; grupos anclados al mejor score, no encadenados.
    const margin = 0.05
    for (let start = 0; start < ranked.length;) {
      let end = start + 1
      while (
        end < ranked.length &&
        ranked[end].usable === ranked[start].usable &&
        ranked[start].relevance - ranked[end].relevance <=
          margin + Number.EPSILON
      )
        end++
      const group = ranked
        .slice(start, end)
        .sort(
          (a, b) =>
            Number(a.social) - Number(b.social) ||
            b.relevance - a.relevance ||
            a.index - b.index
        )
      ranked.splice(start, group.length, ...group)
      start = end
    }
  }
  const urls = new Set()
  const contents = new Set()
  const selected = ranked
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
  return selected
}

/**
 * Busca fuentes reales relacionadas con una afirmación (US06, US07).
 * Devuelve resultados ya con el contenido extraído, listos para pasarle
 * al modelo como contexto (evita depender del "grounding" pago de Gemini).
 */
async function searchSources(claim, signal, classification) {
  const apiKey = process.env.TAVILY_API_KEY
  if (!apiKey) {
    throw new ProviderError('CONFIGURATION')
  }

  const policy = buildSearchPolicy(claim, classification)
  const { query } = policy
  const data = await fetchJson(
    TAVILY_ENDPOINT,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        query,
        search_depth: 'advanced',
        max_results: 5,
        include_answer: false,
      }),
    },
    TAVILY_TIMEOUT_MS,
    signal
  )

  const results = validateSearch(data)
  return selectSources(results, claim, policy)
}

module.exports = { searchSources }
