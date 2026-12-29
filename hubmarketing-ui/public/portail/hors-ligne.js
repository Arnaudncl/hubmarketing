// House Insight hors ligne : bandeau qui dit que les chiffres viennent de l'appareil, et de quand ils datent.
// Les copies sont faites et servies par /sw.js ; le retour du serveur est signalé par /portail/vpn.js.
(() => {
  if (window.__hiHorsLigne || window.top !== window || !window.isSecureContext || !('serviceWorker' in navigator) || /Electron/i.test(navigator.userAgent)) return;
  window.__hiHorsLigne = true;

  let date = 0; // plus ancienne copie affichée
  let state = ''; // '' | copie | finie | retour
  let bar = null;
  window.hiHorsLigneActif = () => state === 'copie' || state === 'finie';

  const css = `
.hi-hl { position: fixed; left: 50%; transform: translateX(-50%); bottom: calc(12px + env(safe-area-inset-bottom)); z-index: 10050; box-sizing: border-box; width: max-content; max-width: calc(100vw - 24px); display: flex; align-items: center; gap: 12px; padding: 10px 16px; border-radius: 14px; background: #0f172a; border: 1px solid #FBBA00; color: #f8fafc; box-shadow: 0 12px 30px rgba(2,6,23,.4); font: 14px/1.4 Jost, Inter, "Segoe UI", system-ui, sans-serif; }
.hi-hl.retour { border-color: #34d399; }
.hi-hl b { font-weight: 600; }
.hi-hl button { flex: none; min-height: 36px; padding: 0 14px; border: 0; border-radius: 999px; background: #34d399; color: #0f172a; font: inherit; font-weight: 600; cursor: pointer; }
.hi-hl button:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
@media (max-width: 767px) { .hi-hl { bottom: calc(84px + env(safe-area-inset-bottom)); } }
@media print { .hi-hl { position: static; transform: none; box-shadow: none; } .hi-hl button { display: none; } }`;

  function when(ms) {
    const d = new Date(ms);
    const time = d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }).replace(':', ' h ');
    return d.toDateString() === new Date().toDateString() ? `d’aujourd’hui, ${time}` : `du ${d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' })}, ${time}`;
  }
  function render() {
    if (!bar) {
      const style = document.createElement('style');
      style.textContent = css;
      document.head.appendChild(style);
      bar = document.createElement('div');
      bar.setAttribute('role', 'status');
      bar.innerHTML = '<span><b></b> <span></span></span><button type="button">Actualiser</button>';
      bar.querySelector('button').onclick = () => location.reload();
      document.body.appendChild(bar);
    }
    const back = state === 'retour';
    bar.className = `hi-hl${back ? ' retour' : ''}`;
    bar.querySelector('button').hidden = !back;
    const [title, text] = back ? ['Serveur de nouveau joignable.', 'Les chiffres affichés peuvent être anciens.']
      : state === 'finie' ? ['Hors ligne.', 'Session terminée : reconnectez-vous dès que le serveur est joignable.']
        : ['Hors ligne, consultation seule.', `Données ${when(date)}.`];
    // Réécrit seulement si le texte change : sinon les lecteurs d'écran le répéteraient.
    if (bar.querySelector('b').textContent !== title) bar.querySelector('b').textContent = title;
    if (bar.querySelector('span > span').textContent !== text) bar.querySelector('span > span').textContent = text;
  }

  const sw = navigator.serviceWorker;
  const askPhotos = () => sw.ready.then((reg) => reg.active?.postMessage({ type: 'hi-photos' }));
  setTimeout(askPhotos, 20_000); // l'appli charge d'abord ses données
  sw.addEventListener('message', ({ data }) => {
    if (data?.type === 'hi-copie') { date = date ? Math.min(date, data.date) : data.date; if (state !== 'retour' || data.panne) state = 'copie'; render(); }
    // Miniatures : suite tout de suite s'il en reste, nouvel essai plus tard après un échec.
    if (data?.type === 'hi-photos' && data.left) setTimeout(askPhotos, data.left > 0 ? 1000 : 120_000);
    if (data?.type === 'hi-session-finie') { state = 'finie'; render(); }
  });
  sw.startMessages();
  window.addEventListener('hi-serveur', (e) => {
    if (!e.detail?.ok) return;
    if (window.hiHorsLigneActif()) { sw.controller?.postMessage({ type: 'hi-joignable' }); state = 'retour'; render(); }
  });
  sw.controller?.postMessage({ type: 'hi-etat' }); // copies servies avant l'arrivée de ce script
  sw.register('/sw.js', { scope: '/' }).then(() => sw.ready).then((reg) => reg.active?.postMessage({ type: 'hi-preparer' })).catch(() => {});
})();
