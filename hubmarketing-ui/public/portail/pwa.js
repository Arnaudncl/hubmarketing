// Appli installable + notifications push, partagé par le portail et les pages Magasin.
// Inclusion : <script src="/portail/pwa.js" defer></script> (+ <link rel="manifest" href="/manifest.webmanifest">).
// Enregistre /sw.js (portée /) puis, une fois l'utilisateur connecté, propose dans un bandeau :
//  - d'activer les notifications (abonnement envoyé à /api/push/subscribe) ;
//  - sur iPhone hors écran d'accueil : d'installer l'appli d'abord (iOS n'envoie de notifications qu'aux applis installées) ;
//  - sur Android : d'installer l'appli (invite du navigateur).
// Rien dans House Insight bureau (Electron) ni sans HTTPS valide (pas de service worker possible).
(() => {
  if (window.__hiPwa) return;
  window.__hiPwa = true;
  if (/Electron/i.test(navigator.userAgent) || !window.isSecureContext || !('serviceWorker' in navigator)) return;

  const LATER_KEY = 'hi:pwa:later';
  const LATER_MS = 7 * 24 * 3600_000;
  const isIos = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const pushOk = 'PushManager' in window && 'Notification' in window;
  const store = {
    get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* navigation privée */ } },
  };
  const later = () => Number(store.get(LATER_KEY) || 0) > Date.now();
  const api = async (url, body) => {
    const res = await fetch(url, { method: body ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(out.error || `HTTP ${res.status}`), { status: res.status });
    return out;
  };
  const keyBytes = (b64) => {
    const raw = atob((b64 + '='.repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(raw, (c) => c.charCodeAt(0));
  };

  const ready = navigator.serviceWorker.register('/sw.js', { scope: '/' }).then(() => navigator.serviceWorker.ready).catch((e) => {
    console.warn('[pwa] service worker refusé :', e?.message || e);
    return null;
  });

  // Abonnement de cet appareil, (ré)envoyé au serveur : il peut avoir été perdu (nouvelle clé, appareil nettoyé).
  async function subscribe() {
    const reg = await ready;
    if (!reg) throw new Error('Notifications indisponibles : le certificat du serveur n’est pas reconnu par cet appareil.');
    const { publicKey } = await api('/api/push/key');
    let sub = await reg.pushManager.getSubscription();
    const current = sub?.options?.applicationServerKey && btoa(String.fromCharCode(...new Uint8Array(sub.options.applicationServerKey))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    if (sub && current && current !== publicKey) { await sub.unsubscribe(); sub = null; }
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
    await api('/api/push/subscribe', { subscription: sub.toJSON() });
    return sub;
  }
  async function enable() {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') throw new Error(perm === 'denied' ? 'Notifications bloquées : autorisez-les dans les réglages du navigateur pour ce site.' : 'Notifications non autorisées.');
    await subscribe();
  }
  window.hiPush = { enable, subscribe, test: () => api('/api/push/test', {}) };

  // ── Bandeau ──────────────────────────────────────────────────────────────
  const css = `
.hi-pwa { position: fixed; left: 12px; right: 12px; bottom: calc(76px + env(safe-area-inset-bottom)); z-index: 80; max-width: 460px; margin: 0 auto; background: #0f172a; color: #fff; border-radius: 16px; box-shadow: 0 18px 40px rgba(15,23,42,.35); padding: 14px; display: flex; gap: 12px; align-items: flex-start; font: 14px/1.4 Inter, "Segoe UI", system-ui, sans-serif; }
.hi-pwa-ic { width: 38px; height: 38px; border-radius: 11px; flex: none; display: grid; place-items: center; background: linear-gradient(45deg, #00a859, #ea580c); font-weight: 800; font-size: 18px; }
.hi-pwa b { display: block; margin-bottom: 2px; }
.hi-pwa p { margin: 0; color: #cbd5e1; font-size: 13px; }
.hi-pwa-act { display: flex; gap: 8px; margin-top: 10px; flex-wrap: wrap; }
.hi-pwa button { font: inherit; font-size: 13px; font-weight: 600; border-radius: 10px; padding: 8px 12px; cursor: pointer; border: 1px solid rgba(255,255,255,.2); background: transparent; color: #e2e8f0; }
.hi-pwa button.on { background: #00a859; border-color: #00a859; color: #fff; }
.hi-pwa button:focus-visible { outline: 2px solid #34d399; outline-offset: 2px; }
@media print { .hi-pwa { display: none !important; } }`;
  let bar = null;
  function show({ title, text, action, onAction }) {
    if (bar) bar.remove();
    if (!document.getElementById('hi-pwa-css')) {
      const st = document.createElement('style');
      st.id = 'hi-pwa-css';
      st.textContent = css;
      document.head.appendChild(st);
    }
    bar = document.createElement('div');
    bar.className = 'hi-pwa';
    bar.setAttribute('role', 'dialog');
    bar.setAttribute('aria-label', title);
    bar.innerHTML = `<div class="hi-pwa-ic" aria-hidden="true">H</div><div style="flex:1;min-width:0"><b></b><p></p><div class="hi-pwa-act">${action ? '<button class="on" data-a="go"></button>' : ''}<button data-a="later">Plus tard</button></div></div>`;
    bar.querySelector('b').textContent = title;
    bar.querySelector('p').textContent = text;
    if (action) bar.querySelector('[data-a="go"]').textContent = action;
    bar.addEventListener('click', async (e) => {
      const a = e.target.closest('[data-a]')?.dataset.a;
      if (a === 'later') { store.set(LATER_KEY, String(Date.now() + LATER_MS)); hide(); }
      if (a === 'go') {
        e.target.disabled = true;
        try { await onAction(); hide(); } catch (err) { bar.querySelector('p').textContent = err.message; e.target.disabled = false; }
      }
    });
    document.body.appendChild(bar);
  }
  const hide = () => { bar?.remove(); bar = null; };

  let installPrompt = null;
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e; check(); });
  window.addEventListener('appinstalled', () => { installPrompt = null; hide(); });

  let loggedIn = false;
  let synced = false;
  async function check() {
    if (!loggedIn) {
      try { await api('/api/portal/me'); loggedIn = true; } catch { return; }
    }
    if (pushOk && Notification.permission === 'granted') {
      if (!synced) { synced = true; subscribe().catch((e) => console.warn('[pwa]', e.message)); }
    } else if (later() || bar) {
      return;
    } else if (isIos && !standalone) {
      return show({ title: 'Installer House Store', text: 'Pour recevoir les notifications sur iPhone : touchez Partager, puis « Sur l’écran d’accueil », et ouvrez l’appli depuis son icône.' });
    } else if (pushOk && Notification.permission === 'default') {
      return show({ title: 'Activer les notifications', text: 'Soyez prévenu des demandes d’inventaire et des ajouts à valider, même appli fermée.', action: 'Activer', onAction: enable });
    }
    if (installPrompt && !standalone && !later() && !bar) {
      show({ title: 'Installer House Store', text: 'Ajoutez l’appli sur l’écran d’accueil pour l’ouvrir comme une application.', action: 'Installer', onAction: async () => { installPrompt.prompt(); await installPrompt.userChoice; installPrompt = null; } });
    }
  }
  // La connexion se fait dans la page sans rechargement : nouvel essai régulier tant que personne n'est connecté.
  const timer = setInterval(() => { if (loggedIn) clearInterval(timer); else check(); }, 15000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', check); else check();
})();
