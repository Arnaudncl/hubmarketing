// Visite guidée des outils House Store (moteur commun à toutes les applications).
// Inclusion : <script src="/portail/tour.js" defer></script>, puis un fichier d'étapes qui appelle
//   window.hiTour.register('store', { title: 'House Store', steps: [...] })
// Étape : { target: sélecteur CSS (absent = bulle centrée), title, text (HTML simple, \n = paragraphe),
//           before: () => action avant l'étape (ex. ouvrir un onglet) }.
// Pas d'icônes Font Awesome ici : House Store les remplace par son propre jeu (reference-ui.js).
// Une étape dont l'élément est absent ou caché (droits du compte) est sautée.
// Lancement : tout élément [data-tour-start] ; sinon un bouton « ? » flottant est ajouté.
// Première ouverture : la visite est proposée une fois par application (localStorage hi.tour.<id>.seen).
(() => {
  if (window.hiTour) return;

  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const seenKey = (id) => `hi.tour.${id}.seen`;
  const visible = (el) => {
    if (!el || el.hidden || el.closest('[hidden]')) return false;
    const r = el.getBoundingClientRect();
    if (!r.width && !r.height) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none';
  };
  // L'élément peut arriver après un rendu asynchrone (résultats Sage, onglet) : on attend un peu.
  const find = async (selector, timeout = 2500) => {
    const t0 = Date.now();
    for (;;) {
      const el = [...document.querySelectorAll(selector)].find(visible);
      if (el || Date.now() - t0 > timeout) return el || null;
      await wait(120);
    }
  };

  // Ramène l'élément au milieu s'il est caché sous un en-tête ou une barre du bas (marges de 90 px).
  const inView = (el) => {
    const r = el.getBoundingClientRect();
    if (r.top < 90 || r.bottom > innerHeight - 90) el.scrollIntoView({ block: 'center', inline: 'nearest' });
  };

  const css = `
.hi-tour-shade { position: fixed; inset: 0; z-index: 2147483000; background: transparent; }
.hi-tour-spot { position: fixed; z-index: 2147483001; border-radius: 12px; box-shadow: 0 0 0 9999px rgba(15,23,42,.62), 0 0 0 3px #34d399; pointer-events: none; transition: all .25s ease; }
.hi-tour-spot.none { box-shadow: 0 0 0 9999px rgba(15,23,42,.62); width: 0 !important; height: 0 !important; }
.hi-tour-pop { position: fixed; z-index: 2147483002; width: min(340px, calc(100vw - 24px)); background: #fff; color: #0f172a; border-radius: 16px; box-shadow: 0 22px 50px rgba(15,23,42,.35); padding: 16px 16px 12px; font: 14px/1.5 Inter, "Segoe UI", system-ui, sans-serif; transition: top .25s ease, left .25s ease; }
.hi-tour-pop h3 { margin: 0 34px 6px 0; font-size: 16px; line-height: 1.3; display: flex; gap: 8px; align-items: center; }
.hi-tour-num { flex: none; width: 24px; height: 24px; border-radius: 50%; background: #00a859; color: #fff; font-size: 12px; font-weight: 700; display: grid; place-items: center; }
.hi-tour-pop p { margin: 0; color: #334155; }
.hi-tour-pop p + p { margin-top: 6px; }
.hi-tour-pop b { color: #0f172a; }
.hi-tour-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 14px; }
.hi-tour-btns { display: flex; gap: 6px; }
.hi-tour-btn { border: 0; border-radius: 10px; padding: 8px 12px; font: 600 13px/1 Inter, "Segoe UI", system-ui, sans-serif; cursor: pointer; background: #f1f5f9; color: #1e293b; }
.hi-tour-btn.primary { background: #00a859; color: #fff; }
.hi-tour-btn:focus-visible { outline: 2px solid #0f172a; outline-offset: 2px; }
.hi-tour-x { position: absolute; top: 8px; right: 8px; width: 30px; height: 30px; border: 0; border-radius: 8px; background: none; color: #64748b; cursor: pointer; font-size: 18px; line-height: 1; }
.hi-tour-x:hover { background: #f1f5f9; }
.hi-tour-count { font-size: 12px; color: #64748b; }
.hi-tour-fab { position: fixed; right: 14px; bottom: calc(150px + env(safe-area-inset-bottom)); z-index: 55; width: 42px; height: 42px; border-radius: 50%; border: 0; background: #0f172a; color: #fff; font-size: 18px; box-shadow: 0 6px 18px rgba(15,23,42,.3); cursor: pointer; display: grid; place-items: center; }
.hi-tour-invite { position: fixed; left: 50%; top: calc(76px + env(safe-area-inset-top)); transform: translateX(-50%); z-index: 2147482000; width: min(380px, calc(100vw - 24px)); background: #0f172a; color: #fff; border-radius: 16px; padding: 14px 16px; box-shadow: 0 18px 40px rgba(15,23,42,.35); font: 14px/1.45 Inter, "Segoe UI", system-ui, sans-serif; display: grid; gap: 10px; animation: hiTourUp .3s ease; }
.hi-tour-invite b { font-size: 15px; }
.hi-tour-invite .hi-tour-btns { justify-content: flex-end; }
.hi-tour-invite .hi-tour-btn:not(.primary) { background: rgba(255,255,255,.12); color: #fff; }
@keyframes hiTourUp { from { opacity: 0; transform: translate(-50%, -12px); } to { opacity: 1; transform: translate(-50%, 0); } }
@media (max-width: 560px) { .hi-tour-pop { left: 12px !important; width: calc(100vw - 24px); } }
@media print { .hi-tour-fab, .hi-tour-invite { display: none !important; } }`;

  const tours = {};
  let active = null;

  function injectCss() {
    if (document.getElementById('hiTourCss')) return;
    const s = document.createElement('style');
    s.id = 'hiTourCss';
    s.textContent = css;
    document.head.append(s);
  }

  // Bulle à côté de l'élément : dessous si la place le permet, sinon dessus, sinon centrée.
  function place(pop, spot, rect) {
    const m = 12;
    const vw = innerWidth, vh = innerHeight;
    if (!rect) {
      spot.classList.add('none');
      spot.style.left = `${vw / 2}px`; spot.style.top = `${vh / 2}px`;
      pop.style.left = `${Math.max(m, (vw - pop.offsetWidth) / 2)}px`;
      pop.style.top = `${Math.max(m, (vh - pop.offsetHeight) / 2)}px`;
      return;
    }
    spot.classList.remove('none');
    const pad = 6;
    Object.assign(spot.style, { left: `${rect.left - pad}px`, top: `${rect.top - pad}px`, width: `${rect.width + pad * 2}px`, height: `${rect.height + pad * 2}px` });
    const ph = pop.offsetHeight, pw = pop.offsetWidth;
    let top = rect.bottom + pad + m;
    if (top + ph > vh - m) top = rect.top - pad - m - ph;
    if (top < m) top = Math.min(vh - ph - m, Math.max(m, rect.bottom + pad + m));
    let left = rect.left + rect.width / 2 - pw / 2;
    left = Math.min(vw - pw - m, Math.max(m, left));
    pop.style.top = `${top}px`;
    pop.style.left = `${left}px`;
  }

  async function start(id = Object.keys(tours)[0], from = 0) {
    const tour = tours[id];
    if (!tour) return;
    stop();
    dismissInvite();
    injectCss();
    try { localStorage.setItem(seenKey(id), '1'); } catch {}
    const shade = document.createElement('div');
    shade.className = 'hi-tour-shade';
    const spot = document.createElement('div');
    spot.className = 'hi-tour-spot none';
    const pop = document.createElement('div');
    pop.className = 'hi-tour-pop';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-modal', 'true');
    pop.setAttribute('aria-live', 'polite');
    document.body.append(shade, spot, pop);
    active = { id, shade, spot, pop, index: -1, el: null, prevFocus: document.activeElement, token: 0 };

    // L'application peut redessiner l'écran pendant l'étape (données chargées) : on retrouve l'élément.
    const reposition = () => {
      if (!active) return;
      if (active.selector && !(active.el?.isConnected && visible(active.el))) {
        const fresh = [...document.querySelectorAll(active.selector)].find(visible);
        if (fresh) { active.el = fresh; inView(fresh); }
      }
      place(pop, spot, active.el && visible(active.el) ? active.el.getBoundingClientRect() : null);
    };
    // Suivi léger des redessins : la bulle reste sur l'élément.
    active.timer = setInterval(reposition, 500);
    active.reposition = reposition;
    addEventListener('resize', reposition);
    addEventListener('scroll', reposition, true);
    active.onKey = (e) => {
      if (!active) return;
      if (e.key === 'Escape') { e.preventDefault(); stop(); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); go(1); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); }
    };
    addEventListener('keydown', active.onKey, true);
    // Clic hors de la bulle : rien (évite de quitter par erreur sur téléphone).
    shade.addEventListener('click', (e) => e.stopPropagation());
    pop.innerHTML = '<p class="hi-tour-count">Préparation de la visite…</p>';
    place(pop, spot, null);
    await show(from, 1);
  }

  // Affiche l'étape i ; si son élément manque, avance (ou recule) jusqu'à une étape affichable.
  async function show(i, dir) {
    if (!active) return;
    const steps = tours[active.id].steps;
    const token = ++active.token;
    while (i >= 0 && i < steps.length) {
      const step = steps[i];
      try { await step.before?.(); } catch {}
      if (!active || token !== active.token) return;
      const el = step.target ? await find(step.target) : null;
      if (!active || token !== active.token) return;
      if (!step.target || el) { render(i, el); return; }
      i += dir;
    }
    if (dir < 0) return show(0, 1);
    stop();
  }

  function render(i, el) {
    const { pop, spot } = active;
    const tour = tours[active.id];
    const step = tour.steps[i];
    active.index = i;
    active.el = el;
    active.selector = step.target || null;
    if (el) inView(el);
    const total = tour.steps.length;
    // Dernière étape affichable : plus rien après (les suivantes peuvent manquer selon les droits).
    const last = i === total - 1;
    pop.innerHTML = `<button class="hi-tour-x" type="button" aria-label="Fermer la visite">×</button>
      <h3><span class="hi-tour-num" aria-hidden="true">${i + 1}</span>${esc(step.title)}</h3>
      ${String(step.text || '').split('\n').map((p) => `<p>${p}</p>`).join('')}
      <div class="hi-tour-foot">
        <span class="hi-tour-count">Étape ${i + 1} / ${total}</span>
        <div class="hi-tour-btns">
          ${i > 0 ? '<button class="hi-tour-btn" type="button" data-tour="prev">Précédent</button>' : '<button class="hi-tour-btn" type="button" data-tour="close">Plus tard</button>'}
          <button class="hi-tour-btn primary" type="button" data-tour="next">${last ? 'Terminer' : 'Suivant'}</button>
        </div>
      </div>`;
    pop.setAttribute('aria-label', `${tour.title} : ${step.title}`);
    pop.querySelector('.hi-tour-x').onclick = stop;
    pop.querySelector('[data-tour="next"]').onclick = () => (last ? stop() : go(1));
    pop.querySelector('[data-tour="prev"]')?.addEventListener('click', () => go(-1));
    pop.querySelector('[data-tour="close"]')?.addEventListener('click', stop);
    pop.querySelector('[data-tour="next"]').focus({ preventScroll: true });
    place(pop, spot, el ? el.getBoundingClientRect() : null);
  }

  const go = (dir) => active && show(active.index + dir, dir);

  function stop() {
    if (!active) return;
    const a = active;
    active = null;
    clearInterval(a.timer);
    removeEventListener('resize', a.reposition);
    removeEventListener('scroll', a.reposition, true);
    removeEventListener('keydown', a.onKey, true);
    a.shade.remove(); a.spot.remove(); a.pop.remove();
    try { tours[a.id]?.onEnd?.(); } catch {}
    a.prevFocus?.focus?.({ preventScroll: true });
  }

  let invite = null;
  function dismissInvite() { invite?.remove(); invite = null; }

  // Proposition à la première ouverture, quand l'application est prête (pas sur l'écran de connexion).
  async function offer(id) {
    const tour = tours[id];
    const isReady = () => { try { return tour.ready ? !!tour.ready() : true; } catch { return false; } };
    try { if (localStorage.getItem(seenKey(id))) return; } catch { return; }
    for (let n = 0; n < 240 && !isReady(); n++) await wait(500);
    if (!isReady() || active || invite) return;
    await wait(800);
    injectCss();
    invite = document.createElement('div');
    invite.className = 'hi-tour-invite';
    invite.setAttribute('role', 'dialog');
    invite.setAttribute('aria-label', `Découvrir ${tour.title}`);
    invite.innerHTML = `<div><b>Première visite sur ${esc(tour.title)} ?</b><br>${esc(tour.invite || 'Découvrez les principaux boutons en une minute.')}</div>
      <div class="hi-tour-btns"><button class="hi-tour-btn" type="button" data-tour="later">Plus tard</button><button class="hi-tour-btn primary" type="button" data-tour="go">Commencer la visite</button></div>`;
    document.body.append(invite);
    invite.querySelector('[data-tour="go"]').onclick = () => start(id);
    invite.querySelector('[data-tour="later"]').onclick = () => {
      try { localStorage.setItem(seenKey(id), '1'); } catch {}
      dismissInvite();
    };
  }

  function bindButtons(id) {
    const btns = document.querySelectorAll('[data-tour-start]');
    btns.forEach((b) => b.addEventListener('click', (e) => { e.preventDefault(); start(b.dataset.tourStart || id); }));
    if (!btns.length) {
      injectCss();
      const fab = document.createElement('button');
      fab.type = 'button';
      fab.className = 'hi-tour-fab';
      fab.title = 'Aide : visite guidée';
      fab.setAttribute('aria-label', 'Aide : visite guidée');
      fab.textContent = '?';
      fab.onclick = () => start(id);
      document.body.append(fab);
    }
  }

  window.hiTour = {
    register(id, tour) {
      tours[id] = tour;
      const boot = () => { bindButtons(id); if (tour.autoOffer !== false) offer(id); };
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
    },
    start,
    stop,
    reset(id) { try { localStorage.removeItem(seenKey(id)); } catch {} },
  };
})();
