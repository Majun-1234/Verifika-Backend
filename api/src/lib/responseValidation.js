const { normalizeClassification } = require('./searchPolicy')
const { ProviderError } = require('./providerHttp')
const isObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
const isText = (value) => typeof value === 'string'
function requireValid(condition) {
  if (!condition) throw new ProviderError('INVALID_RESPONSE')
}
function parseGeminiResponse(data) {
  requireValid(isObject(data) && Array.isArray(data.candidates))
  const candidate = data.candidates[0]
  requireValid(
    isObject(candidate) &&
      isObject(candidate.content) &&
      Array.isArray(candidate.content.parts)
  )
  const part = candidate.content.parts[0]
  requireValid(isObject(part) && isText(part.text))
  try {
    return JSON.parse(part.text)
  } catch {
    // No conservar el SyntaxError: puede contener fragmentos del proveedor.
    throw new ProviderError('INVALID_RESPONSE')
  }
}
function validateExtraction(value) {
  requireValid(
    isObject(value) &&
      isText(value.claim) &&
      typeof value.isLikelySatire === 'boolean'
  )
  return { ...value, ...normalizeClassification(value) }
}
function validateAnalysis(value) {
  requireValid(
    isObject(value) &&
      ['trust', 'caution', 'alert', 'neutral'].includes(value.verdict) &&
      Number.isFinite(value.confidence) &&
      value.confidence >= 0 &&
      value.confidence <= 100 &&
      isText(value.explanation) &&
      isText(value.evidence) &&
      Array.isArray(value.sourceStances)
  )
  for (const source of value.sourceStances) {
    requireValid(
      isObject(source) &&
        isText(source.url) &&
        ['supports', 'contradicts', 'context'].includes(source.stance)
    )
  }
  return value
}
// Only whitespace is normalized: preserve case, punctuation, numbers and negations.
const normalizedQuote = (text) => text.replace(/\s+/g, ' ').trim()
const boundedJustification = (value) =>
  typeof value === 'string' && value.length <= 300 && value.trim().length > 0
function validateSourceJustifications(analysis, sources, fragments) {
  const supplied = new Map()
  sources.forEach((source, index) => {
    // Ambiguous source URLs cannot identify a unique supporting fragment.
    supplied.set(source.url, supplied.has(source.url) ? '' : fragments[index])
  })
  return {
    ...analysis,
    sourceStances: analysis.sourceStances.map((reference) => {
      const fragment = supplied.get(reference.url)
      const justified =
        typeof fragment === 'string' &&
        normalizedQuote(fragment).length > 0 &&
        boundedJustification(reference.quote) &&
        boundedJustification(reference.reason) &&
        normalizedQuote(fragment).includes(normalizedQuote(reference.quote))
      return {
        ...reference,
        stance: justified ? reference.stance : 'context',
      }
    }),
  }
}
function validateSearch(value) {
  requireValid(isObject(value) && Array.isArray(value.results))
  // Rechazar el conjunto si contiene elementos invalidos; no inventar ni omitir fuentes.
  for (const source of value.results) {
    requireValid(
      isObject(source) &&
        isText(source.title) &&
        isText(source.url) &&
        (source.content == null || isText(source.content))
    )
  }
  return value.results
}
module.exports = {
  parseGeminiResponse,
  validateExtraction,
  validateAnalysis,
  validateSourceJustifications,
  validateSearch,
}
