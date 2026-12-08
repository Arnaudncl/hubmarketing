// Connexion par empreinte / visage (clés d'accès WebAuthn), côté navigateur.
// Serveur : server/modules/passkeys.js (routes /api/system/auth/passkey/*).
// Les clés exigent un nom de domaine : https://outils.house-store.com:4443/app/ (pas l'adresse IP).
import { startAuthentication, startRegistration, browserSupportsWebAuthn } from '@simplewebauthn/browser'

export const PASSKEY_HOSTS = ['outils.house-store.com', 'localhost']
export const PASSKEY_URL = 'https://outils.house-store.com:4443/app/'
const ENROLLED_KEY = 'hi:passkey:enrolled'

const api = async (path, body) => {
  const res = await fetch(`/api/system/auth/passkey${path}`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body || {}),
  })
  const out = await res.json().catch(() => ({}))
  if (!res.ok || !out?.ok) throw new Error(out?.message || `HTTP ${res.status}`)
  return out
}

// Annulation par l'utilisateur (fenêtre d'empreinte fermée) : pas un message d'erreur.
const isCancel = (e) => e?.name === 'NotAllowedError' || e?.name === 'AbortError'
const explain = (e) => {
  if (isCancel(e)) return ''
  if (e?.name === 'InvalidStateError') return 'Cette empreinte est déjà activée sur cet appareil.'
  return e?.message || 'Connexion par empreinte impossible.'
}

export const passkeyHostOk = () => PASSKEY_HOSTS.includes(String(location.hostname || '').toLowerCase())
export const passkeySupported = () => !/Electron/i.test(navigator.userAgent) && browserSupportsWebAuthn()

// Lecteur d'empreinte / reconnaissance faciale présent sur l'appareil.
export async function platformAuthenticatorAvailable() {
  try {
    return passkeySupported() && !!(await window.PublicKeyCredential?.isUserVerifyingPlatformAuthenticatorAvailable?.())
  } catch { return false }
}

export const enrolledUser = () => { try { return localStorage.getItem(ENROLLED_KEY) || '' } catch { return '' } }

// Connexion : le téléphone propose ses clés pour ce site, aucun identifiant à saisir.
// Renvoie la réponse de connexion du serveur (même forme que /api/system/auth/login), ou null si annulé.
export async function loginWithPasskey() {
  try {
    const { options } = await api('/login/options')
    const response = await startAuthentication({ optionsJSON: options })
    const out = await api('/login/verify', { response })
    try { localStorage.setItem(ENROLLED_KEY, out?.session?.username || '') } catch { /* stockage indisponible */ }
    return out
  } catch (e) {
    const message = explain(e)
    if (!message) return null
    throw new Error(message)
  }
}

// Activation sur cet appareil pour l'utilisateur connecté. Renvoie true, false si annulé.
export async function enrollPasskey(username, label = '') {
  try {
    const { options } = await api('/register/options')
    const response = await startRegistration({ optionsJSON: options })
    await api('/register/verify', { response, label: label || deviceLabel() })
    try { localStorage.setItem(ENROLLED_KEY, username || '') } catch { /* stockage indisponible */ }
    return true
  } catch (e) {
    // Clé déjà présente sur l'appareil (données du navigateur effacées depuis) : rien à refaire.
    if (e?.name === 'InvalidStateError') {
      try { localStorage.setItem(ENROLLED_KEY, username || '') } catch { /* stockage indisponible */ }
      return true
    }
    const message = explain(e)
    if (!message) return false
    throw new Error(message)
  }
}

function deviceLabel() {
  const ua = navigator.userAgent
  const android = ua.match(/Android [\d.]+; ([^;)]+)/)
  if (android && android[1] && android[1] !== 'K') return android[1].trim()
  if (/iPhone/.test(ua)) return 'iPhone'
  if (/iPad/.test(ua)) return 'iPad'
  if (/Android/.test(ua)) return 'Téléphone Android'
  if (/Windows/.test(ua)) return 'PC Windows'
  if (/Mac OS/.test(ua)) return 'Mac'
  return 'Appareil'
}

// Gestion depuis « Mon profil » : clés de l'utilisateur connecté (tous appareils) et suppression.
export async function listPasskeys() {
  const res = await fetch('/api/system/auth/passkey/list', { credentials: 'include', headers: { Accept: 'application/json' } })
  const out = await res.json().catch(() => ({}))
  if (!res.ok || !out?.ok) throw new Error(out?.message || `HTTP ${res.status}`)
  return Array.isArray(out.items) ? out.items : []
}

export async function deletePasskey(id) {
  const res = await fetch(`/api/system/auth/passkey/${encodeURIComponent(id)}`, { method: 'DELETE', credentials: 'include', headers: { Accept: 'application/json' } })
  const out = await res.json().catch(() => ({}))
  if (!res.ok || !out?.ok) throw new Error(out?.message || `HTTP ${res.status}`)
  return true
}

// Après suppression de la clé de cet appareil : le bouton de la page de connexion repasse en « première fois ».
export const forgetEnrolled = () => { try { localStorage.removeItem(ENROLLED_KEY) } catch { /* stockage indisponible */ } }
