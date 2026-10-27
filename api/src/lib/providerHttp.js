// Presupuestos locales; no reintenta solicitudes ni registra datos de proveedores.
const GEMINI_TIMEOUT_MS = 30_000
const TAVILY_TIMEOUT_MS = 15_000
const OPERATION_TIMEOUT_MS = 60_000
class ProviderError extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}
function createDeadline(ms, parentSignal) {
  const controller = new AbortController()
  const timer = setTimeout(
    () => controller.abort(new ProviderError('TIMEOUT')),
    ms
  )
  const signal = parentSignal
    ? AbortSignal.any([parentSignal, controller.signal])
    : controller.signal
  return { signal, dispose: () => clearTimeout(timer) }
}
async function fetchJson(url, options, timeoutMs, parentSignal) {
  const deadline = createDeadline(timeoutMs, parentSignal)
  try {
    deadline.signal.throwIfAborted()
    const response = await fetch(url, { ...options, signal: deadline.signal })
    if (!response.ok) {
      // No leer ni incorporar el cuerpo de error; liberar la respuesta.
      await response.body?.cancel()
      throw new ProviderError('HTTP_ERROR')
    }
    return await response.json()
  } catch (error) {
    if (deadline.signal.aborted) throw new ProviderError('TIMEOUT')
    if (error instanceof ProviderError) throw error
    throw new ProviderError(
      error instanceof SyntaxError ? 'INVALID_RESPONSE' : 'NETWORK_ERROR'
    )
  } finally {
    deadline.dispose()
  }
}
function safeErrorCode(error) {
  return error instanceof ProviderError &&
    [
      'TIMEOUT',
      'HTTP_ERROR',
      'INVALID_RESPONSE',
      'NETWORK_ERROR',
      'CONFIGURATION',
    ].includes(error.code)
    ? error.code
    : 'INTERNAL_ERROR'
}
module.exports = {
  GEMINI_TIMEOUT_MS,
  TAVILY_TIMEOUT_MS,
  OPERATION_TIMEOUT_MS,
  ProviderError,
  createDeadline,
  fetchJson,
  safeErrorCode,
}
