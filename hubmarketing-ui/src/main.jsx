import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { watchRightDenials } from './rights.js'
import './index.css'
import '@fortawesome/fontawesome-free/css/all.min.css'
import './styles/dashboard-visual-overrides.css'
import './styles/tablet.css'
import App from './App.jsx'
import BulleMascot from './components/BulleMascot.jsx'
import { initPwa } from './pwa.js'

const UI_VERSION_KEY = 'hm.uiVersion'
const getStandaloneModule = () => {
  try {
    const params = new URLSearchParams(window.location.search || '')
    const fromQuery = String(params.get('standalone') || '').trim().toLowerCase()
    if (fromQuery) return fromQuery
    const path = String(window.location.pathname || '').trim().toLowerCase()
    if (path === '/inventory' || path === '/inventory/' || path === '/inventory-mobile' || path === '/inventory-mobile/') return 'inventory'
    if (path === '/labels' || path === '/labels/') return 'labels'
    if (path === '/template-gen' || path === '/template-gen/') return 'template-gen'
    return ''
  } catch {
    return ''
  }
}

const getUiVersion = () => {
  try { return localStorage.getItem(UI_VERSION_KEY) || 'classic' } catch { return 'classic' }
}

const setUiVersion = (version) => {
  try { localStorage.setItem(UI_VERSION_KEY, version) } catch { /* stockage indisponible */ }
  window.location.reload()
}

// Téléphone (≤ 860 px, comme isWebMobile dans App.jsx) : pas de bouton flottant, il couvrait le logo.
const isPhoneWidth = () => {
  try { return window.matchMedia('(max-width: 860px)').matches } catch { return false }
}

function VersionSwitchButton() {
  const [hover, setHover] = useState(false)
  const [phone, setPhone] = useState(isPhoneWidth)
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 860px)')
    const onChange = () => setPhone(mq.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])
  if (phone) return null
  return (
    <button
      onClick={() => setUiVersion('2.1')}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      title="Essayer la nouvelle interface PIM (vos données ne changent pas, retour en un clic)"
      style={{
        position: 'fixed', left: 16, top: 16, zIndex: 99999,
        background: '#1B2230', color: '#5BD0E6', border: '1px solid rgba(91,208,230,0.4)',
        borderRadius: 20, fontSize: 12.5, fontWeight: 600,
        cursor: 'pointer', boxShadow: hover ? '0 2px 10px rgba(0,0,0,0.25)' : 'none',
        opacity: hover ? 1 : 0.5,
        padding: hover ? '8px 14px' : '8px 10px',
        transition: 'all .15s ease',
        whiteSpace: 'nowrap', overflow: 'hidden',
      }}
    >
      {hover ? "Essayer l'interface 2.1 ß" : 'ß 2.1'}
    </button>
  )
}

// Appli installable (PWA) : service worker partagé /sw.js, bouton « Installer », diagnostic ?pwa=diag.
if (import.meta.env.PROD) initPwa()

watchRightDenials()
const root = createRoot(document.getElementById('root'))

if (getStandaloneModule() === 'bulle') {
  // Fenêtre "Bulle sur le bureau" (coquille Electron) : seulement la mascotte, sur fond transparent.
  const style = document.createElement('style')
  style.textContent = 'html, body, #root { background: transparent !important; overflow: hidden !important; margin: 0; }'
  document.head.appendChild(style)
  const apiBase = window.location.protocol === 'file:' ? 'http://127.0.0.1:4000/api' : '/api'
  root.render(
    <StrictMode>
      <BulleMascot apiBase={apiBase} desktop />
    </StrictMode>,
  )
} else {
  root.render(
    <StrictMode>
      <App />
      <VersionSwitchButton />
    </StrictMode>,
  )
}
