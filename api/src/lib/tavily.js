const TAVILY_ENDPOINT = 'https://api.tavily.com/search'

/**
 * Busca fuentes reales relacionadas con una afirmación (US06, US07).
 * Devuelve resultados ya con el contenido extraído, listos para pasarle
 * al modelo como contexto (evita depender del "grounding" pago de Gemini).
 */
async function searchSources(claim) {
  const apiKey = process.env.TAVILY_API_KEY
  if (!apiKey) {
    throw new Error('Falta configurar TAVILY_API_KEY')
  }

  const response = await fetch(TAVILY_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      api_key: apiKey,
      query: claim,
      search_depth: 'advanced',
      max_results: 5,
      include_answer: false,
    }),
  })

  if (!response.ok) {
    const errorText = await response.text().catch(() => '')
    throw new Error(`Tavily respondió ${response.status}: ${errorText}`)
  }

  const data = await response.json()

  return (data.results ?? []).map((r) => ({
    title: r.title,
    url: r.url,
    content: r.content,
  }))
}

module.exports = { searchSources }