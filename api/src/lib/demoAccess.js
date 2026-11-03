const { quotaAuthorization } = require('./quotaIdentity')
const { createHash, timingSafeEqual, randomUUID } = require('node:crypto')

class DemoAccessError extends Error {
  constructor(status) {
    super('DEMO_ACCESS_REJECTED')
    this.status = status
  }
}
const reject = (status = 503) => {
  throw new DemoAccessError(status)
}

// Solo UTC canonico; fechas normalizadas silenciosamente no son configuracion valida.
function utcDate(value) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value)
  )
    return NaN
  const time = Date.parse(value)
  return Number.isFinite(time) &&
    new Date(time).toISOString() === value.replace('Z', '.000Z')
    ? time
    : NaN
}

// null es el unico estado interno sin vencimiento. Otros valores invalidos cierran.
function expired(expires, now) {
  return expires !== null && (!Number.isFinite(expires) || now >= expires)
}

function authorizeDemo(request, env = process.env, now = Date.now()) {
  if (env.VERIFIKA_DEMO_ENABLED !== '1') reject()
  const value = env.VERIFIKA_DEMO_EXPIRES_UTC
  const expires = value === undefined || value === '' ? null : utcDate(value)
  if (expired(expires, now)) reject()
  const hash = env.VERIFIKA_DEMO_TOKEN_SHA256
  if (typeof hash !== 'string' || !/^[a-fA-F0-9]{64}$/.test(hash)) reject()
  const header = request.headers?.get('authorization')
  // Credencial aleatoria de 32 bytes, codificada base64url sin padding.
  if (typeof header !== 'string' || !/^Bearer [A-Za-z0-9_-]{43}$/i.test(header))
    reject(401)
  const supplied = createHash('sha256').update(header.slice(7), 'utf8').digest()
  if (!timingSafeEqual(supplied, Buffer.from(hash, 'hex'))) reject(401)
  try {
    const url = new URL(env.VERIFIKA_DEMO_QUOTA_BLOB_URL)
    if (
      url.protocol !== 'https:' ||
      url.port ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !/^[a-z0-9]{3,24}\.blob\.core\.windows\.net$/.test(url.hostname) ||
      url.pathname !== '/verifika-demo-control/quota.json'
    )
      reject()
    const authMode = env.VERIFIKA_DEMO_QUOTA_AUTH_MODE
    if (authMode === 'managed-identity')
      return { url: url.href, expires, authMode }
    if (authMode !== 'sas') reject()
    const sas = new URLSearchParams(env.VERIFIKA_DEMO_QUOTA_SAS)
    if (
      !sas.get('sig') ||
      sas.get('sr') !== 'b' ||
      sas.get('sp') !== 'rw' ||
      sas.get('spr') !== 'https' ||
      !Number.isFinite(Date.parse(sas.get('se'))) ||
      Date.parse(sas.get('se')) <= now
    )
      reject()
    url.search = sas.toString()
    return { url: url.href, expires, authMode }
  } catch {
    reject()
  }
}

function validState(state) {
  return (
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
}

// REST acotado: sin SDK, reintentos, creacion automatica ni mensajes del almacenamiento.
async function controlRequest(config, options, fetchImpl) {
  try {
    const signal = AbortSignal.timeout(5000)
    let authorization
    if (config.authMode === 'managed-identity')
      authorization = await quotaAuthorization(signal)
    else if (config.authMode !== 'sas') reject()
    signal.throwIfAborted()
    const response = await fetchImpl(config.url, {
      ...options,
      redirect: 'error',
      signal,
      headers: {
        'x-ms-version': '2023-11-03',
        ...options.headers,
        ...(authorization ? { Authorization: authorization } : {}),
      },
    })
    if (options.method === 'GET') {
      if (response.status !== 200) {
        await response.body?.cancel()
        reject()
      }
      const etag = response.headers.get('etag')
      if (!etag || !/^"[^"\r\n]{1,128}"$/.test(etag)) {
        await response.body?.cancel()
        reject()
      }
      const text = await response.text()
      if (text.length > 4096) reject()
      const state = JSON.parse(text)
      if (!validState(state)) reject()
      return { state, etag }
    }
    await response.body?.cancel()
    if (response.status === 412) reject(429)
    if (response.status !== 201) reject()
  } catch (error) {
    if (error instanceof DemoAccessError) throw error
    reject()
  }
}
async function writeState(config, state, etag, fetchImpl) {
  await controlRequest(
    config,
    {
      method: 'PUT',
      headers: {
        'If-Match': etag,
        'x-ms-blob-type': 'BlockBlob',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(state),
    },
    fetchImpl
  )
}
async function reserveDemo(config, fetchImpl = fetch, now = Date.now) {
  const { state, etag } = await controlRequest(
    config,
    { method: 'GET' },
    fetchImpl
  )
  if (!state.enabled || expired(config.expires, now())) reject()
  if (state.active !== null || state.used >= state.limit) reject(429)
  const id = randomUUID()
  // El mismo CAS consume cuota y reserva exclusividad entre todas las instancias.
  await writeState(
    config,
    { ...state, used: state.used + 1, active: id },
    etag,
    fetchImpl
  )
  if (expired(config.expires, now())) reject()
  return { config, id }
}
async function finishDemo(reservation, fetchImpl = fetch) {
  const { config, id } = reservation
  const { state, etag } = await controlRequest(
    config,
    { method: 'GET' },
    fetchImpl
  )
  if (state.active !== id) reject()
  // Nunca devuelve cuota ni borra una reserva ajena; conserva cambios administrativos.
  await writeState(config, { ...state, active: null }, etag, fetchImpl)
}
function demoErrorResponse(error) {
  const status = error instanceof DemoAccessError ? error.status : 503
  return {
    status,
    headers: {
      'Cache-Control': 'no-store',
      ...(status === 401 ? { 'WWW-Authenticate': 'Bearer' } : {}),
    },
    jsonBody: {
      error:
        status === 401
          ? 'Acceso no autorizado.'
          : status === 429
            ? 'Limite de demostracion alcanzado u operacion en curso.'
            : 'Demostracion no disponible.',
    },
  }
}
module.exports = { authorizeDemo, reserveDemo, finishDemo, demoErrorResponse }
