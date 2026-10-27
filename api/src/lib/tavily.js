const { validateSearch } = require('./responseValidation')
const {
  fetchJson,
  ProviderError,
  TAVILY_TIMEOUT_MS,
} = require('./providerHttp')
const TAVILY_ENDPOINT = 'https://api.tavily.com/search'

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
        query: claim,
        search_depth: 'advanced',
        max_results: 5,
        include_answer: false,
      }),
    },
    TAVILY_TIMEOUT_MS,
    signal
  )

  return validateSearch(data).map((r) => ({
    title: r.title,
    url: r.url,
    content: r.content,
  }))
}

module.exports = { searchSources }
