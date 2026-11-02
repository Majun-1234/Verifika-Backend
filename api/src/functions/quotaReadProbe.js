// Temporal: retirar tras validar lectura MI. No registra una funcion HTTP.
const { app } = require('@azure/functions')
const { randomUUID } = require('node:crypto')
const { quotaAuthorization } = require('../lib/quotaIdentity')
const QUOTA_URL =
  'https://verifikargad7a.blob.core.windows.net/verifika-demo-control/quota.json'
let attempted = false

async function runProbe() {
  if (process.env.VERIFIKA_QUOTA_READ_PROBE !== '1' || attempted) return
  attempted = true
  const result = {
    event: 'VERIFIKA_QUOTA_READ_PROBE',
    runId: randomUUID(),
    status: 'CONFIG_BLOCKED',
    tokenObtained: false,
    httpStatus: null,
    etagValid: false,
    schemaValid: false,
    expectedState: false,
  }
  let controller
  let timer
  try {
    if (
      process.env.VERIFIKA_DEMO_ENABLED !== 'false' ||
      process.env.VERIFIKA_DEMO_QUOTA_AUTH_MODE !== 'managed-identity' ||
      process.env.VERIFIKA_DEMO_QUOTA_BLOB_URL !== QUOTA_URL ||
      process.env.WEBSITE_SITE_NAME !== 'verifika-api'
    )
      return
    controller = new AbortController()
    result.status = 'IDENTITY_FAILED'
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        result.status = 'TIMEOUT'
        controller.abort()
        reject(new Error('PROBE_TIMEOUT'))
      }, 5000)
    })
    const read = async () => {
      const authorization = await quotaAuthorization(controller.signal)
      controller.signal.throwIfAborted()
      result.tokenObtained = true
      result.status = 'STORAGE_FAILED'
      const response = await fetch(QUOTA_URL, {
        method: 'GET',
        redirect: 'error',
        signal: controller.signal,
        headers: { Authorization: authorization, 'x-ms-version': '2023-11-03' },
      })
      controller.signal.throwIfAborted()
      result.httpStatus = response.status
      if (response.status !== 200) return
      result.status = 'INVALID_BLOB'
      result.etagValid = /^"[^"\r\n]{1,128}"$/.test(
        response.headers.get('etag') || ''
      )
      const reader = response.body.getReader()
      const chunks = []
      let bytes = 0
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        bytes += value.byteLength
        if (bytes > 4096) return
        chunks.push(Buffer.from(value))
      }
      controller.signal.throwIfAborted()
      const state = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      result.schemaValid = Boolean(
        state &&
        !Array.isArray(state) &&
        state.version === 1 &&
        typeof state.enabled === 'boolean' &&
        Number.isSafeInteger(state.limit) &&
        state.limit > 0 &&
        Number.isSafeInteger(state.used) &&
        state.used >= 0 &&
        state.used <= state.limit &&
        (state.active === null ||
          (typeof state.active === 'string' &&
            /^[a-f0-9-]{36}$/.test(state.active)))
      )
      result.expectedState =
        result.schemaValid &&
        state.enabled === false &&
        state.limit === 10 &&
        state.used === 1 &&
        state.active === null
      if (result.etagValid && result.expectedState) result.status = 'READ_OK'
    }
    await Promise.race([read(), timeout])
  } catch {
    // Solo estado interno: nunca errores, cuerpos, URL ni cabeceras.
  } finally {
    if (timer) clearTimeout(timer)
    controller?.abort()
    try {
      console.log(JSON.stringify(result))
    } catch {
      /* Logging no bloquea el host. */
    }
  }
}

app.hook.appStart(async () => {
  try {
    await runProbe()
  } catch {
    /* Ningun fallo diagnostico impide arrancar. */
  }
})
