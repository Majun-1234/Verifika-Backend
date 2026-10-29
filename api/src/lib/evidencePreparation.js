// Heuristicas conservadoras de preparacion, no juicios de veracidad.
const SOCIAL_HOSTS = [
  'facebook.com',
  'instagram.com',
  'x.com',
  'twitter.com',
  'tiktok.com',
]
function socialPlatform(url) {
  try {
    const hostname = new URL(url).hostname
    return (
      SOCIAL_HOSTS.find(
        (host) => hostname === host || hostname.endsWith('.' + host)
      ) || null
    )
  } catch {
    return null
  }
}
function requiresSocialSource(claim) {
  return /\b(facebook|instagram|twitter|tiktok)\b|\bx\.com\b|\b(?:en|on) X\b/i.test(
    claim
  )
}
function concernsInterface(claim) {
  return /\b(interfaz|interface|bot[oó]n|button|men[uú]|pantalla|screen|aviso|notice|registro|login|iniciar sesi[oó]n|log in|sign up|follow|reply)\b/i.test(
    claim
  )
}
function prepareEvidenceFragment(source, claim = '') {
  if (typeof source.content !== 'string') return ''
  let content = source.content
  // Lista cerrada para Instagram: no extrapolar etiquetas a otros sitios.
  if (
    socialPlatform(source.url) === 'instagram.com' &&
    !concernsInterface(claim)
  ) {
    const noise = new Set([
      'Log In',
      'Log in',
      'Sign Up',
      'Sign up',
      'Follow',
      'Reply',
      'Log in to like or comment.',
      'Sign up for Instagram to stay in the loop.',
      "By continuing, you agree to Instagram's Terms of Use and Privacy Policy.",
    ])
    content = content
      .split(/\r?\n/)
      .filter((line) => !noise.has(line.trim()))
      .join('\n')
  }
  return content.slice(0, 800)
}
const hasUsableEvidence = (sources, claim) =>
  sources.some(
    (source) => prepareEvidenceFragment(source, claim).trim().length > 0
  )
module.exports = {
  socialPlatform,
  requiresSocialSource,
  prepareEvidenceFragment,
  hasUsableEvidence,
}
