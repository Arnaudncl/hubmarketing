// Bulle de messagerie à inclure dans une page (<script src="/chat/widget.js" defer>) :
// page Campagnes et application House Insight. La messagerie tourne dans une iframe toujours chargée
// (pour recevoir messages et notifications même fermée) ; la bulle affiche le nombre de non-lus.
// Elle transmet aussi la page affichée (application › rubrique) pour les suggestions : déduite de l'adresse et de
// l'onglet actif, ou donnée par la page hôte dans window.__hiChatContext = { app, section, tool }.
// API : window.HouseChat.open('campaign-<id>') ouvre une conversation précise.
(() => {
  if (window.HouseChat || window.top !== window) return;
  const base = new URL(document.currentScript?.src || '/chat/widget.js', location.href).origin;
  const css = `
    #hi-chat-btn { position: fixed; right: 20px; bottom: 20px; z-index: 2147483000; width: 54px; height: 54px; border-radius: 50%;
      border: 0; background: #231F20; color: #FBBA00; box-shadow: 0 8px 24px rgba(35,31,32,.35); cursor: pointer; display: grid; place-items: center; transition: transform .15s; }
    #hi-chat-btn:hover { transform: scale(1.06); background: #000; }
    #hi-chat-btn { touch-action: none; user-select: none; -webkit-user-select: none; }
    #hi-chat-btn.dragging { cursor: grabbing; transform: scale(1.1); transition: none; box-shadow: 0 14px 34px #312e8188; }
    #hi-chat-btn svg { width: 25px; height: 25px; }
    #hi-chat-badge { position: absolute; top: -3px; right: -3px; min-width: 21px; height: 21px; padding: 0 6px; border-radius: 11px; background: #dc2626;
      color: #fff; font: 700 11px/21px "Segoe UI", system-ui, sans-serif; border: 2px solid #fff; display: none; }
    #hi-chat-panel { position: fixed; right: 20px; bottom: 86px; z-index: 2147483000; width: 380px; height: min(600px, calc(100vh - 110px));
      border-radius: 16px; overflow: hidden; background: #fff; box-shadow: 0 18px 50px #0f172a40; border: 1px solid #e2e8f0;
      opacity: 0; transform: translateY(12px); pointer-events: none; visibility: hidden;
      transition: opacity .15s, transform .15s, visibility 0s linear .15s; }
    #hi-chat-panel.open { opacity: 1; transform: none; pointer-events: auto; visibility: visible; transition: opacity .15s, transform .15s, visibility 0s; }
    #hi-chat-panel { display: flex; flex-direction: column; }
    #hi-chat-panel iframe { flex: 1; min-height: 0; width: 100%; border: 0; display: block; }
    #hi-chat-close { align-self: flex-end; margin: 4px 8px; min-height: 44px; padding: 0 14px; border: 1px solid #cbd5e1;
      border-radius: 8px; background: #fff; color: #0f172a; font: 600 14px system-ui, sans-serif; cursor: pointer; }
    #hi-chat-close:focus-visible { outline: 2px solid #231F20; outline-offset: 1px; }
    @media (max-width: 480px) { #hi-chat-panel { right: 8px; left: 8px; width: auto; bottom: 80px; } }
    /* Page hôte qui affiche son propre bouton (House Insight sur téléphone) : plus de bulle flottante. */
    html.hi-chat-docked #hi-chat-btn { display: none; }
    html.hi-chat-docked #hi-chat-panel { top: calc(56px + env(safe-area-inset-top)); bottom: calc(10px + env(safe-area-inset-bottom)); left: 8px; right: 8px; width: auto; height: auto; }
    @media print { #hi-chat-btn, #hi-chat-panel { display: none !important; } }`;
  const style = document.createElement('style');
  style.textContent = css;
  document.head.appendChild(style);

  const btn = document.createElement('button');
  btn.id = 'hi-chat-btn';
  btn.type = 'button';
  btn.setAttribute('aria-label', 'Ouvrir la messagerie');
  btn.setAttribute('aria-controls', 'hi-chat-panel');
  btn.setAttribute('aria-expanded', 'false');
  btn.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5 4v-4H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm3 6.5a1.5 1.5 0 1 0 0 .01Zm5 0a1.5 1.5 0 1 0 0 .01Zm5 0a1.5 1.5 0 1 0 0 .01Z"/></svg><span id="hi-chat-badge"></span>';
  const panel = document.createElement('div');
  panel.id = 'hi-chat-panel';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', 'Messagerie');
  const frame = document.createElement('iframe');
  frame.title = 'Messagerie House Store';
  frame.allow = 'clipboard-write';
  frame.src = `${base}/chat/?embed=1`;
  panel.inert = true;
  const close = document.createElement('button');
  close.id = 'hi-chat-close';
  close.type = 'button';
  close.textContent = 'Fermer';
  panel.append(close, frame);
  document.body.append(panel, btn);

  const badge = btn.querySelector('#hi-chat-badge');
  let open = false;
  let opener = null;
  let unread = { unread: 0, mentions: false };
  const post = (msg) => { try { frame.contentWindow.postMessage(msg, base); } catch { /* iframe pas prête */ } };
  const APPS = [
    ['/inventaire/direction', 'Inventaire · Direction'], ['/inventaire', 'House Store'], ['/campagne', 'Campagnes'],
    ['/articles', 'Articles'], ['/encaissement', 'Encaissement'], ['/cahier-encaissement', 'Cahier d’encaissement'],
    ['/question', 'Question à Sage'], ['/studio', 'Studio Canva'], ['/portail', 'Portail'], ['/app', 'Insight'],
  ];
  const describe = (doc) => {
    const path = doc.location.pathname;
    const app = APPS.find(([p]) => path.startsWith(p))?.[1] || (path === '/' ? 'Portail' : doc.title);
    const tab = doc.querySelector('button[data-tab].on, button[data-tab].active')?.cloneNode(true);
    tab?.querySelectorAll('.n, .badge-dot').forEach((el) => el.remove());
    return { app, section: tab?.textContent.trim() || '' };
  };
  const pageContext = () => {
    const host = window.__hiChatContext;
    if (!host) return describe(document);
    if (host.tool) {
      // Outil affiché dans House Insight : son onglet n'est lisible que s'il est servi à la même adresse.
      const shown = [...document.querySelectorAll('iframe.hi-tool-frame')].find((f) => f.style.display !== 'none');
      try { return { app: host.app, section: describe(shown.contentDocument).section }; } catch { return { app: host.app, section: '' }; }
    }
    const sub = document.querySelector('.hi-main .sc-nav [aria-current="page"]')?.textContent.trim();
    return { app: host.app, section: [host.section, sub].filter(Boolean).join(' › ') };
  };
  const sendContext = () => post({ type: 'hi-chat-context', context: pageContext() });
  const setOpen = (value, trigger = document.activeElement) => {
    if (value === open) return;
    if (value && trigger !== document.body && !panel.contains(trigger)) opener = trigger;
    open = value;
    panel.inert = !open;
    panel.classList.toggle('open', open);
    btn.setAttribute('aria-label', open ? 'Fermer la messagerie' : 'Ouvrir la messagerie');
    btn.setAttribute('aria-expanded', String(open));
    post({ type: 'hi-chat-visible', visible: open });
    if (open) {
      sendContext();
      close.focus();
    } else {
      if (opener?.isConnected && opener.getClientRects().length) opener.focus();
      opener = null;
    }
    window.dispatchEvent(new Event('hi-chat-visibility'));
  };
  // --- Bulle déplaçable (souris + doigt) ; position mémorisée, double-clic = position d'origine. ---
  const POS_KEY = 'hi-chat-btn-pos';
  const MARGIN = 8;
  let pos = null; // { x, y } coin haut-gauche en px, null = position par défaut (bas droite)
  try { const saved = JSON.parse(localStorage.getItem(POS_KEY) || 'null'); if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) pos = saved; } catch { /* stockage indisponible */ }
  const docked = () => document.documentElement.classList.contains('hi-chat-docked');
  const clampPos = (p) => ({
    x: Math.min(Math.max(MARGIN, p.x), Math.max(MARGIN, innerWidth - btn.offsetWidth - MARGIN)),
    y: Math.min(Math.max(MARGIN, p.y), Math.max(MARGIN, innerHeight - btn.offsetHeight - MARGIN)),
  });
  const placePanel = () => {
    const ps = panel.style;
    ps.left = ps.right = ps.top = ps.bottom = '';
    if (!pos || docked() || innerWidth <= 480) return;
    const r = btn.getBoundingClientRect();
    const w = Math.min(380, innerWidth - 2 * MARGIN);
    let left = r.left + r.width / 2 < innerWidth / 2 ? r.left : r.right - w;
    left = Math.min(Math.max(MARGIN, left), innerWidth - w - MARGIN);
    ps.left = `${left}px`;
    ps.right = 'auto';
    // Au-dessus ou en dessous de la bulle, du côté où il y a le plus de place.
    const above = r.top - 12 - MARGIN;
    const below = innerHeight - r.bottom - 12 - MARGIN;
    const h = Math.max(200, Math.min(600, Math.max(above, below)));
    ps.height = `${h}px`;
    if (above >= below) { ps.bottom = `${innerHeight - r.top + 12}px`; ps.top = 'auto'; }
    else { ps.top = `${r.bottom + 12}px`; ps.bottom = 'auto'; }
  };
  const applyPos = () => {
    if (pos) {
      pos = clampPos(pos);
      Object.assign(btn.style, { left: `${pos.x}px`, top: `${pos.y}px`, right: 'auto', bottom: 'auto' });
    } else {
      btn.style.left = btn.style.top = btn.style.right = btn.style.bottom = '';
      panel.style.height = '';
    }
    placePanel();
  };
  let drag = null;
  let justDragged = false;
  btn.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    const r = btn.getBoundingClientRect();
    drag = { id: ev.pointerId, sx: ev.clientX, sy: ev.clientY, dx: ev.clientX - r.left, dy: ev.clientY - r.top, moved: false };
  });
  btn.addEventListener('pointermove', (ev) => {
    if (!drag || ev.pointerId !== drag.id) return;
    if (!drag.moved && Math.hypot(ev.clientX - drag.sx, ev.clientY - drag.sy) < 6) return;
    if (!drag.moved) { drag.moved = true; btn.setPointerCapture(ev.pointerId); btn.classList.add('dragging'); }
    pos = { x: ev.clientX - drag.dx, y: ev.clientY - drag.dy };
    applyPos();
  });
  const endDrag = (ev) => {
    if (!drag || ev.pointerId !== drag.id) return;
    if (drag.moved) {
      justDragged = true;
      setTimeout(() => { justDragged = false; }, 0);
      btn.classList.remove('dragging');
      try { localStorage.setItem(POS_KEY, JSON.stringify(pos)); } catch { /* stockage indisponible */ }
    }
    drag = null;
  };
  btn.addEventListener('pointerup', endDrag);
  btn.addEventListener('pointercancel', endDrag);
  btn.addEventListener('dblclick', () => {
    pos = null;
    try { localStorage.removeItem(POS_KEY); } catch { /* stockage indisponible */ }
    applyPos();
  });
  addEventListener('resize', applyPos);
  btn.title = 'Messagerie — glisser pour déplacer, double-clic pour replacer';
  applyPos();

  btn.addEventListener('click', (ev) => {
    if (justDragged) { ev.preventDefault(); return; }
    setOpen(!open, btn);
  });
  close.addEventListener('click', () => setOpen(false));
  document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && open) setOpen(false); });
  // Page changée pendant que la messagerie est ouverte : on la relit quand on revient dans le panneau.
  panel.addEventListener('pointerenter', sendContext);
  frame.addEventListener('load', () => { post({ type: 'hi-chat-visible', visible: open }); sendContext(); });

  window.addEventListener('message', (ev) => {
    if (ev.origin !== base || ev.source !== frame.contentWindow) return;
    const data = ev.data || {};
    if (data.type === 'hi-chat-unread') {
      const n = Number(data.unread) || 0;
      badge.textContent = data.mentions ? '@' : (n > 99 ? '99+' : String(n));
      badge.style.display = n || data.mentions ? 'block' : 'none';
      unread = { unread: n, mentions: !!data.mentions };
      // Pour un bouton de messagerie affiché par la page hôte (voir hi-chat-docked).
      window.dispatchEvent(new CustomEvent('hi-chat-unread', { detail: unread }));
    } else if (data.type === 'hi-chat-close') {
      setOpen(false);
    } else if (data.type === 'hi-chat-show') {
      setOpen(true);
    }
  });

  window.HouseChat = {
    open(conv) { setOpen(true); if (conv) post({ type: 'hi-chat-open', conv }); },
    close() { setOpen(false); },
    toggle(trigger) { setOpen(!open, trigger); },
    get visible() { return open; },
    get unread() { return unread; },
  };
  window.dispatchEvent(new CustomEvent('hi-chat-ready'));
})();
