// Appli installable House Insight (PWA), hors coquille Electron :
//  - enregistre le service worker partagé avec le portail (/sw.js, portée /) ;
//  - quand le navigateur l'autorise (beforeinstallprompt : Chrome, Edge, Samsung Internet),
//    propose « Installer House Insight » ;
//  - une fois connecté sur un appareil à empreinte / visage, propose d'activer la connexion par
//    empreinte (clé d'accès, voir passkey.js) ;
//  - ces deux propositions s'affichent dans la carte « Configurer l'appli » (AppSetupCard.jsx) ;
//  - /app/?pwa=diag affiche l'état de chaque condition d'installation (contrôle sur le téléphone).
import { enrollPasskey, enrolledUser, passkeyHostOk, platformAuthenticatorAvailable } from './passkey.js'

const INSTALL_LATER_KEY = 'hi:app-install:later'
const PASSKEY_LATER_KEY = 'hi:passkey:later'
const LATER_MS = 7 * 24 * 3600_000
const isElectron = /Electron/i.test(navigator.userAgent)
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true
const store = {
  get: (k) => { try { return localStorage.getItem(k) } catch { return null } },
  set: (k, v) => { try { localStorage.setItem(k, v) } catch { /* navigation privée */ } },
}
const later = (key) => Number(store.get(key) || 0) > Date.now()

const state = { swError: '', installEvent: null }

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return Promise.resolve(null)
  if (!window.isSecureContext) {
    state.swError = 'page non sécurisée (certificat non reconnu ou adresse en http)'
    return Promise.resolve(null)
  }
  return navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch((e) => {
    state.swError = e?.message || String(e)
    console.warn('[pwa] service worker refusé :', state.swError)
    return null
  })
}

// ── Carte « Configurer l'appli » (installation + empreinte) ─────────────────
// Plus de bandeau flottant : l'état est publié ici et affiché dans la page par AppSetupCard.jsx.
// setup.install : le navigateur permet d'installer ; setup.passkey : identifiant à qui proposer l'empreinte.
let setup = { install: false, passkey: '', passkeyDone: false, error: '' }
const listeners = new Set()
const publish = (patch) => {
  setup = { ...setup, ...patch }
  for (const fn of listeners) fn(setup)
}
export const getSetup = () => setup
export function subscribeSetup(fn) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}
// « Plus tard » : la ligne revient dans 7 jours.
export function dismissSetup(kind) {
  if (kind === 'install') { store.set(INSTALL_LATER_KEY, String(Date.now() + LATER_MS)); publish({ install: false }) }
  if (kind === 'passkey') { store.set(PASSKEY_LATER_KEY, String(Date.now() + LATER_MS)); publish({ passkey: '', passkeyDone: false }) }
}
export async function runSetup(kind) {
  if (kind === 'install') {
    if (state.installEvent) {
      state.installEvent.prompt()
      await state.installEvent.userChoice.catch(() => null)
      state.installEvent = null
    }
    publish({ install: false })
    return true
  }
  if (kind === 'passkey' && setup.passkey) {
    try {
      const ok = await enrollPasskey(setup.passkey)
      if (!ok) return false // fenêtre d'empreinte fermée : la ligne reste
      publish({ passkeyDone: true, error: '' })
      setTimeout(() => publish({ passkey: '', passkeyDone: false }), 6000)
      return true
    } catch (err) {
      publish({ error: err?.message || String(err) })
      return false
    }
  }
  return false
}

function offerInstall() {
  if (isStandalone() || later(INSTALL_LATER_KEY)) return
  publish({ install: true })
}

// ── Proposition d'activer la connexion par empreinte (après connexion) ─────
let passkeyChecked = false
async function offerPasskey() {
  if (passkeyChecked || !passkeyHostOk() || later(PASSKEY_LATER_KEY)) return
  let username = ''
  try {
    const s = await fetch('/api/system/auth/session', { credentials: 'include', cache: 'no-store' }).then((r) => r.json())
    username = s?.session?.authenticated ? String(s.session.username || '') : ''
  } catch { return }
  if (!username) return // pas encore connecté : nouvel essai plus tard
  passkeyChecked = true
  if (enrolledUser() === username || !(await platformAuthenticatorAvailable())) return
  publish({ passkey: username })
}

// ── Diagnostic ?pwa=diag ───────────────────────────────────────────────────
async function showDiagnostic(swPromise) {
  const rows = []
  const add = (ok, label, detail = '') => rows.push({ ok, label, detail })
  add(location.protocol === 'https:', 'Adresse en https', location.origin)
  // isSecureContext reste vrai quand on a forcé l'avertissement de certificat : seule l'icône de la
  // barre d'adresse le montre (croix rouge = certificat non reconnu, Chrome refuse alors d'installer).
  add(window.isSecureContext, 'Page https', window.isSecureContext ? 'à vérifier : à gauche de l’adresse, une croix rouge ✘ ou « Non sécurisé » = certificat House Store non installé (http://outils.house-store.com/certificat) : Chrome n’installera pas l’appli' : 'installez le certificat House Store (http://outils.house-store.com/certificat)')
  const manifestHref = document.querySelector('link[rel="manifest"]')?.href || ''
  try {
    const res = await fetch(manifestHref, { cache: 'no-store' })
    const m = await res.json()
    add(res.ok && !!m.name, 'Fiche de l’appli (manifest)', `${m.name || '?'} · ${manifestHref}`)
  } catch (e) {
    add(false, 'Fiche de l’appli (manifest)', `${manifestHref} : ${e.message}`)
  }
  const reg = await swPromise
  const ctl = !!navigator.serviceWorker?.controller
  add(!!reg, 'Service worker enregistré', reg ? `portée ${reg.scope}${ctl ? '' : ' (actif au prochain rechargement)'}` : (state.swError || 'non pris en charge'))
  add(isStandalone() || !!state.installEvent, 'Navigateur prêt à installer', isStandalone() ? 'déjà ouvert comme appli' : (state.installEvent ? 'oui : bouton « Installer »' : 'pas encore (rechargez la page une fois ; sinon menu ⋮ → Installer / Ajouter à l’écran d’accueil)'))
  const pkDevice = await platformAuthenticatorAvailable()
  add(pkDevice && passkeyHostOk(), 'Connexion par empreinte', !pkDevice ? 'pas de lecteur d’empreinte / visage utilisable par le navigateur' : (passkeyHostOk() ? `possible${enrolledUser() ? ` (activée pour ${enrolledUser()})` : ''}` : 'ouvrez https://outils.house-store.com:4443/app/ (pas l’adresse IP)'))
  add(true, 'Navigateur', navigator.userAgent)

  const box = document.createElement('div')
  box.style.cssText = 'position:fixed;inset:8px 8px auto 8px;z-index:100001;max-height:70vh;overflow:auto;background:#fff;color:#111;border-radius:14px;box-shadow:0 18px 50px rgba(0,0,0,.4);padding:14px;font:13px/1.4 system-ui,sans-serif'
  box.innerHTML = '<b style="font-size:15px">Diagnostic installation</b><button style="float:right;border:0;background:none;font-size:20px;cursor:pointer" aria-label="Fermer">×</button>'
  box.querySelector('button').onclick = () => box.remove()
  for (const r of rows) {
    const line = document.createElement('div')
    line.style.cssText = 'margin-top:8px;word-break:break-word'
    line.innerHTML = `<span style="font-weight:700;color:${r.ok ? '#15803d' : '#b91c1c'}">${r.ok ? '✔' : '✘'}</span> <b></b><div style="color:#555;margin-left:18px"></div>`
    line.querySelector('b').textContent = r.label
    line.querySelector('div').textContent = r.detail
    box.appendChild(line)
  }
  document.body.appendChild(box)
}

export function initPwa() {
  if (isElectron) return
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault()
    state.installEvent = e
    offerInstall()
  })
  window.addEventListener('appinstalled', () => { state.installEvent = null; publish({ install: false }) })
  const start = () => {
    const sw = registerServiceWorker()
    if (/[?&]pwa=diag\b/.test(location.search)) setTimeout(() => showDiagnostic(sw), 1500)
    // Connexion faite dans la page sans rechargement : nouvel essai régulier jusqu'à la connexion.
    if (passkeyHostOk()) {
      const timer = setInterval(() => { if (passkeyChecked) clearInterval(timer); else offerPasskey() }, 10000)
      setTimeout(offerPasskey, 3000)
    }
  }
  if (document.readyState === 'complete') start()
  else window.addEventListener('load', start)
}
