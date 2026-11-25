const {
  fetchJson,
  ProviderError,
  GEMINI_TIMEOUT_MS,
  createDeadline,
  safeHttpStatus,
  safeErrorCode,
} = require('./providerHttp')
const { geminiEndpoint, reportGeminiFailure } = require('./geminiConfig')

// A cancelled wait never starts another request and leaves no timer/listener behind.
function waitForRetry(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new ProviderError('TIMEOUT'))
    const cleanup = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
    }
    const onAbort = () => {
      cleanup()
      reject(new ProviderError('TIMEOUT'))
    }
    const timer = setTimeout(() => {
      cleanup()
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

async function withGeminiFallback(
  models,
  options,
  signal,
  report,
  operation,
  validate
) {
  // Both attempts and the jitter share this budget; the parent bounds all providers.
  const deadline = createDeadline(GEMINI_TIMEOUT_MS, signal)
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (deadline.signal.aborted) throw new ProviderError('TIMEOUT')
      const model = attempt === 0 ? models.primary : models.fallback
      try {
        const data = await fetchJson(
          geminiEndpoint(model),
          options,
          attempt === 0 ? 18_000 : GEMINI_TIMEOUT_MS,
          deadline.signal
        )
        return validate(data)
      } catch (error) {
        reportGeminiFailure(report, model, operation, error)
        if (deadline.signal.aborted) throw new ProviderError('TIMEOUT')
        if (
          attempt !== 0 ||
          !(
            [503, 429].includes(safeHttpStatus(error)) ||
            safeErrorCode(error) === 'TIMEOUT'
          )
        )
          throw error
        await waitForRetry(
          500 + Math.floor(Math.random() * 501),
          deadline.signal
        )
      }
    }
  } finally {
    deadline.dispose()
  }
}
module.exports = { withGeminiFallback }
