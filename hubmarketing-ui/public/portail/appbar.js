// Sélecteur d'outils House Store, partagé par les pages Campagnes et Inventaire.
// Inclusion : <script src="/portail/appbar.js" defer></script> et un emplacement
// <span data-portal-switcher></span> dans l'en-tête (sinon le bouton flotte en bas à gauche).
// Liste des outils : /api/portal/me (mêmes droits que le portail http://house/).
(() => {
  if (window.__hiAppbar) return;
  window.__hiAppbar = true;

  // Messagerie : toute page qui a la barre d'outils a aussi la bulle (widget.js ne se charge qu'une fois).
  if (!document.querySelector('script[src$="/chat/widget.js"]') && window.top === window) {
    const chat = document.createElement('script');
    chat.src = '/chat/widget.js';
    chat.defer = true;
    document.head.appendChild(chat);
  }

  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const homeHref = /^house(\.|$)/i.test(location.hostname) ? '/' : '/portail/';
  const path = location.pathname.replace(/\/+$/, '') || '/';
  // Outil courant : le préfixe le plus long qui correspond (/inventaire/direction avant /inventaire).
  const trim = (href) => href.replace(/\/+$/, '');
  const match = (x) => path === x || path.startsWith(`${x}/`) || (x === '/campagne' && path.startsWith('/campagnes'));
  const isCurrent = (href, all) => match(trim(href))
    && !all.some((o) => trim(o.href).length > trim(href).length && match(trim(o.href)));

  const css = `
.hi-sw { position: relative; display: inline-flex; flex: none; }
.hi-sw-float { position: fixed; left: 12px; bottom: calc(76px + env(safe-area-inset-bottom)); z-index: 60; }
.hi-sw-btn { width: 40px; height: 40px; border-radius: 10px; border: 1px solid rgba(255,255,255,.18); background: rgba(255,255,255,.08); color: #e2e8f0; display: grid; place-items: center; font-size: 16px; cursor: pointer; }
.hi-sw-btn:hover, .hi-sw-btn[aria-expanded="true"] { background: rgba(255,255,255,.18); color: #fff; }
.hi-sw-btn:focus-visible { outline: 2px solid #34d399; outline-offset: 2px; }
.hi-sw-float .hi-sw-btn { background: #0f172a; box-shadow: 0 6px 18px rgba(15,23,42,.3); }
.hi-sw-panel { position: absolute; top: calc(100% + 8px); left: 0; z-index: 70; width: min(320px, calc(100vw - 24px)); background: #fff; color: #0f172a; border-radius: 14px; box-shadow: 0 18px 40px rgba(15,23,42,.25); border: 1px solid #e2e8f0; padding: 8px; font: 14px/1.4 Inter, "Segoe UI", system-ui, sans-serif; text-align: left; }
.hi-sw-float .hi-sw-panel { top: auto; bottom: calc(100% + 8px); }
.hi-sw-panel a { display: flex; align-items: center; gap: 12px; padding: 9px 10px; border-radius: 10px; color: inherit; text-decoration: none; }
.hi-sw-panel a:hover, .hi-sw-panel a:focus-visible { background: #f1f5f9; outline: none; }
.hi-sw-panel a.on { background: #f1f5f9; font-weight: 600; }
.hi-sw-ic { width: 34px; height: 34px; border-radius: 10px; display: grid; place-items: center; color: #fff; flex: none; font-size: 15px; }
.hi-sw-panel small { display: block; color: #64748b; font-size: 12px; font-weight: 400; }
.hi-sw-head { display: flex; justify-content: space-between; align-items: center; padding: 4px 10px 8px; border-bottom: 1px solid #e2e8f0; margin-bottom: 6px; font-size: 12px; color: #64748b; }
.hi-sw-panel .hi-sw-head a { padding: 0; color: #008f4c; font-weight: 600; display: inline; }
.hi-sw-panel .hi-sw-head a:hover { background: none; text-decoration: underline; }
.hi-sw-msg { padding: 10px; color: #64748b; font-size: 13px; }
@media print { .hi-sw { display: none !important; } }`;

  let apps = null;
  const load = async () => {
    if (apps) return apps;
    const res = await fetch('/api/portal/me', { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(res.status === 401 ? 'Connectez-vous pour voir vos outils.' : 'Outils indisponibles.');
    apps = (await res.json()).apps || [];
    return apps;
  };

  function mount() {
    const style = document.createElement('style');
    style.textContent = css;
    document.head.append(style);
    const slot = document.querySelector('[data-portal-switcher]');
    const box = document.createElement('div');
    box.className = slot ? 'hi-sw' : 'hi-sw hi-sw-float';
    box.innerHTML = `<button type="button" class="hi-sw-btn" aria-haspopup="true" aria-expanded="false" aria-controls="hiSwPanel" title="Outils House Store" aria-label="Outils House Store"><i class="fa-solid fa-grip" aria-hidden="true"></i></button>
      <div class="hi-sw-panel" id="hiSwPanel" role="menu" hidden></div>`;
    if (slot) slot.replaceWith(box); else document.body.append(box);
    const btn = box.querySelector('button');
    const panel = box.querySelector('.hi-sw-panel');

    const close = () => { panel.hidden = true; btn.setAttribute('aria-expanded', 'false'); };
    const open = async () => {
      panel.hidden = false;
      btn.setAttribute('aria-expanded', 'true');
      const head = `<div class="hi-sw-head"><span>Outils House Store</span><a href="${homeHref}">Accueil</a></div>`;
      if (!apps) panel.innerHTML = `${head}<div class="hi-sw-msg">Chargement…</div>`;
      try {
        const list = await load();
        panel.innerHTML = head + (list.length ? list.map((a) => `<a role="menuitem" href="${esc(a.href)}"${isCurrent(a.href, list) ? ' class="on" aria-current="page"' : ''}>
            <span class="hi-sw-ic" style="background:${esc(a.color)}"><i class="fa-solid ${esc(a.icon)}" aria-hidden="true"></i></span>
            <span>${esc(a.label)}<small>${esc(a.description)}</small></span></a>`).join('') : '<div class="hi-sw-msg">Aucun outil autorisé pour ce compte.</div>');
        panel.querySelector('a[role="menuitem"]')?.focus();
      } catch (e) {
        panel.innerHTML = `${head}<div class="hi-sw-msg">${esc(e.message)}</div>`;
      }
    };
    btn.addEventListener('click', (e) => { e.stopPropagation(); if (panel.hidden) open(); else close(); });
    document.addEventListener('click', (e) => { if (!box.contains(e.target)) close(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !panel.hidden) { close(); btn.focus(); } });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
})();
