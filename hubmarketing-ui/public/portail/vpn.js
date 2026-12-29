// Serveur injoignable : invite à connecter le VPN UniFi (hors du magasin) ou à vérifier le Wi-Fi.
// Un navigateur ne peut pas savoir si un VPN est actif : on teste donc l'accès au serveur lui-même.
// Partagé par House Insight, le portail et House Store ; disparaît dès que le serveur répond.
(() => {
  if (window.__hiVpn || window.top !== window || !/^https?:$/.test(location.protocol)) return;
  window.__hiVpn = true;

  const CHECK_MS = 30_000; // serveur joignable
  const RETRY_MS = 5_000; // serveur injoignable, ou premier échec à confirmer
  const TIMEOUT_MS = 6_000; // sans VPN, les requêtes restent sans réponse au lieu d'échouer
  let failures = 0;
  let dismissed = false; // « Plus tard » : jusqu'au retour du serveur
  let timer = null;
  let running = null;
  let box = null;

  // Toute réponse HTTP, même une erreur, prouve que le serveur est joignable. HEAD : hors cache du service worker.
  async function reachable() {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try { await fetch(`/sw.js?ping=${Date.now()}`, { method: 'HEAD', cache: 'no-store', signal: ctrl.signal }); return true; }
    catch { return false; }
    finally { clearTimeout(t); }
  }

  const css = `
.hi-vpn { position: fixed; left: 12px; right: 12px; top: calc(12px + env(safe-area-inset-top)); z-index: 10060; box-sizing: border-box; max-width: 460px; margin: 0 auto; padding: 14px 16px; border-radius: 16px; background: #0f172a; border: 1px solid #FBBA00; color: #f8fafc; box-shadow: 0 18px 40px rgba(2,6,23,.45); font: 14px/1.45 Jost, Inter, "Segoe UI", system-ui, sans-serif; }
.hi-vpn b { display: block; font-size: 16px; margin-bottom: 4px; }
.hi-vpn p { margin: 0; color: #cbd5e1; }
.hi-vpn div { display: flex; justify-content: flex-end; gap: 8px; margin-top: 12px; }
.hi-vpn button { min-height: 40px; padding: 0 16px; border-radius: 999px; border: 1px solid rgba(255,255,255,.25); background: transparent; color: #f8fafc; font: inherit; font-weight: 600; cursor: pointer; }
.hi-vpn button.primary { border-color: #FBBA00; background: #FBBA00; color: #0f172a; }
.hi-vpn button:disabled { opacity: .6; cursor: default; }`;

  function hide() { box?.remove(); box = null; }
  function show() {
    if (dismissed || window.hiHorsLigneActif?.()) return hide(); // Insight affiche déjà son bandeau hors ligne
    if (!box) {
      const style = document.createElement('style');
      style.textContent = css;
      box = document.createElement('section');
      box.className = 'hi-vpn';
      box.setAttribute('role', 'alert');
      box.innerHTML = '<b></b><p></p><div><button type="button" data-later>Plus tard</button><button type="button" class="primary" data-retry>Réessayer</button></div>';
      box.prepend(style);
      box.querySelector('[data-later]').onclick = () => { dismissed = true; hide(); };
      box.querySelector('[data-retry]').onclick = async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true; btn.textContent = 'Vérification…';
        await check();
        btn.disabled = false; btn.textContent = 'Réessayer';
      };
      document.body.appendChild(box);
    }
    const offline = navigator.onLine === false;
    const title = offline ? 'Pas de connexion réseau' : 'Connectez le VPN UniFi';
    const text = offline
      ? 'Activez le Wi-Fi ou les données mobiles. Hors du magasin, connectez ensuite le VPN dans l’application UniFi.'
      : 'Le serveur House est injoignable. Hors du magasin, ouvrez l’application UniFi et activez le VPN. Au magasin, vérifiez le Wi-Fi.';
    // Réécrit seulement si le texte change : sinon les lecteurs d'écran le répéteraient à chaque essai.
    if (box.querySelector('b').textContent !== title) { box.querySelector('b').textContent = title; box.querySelector('p').textContent = text; }
  }

  function check() {
    running ||= (async () => {
      clearTimeout(timer);
      const ok = await reachable();
      window.dispatchEvent(new CustomEvent('hi-serveur', { detail: { ok } }));
      if (ok) { failures = 0; dismissed = false; hide(); }
      else if ((failures += 1) >= 2) show(); // un seul échec : simple coupure ou redémarrage du serveur
      running = null;
      if (!document.hidden) timer = setTimeout(check, failures ? RETRY_MS : CHECK_MS);
    })();
    return running;
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) clearTimeout(timer); else check(); });
  window.addEventListener('online', check);
  window.addEventListener('offline', check);
  check();
})();
