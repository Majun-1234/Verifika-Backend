// Solo identidad asignada por el sistema: no cadena de credenciales ni Azure CLI.
let credential
async function quotaAuthorization(signal) {
  let onAbort
  try {
    signal.throwIfAborted()
    if (!credential) {
      const { ManagedIdentityCredential } = require('@azure/identity')
      credential = new ManagedIdentityCredential({
        retryOptions: { maxRetries: 0 },
        loggingOptions: { enableUnsafeSupportLogging: false },
      })
    }
    const aborted = new Promise((_, reject) => {
      onAbort = () => reject(new Error('QUOTA_IDENTITY_UNAVAILABLE'))
      signal.addEventListener('abort', onAbort, { once: true })
      if (signal.aborted) onAbort()
    })
    const token = await Promise.race([
      credential.getToken('https://storage.azure.com/.default', {
        abortSignal: signal,
      }),
      aborted,
    ])
    signal.throwIfAborted()
    if (
      !token ||
      typeof token.token !== 'string' ||
      !token.token ||
      /[\r\n]/.test(token.token) ||
      !Number.isFinite(token.expiresOnTimestamp) ||
      token.expiresOnTimestamp <= Date.now()
    )
      throw new Error('QUOTA_IDENTITY_UNAVAILABLE')
    return 'Bearer ' + token.token
  } catch {
    throw new Error('QUOTA_IDENTITY_UNAVAILABLE')
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort)
  }
}
module.exports = { quotaAuthorization }
