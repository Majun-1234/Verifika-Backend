const {
  ProviderError,
  safeErrorCode,
  safeHttpStatus,
} = require('./providerHttp')

function getGeminiModels() {
  const primary = process.env.GEMINI_MODEL ?? 'gemini-3.1-flash-lite'
  const fallback = process.env.GEMINI_FALLBACK_MODEL ?? 'gemini-3.5-flash-lite'
  for (const model of [primary, fallback]) {
    if (
      typeof model !== 'string' ||
      model.length > 100 ||
      !/^gemini-[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(model)
    )
      throw new ProviderError('CONFIGURATION')
  }
  return { primary, fallback }
}
function geminiEndpoint(model) {
  return `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`
}
function reportGeminiFailure(report, model, operation, error) {
  const httpStatus = safeHttpStatus(error)
  // Only allowlisted fields; never provider messages, request bodies or keys.
  try {
    report?.({
      provider: 'gemini',
      model,
      operation,
      code: safeErrorCode(error),
      ...(httpStatus === undefined ? {} : { httpStatus }),
    })
  } catch {
    /* Logging must not change the provider outcome. */
  }
}
module.exports = { getGeminiModels, geminiEndpoint, reportGeminiFailure }
