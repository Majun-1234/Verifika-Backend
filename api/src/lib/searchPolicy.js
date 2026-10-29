// Clasificacion orientativa: nunca determina veracidad ni restringe dominios.
const SUFFIXES = Object.freeze({
  science: 'estudios datos',
  health: 'evidencia cl\u00ednica estudios',
  news: 'cobertura fuentes',
  politics_law: 'documentos normativa',
  economy: 'estad\u00edsticas datos',
  history_geography: 'referencias documentos',
  technology: 'documentaci\u00f3n t\u00e9cnica',
  general: 'fuentes documentaci\u00f3n datos',
})
const CATEGORIES = Object.freeze(Object.keys(SUFFIXES))
function normalizeClassification(value) {
  const category =
    typeof value?.category === 'string'
      ? value.category.trim().toLowerCase()
      : ''
  return {
    category: Object.hasOwn(SUFFIXES, category) ? category : 'general',
    requiresOriginalSource:
      typeof value?.requiresOriginalSource === 'boolean'
        ? value.requiresOriginalSource
        : null,
  }
}
function buildSearchPolicy(claim, classification) {
  const normalized = normalizeClassification(classification)
  const suffix =
    normalized.requiresOriginalSource === true
      ? 'publicaci\u00f3n declaraci\u00f3n original'
      : normalized.requiresOriginalSource === null
        ? SUFFIXES.general
        : SUFFIXES[normalized.category]
  return {
    query: claim.replace(/\s+/g, ' ').trim() + ' ' + suffix,
    requiresOriginalSource: normalized.requiresOriginalSource,
  }
}
module.exports = { CATEGORIES, normalizeClassification, buildSearchPolicy }
