// Messagerie interne House Store : page autonome (/chat) ou intégrée dans la bulle (widget.js, ?embed=1).
// Temps réel par EventSource, notifications Windows (API Notification), pastille de non-lus envoyée
// à la page parente, son discret, mentions @.
const API = '/api/campaigns/chat';
const params = new URLSearchParams(location.search);
const embed = params.has('embed');
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fold = (v) => String(v || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const LAST_KEY = 'hi-chat-last';
const local = {
  get(k) { try { return localStorage.getItem(k) || ''; } catch { return ''; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* stockage indisponible */ } },
};

const state = {
  me: null, members: [], convs: new Map(), order: [],
  active: '', messages: new Map(), hasOlder: new Map(),
  pending: [], visible: !embed, stream: null, mention: null,
  page: null, // page affichée derrière la bulle { app, section }
  context: null, // page jointe au message en cours
  feedback: null, // { conv, name } : destinataire des suggestions
};

class AuthError extends Error {}
async function api(path, { method = 'GET', body, raw, headers = {} } = {}) {
  const r = await fetch(`${API}${path}`, {
    method,
    credentials: 'same-origin',
    headers: raw ? headers : { 'Content-Type': 'application/json', ...headers },
    body: raw || (body ? JSON.stringify(body) : undefined),
  });
  const json = await r.json().catch(() => ({}));
  if (r.status === 401) throw new AuthError(json.error || 'Connexion requise.');
  if (!r.ok) throw new Error(json.error || `Erreur ${r.status}`);
  return json;
}

// ── Affichage ────────────────────────────────────────────────────────────────
const COLORS = ['#4f46e5', '#0891b2', '#059669', '#d97706', '#db2777', '#7c3aed', '#2563eb', '#dc2626'];
const colorOf = (name) => COLORS[[...String(name)].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORS.length];
const initials = (name) => String(name || '?').split(/[\s.-]+/).filter(Boolean).slice(0, 2).map((p) => p[0].toUpperCase()).join('');
const avatar = (name, icon) => `<span class="avatar" style="background:${icon ? '#4f46e5' : colorOf(name)}">${icon ? `<i class="fa-solid ${icon}"></i>` : esc(initials(name))}</span>`;
const time = (iso) => new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
const dayLabel = (iso) => {
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return 'Aujourd’hui';
  if (d.toDateString() === yesterday.toDateString()) return 'Hier';
  return d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
};
const frDate = (s) => (s ? s.split('-').reverse().join('/') : '');
const fileUrl = (f, download) => `${API}/files/${f.id}${download ? '?download=1' : ''}`;
const sizeLabel = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1).replace('.', ',')} Mo` : `${Math.max(1, Math.round(n / 1024))} Ko`);

function formatText(text) {
  return esc(text)
    .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>')
    .replace(/(^|\s)@([\w.-]+)/g, '$1<span class="at">@$2</span>');
}

function convIcon(c) {
  if (c.kind === 'general') return avatar('', 'fa-hashtag');
  if (c.kind === 'campaign') return avatar('', 'fa-bullhorn');
  const m = state.members.find((x) => x.username === c.with);
  return `<span class="av">${avatar(c.title)}<span class="dot ${m?.online ? 'on' : ''}"></span></span>`;
}

function renderList() {
  const groups = [['general', ''], ['dm', 'Messages privés'], ['campaign', 'Campagnes']];
  $('#convList').innerHTML = groups.map(([kind, label]) => {
    const items = state.order.map((id) => state.convs.get(id)).filter((c) => c.kind === kind);
    if (!items.length) return '';
    return `${label ? `<div class="conv-group">${label}</div>` : ''}${items.map((c) => {
      const preview = c.last
        ? `${c.kind !== 'dm' ? `${esc(c.last.fromName)} : ` : ''}${esc(c.last.text)}`
        : (c.kind === 'campaign' ? `${frDate(c.startDate)} → ${frDate(c.endDate)}` : 'Aucun message');
      return `<button class="conv ${c.id === state.active ? 'active' : ''} ${c.unread ? 'unread' : ''}" data-conv="${esc(c.id)}">
        ${convIcon(c)}
        <span class="grow"><span class="name" style="display:block">${esc(c.title)}</span><span class="preview" style="display:block">${preview}</span></span>
        ${c.unread ? `<span class="badge ${c.mentions ? 'mention' : ''}">${c.mentions ? '@' : c.unread}</span>` : ''}
      </button>`;
    }).join('')}`;
  }).join('');
  reportUnread();
}

function renderThread() {
  const c = state.convs.get(state.active);
  if (!c) return;
  $('#threadTitle').textContent = c.kind === 'general' ? '# Général' : c.title;
  const m = c.kind === 'dm' ? state.members.find((x) => x.username === c.with) : null;
  $('#threadSub').textContent = c.kind === 'general' ? `${state.members.length} membres · @tous pour prévenir tout le monde`
    : c.kind === 'campaign' ? `Campagne du ${frDate(c.startDate)} au ${frDate(c.endDate)}`
      : (m?.online ? 'En ligne' : 'Hors ligne');
  const list = state.messages.get(c.id) || [];
  const box = $('#messages');
  if (!list.length) {
    box.innerHTML = '<div class="empty"><i class="fa-regular fa-comments" style="font-size:28px"></i><p>Aucun message pour l’instant.</p><p class="small">Écrivez le premier !</p></div>';
    box.dataset.conv = c.id;
    return;
  }
  let html = state.hasOlder.get(c.id) ? '<button class="btn sm older" data-older>Messages précédents</button>' : '';
  let prev = null;
  for (const msg of list) {
    const newDay = !prev || new Date(prev.at).toDateString() !== new Date(msg.at).toDateString();
    if (newDay) html += `<div class="day">${dayLabel(msg.at)}</div>`;
    const cont = prev && !newDay && prev.from === msg.from && new Date(msg.at) - new Date(prev.at) < 5 * 60_000;
    const mine = msg.from === state.me.username;
    const canDelete = mine || state.me.isAdmin;
    const atts = (msg.attachments || []).map((f) => (f.type.startsWith('image/')
      ? `<a href="${fileUrl(f)}" target="_blank" rel="noopener"><img src="${fileUrl(f)}" alt="${esc(f.name)}" loading="lazy"></a>`
      : `<a class="file-chip" href="${fileUrl(f, true)}"><i class="fa-regular fa-file"></i><span>${esc(f.name)}</span><small>${sizeLabel(f.size)}</small></a>`)).join('');
    html += `<div class="msg ${mine ? 'mine' : ''} ${cont ? 'cont' : ''} ${msg.mentions?.includes(state.me.username) ? 'mention-me' : ''}">
      ${mine ? '' : avatar(msg.fromName)}
      ${canDelete ? `<button class="msg-del" type="button" data-del="${esc(msg.id)}" title="Supprimer ce message" aria-label="Supprimer ce message"><i class="fa-regular fa-trash-can"></i></button>` : ''}
      <div class="bubble">${cont ? '' : `<div class="meta">${mine ? '' : `<strong>${esc(msg.fromName)}</strong> · `}${time(msg.at)}</div>`}
        ${msg.context ? `<div class="about"><i class="fa-solid fa-location-dot" aria-hidden="true"></i> ${esc(contextLabel(msg.context))}</div>` : ''}${msg.text ? `<div class="text">${formatText(msg.text)}</div>` : ''}${atts ? `<div class="atts">${atts}</div>` : ''}</div>
    </div>`;
    prev = msg;
  }
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  const switched = box.dataset.conv !== c.id;
  box.innerHTML = html;
  if (atBottom || switched) box.scrollTop = box.scrollHeight;
  box.dataset.conv = c.id;
}

const contextLabel = (c) => [c?.app, c?.section].filter(Boolean).join(' › ');
const PLACEHOLDER = $('#input').placeholder;
function renderContext() {
  $('#feedbackBtn').hidden = !state.page || !state.feedback;
  $('#feedbackPage').textContent = contextLabel(state.page);
  $('#contextBtn').hidden = !state.page || !!state.context;
  $('#contextChip').hidden = !state.context;
  $('#contextChip').innerHTML = state.context
    ? `<i class="fa-solid fa-location-dot" aria-hidden="true"></i><span class="grow">À propos de : <strong>${esc(contextLabel(state.context))}</strong></span><button type="button" data-uncontext aria-label="Ne pas indiquer la page">×</button>` : '';
  $('#input').placeholder = state.context ? 'Ex. : il serait intéressant d’ajouter ici…' : PLACEHOLDER;
}
function attachPage() {
  state.context = state.page;
  renderContext();
  $('#input').focus();
}
async function commentPage() {
  await openConv(state.feedback.conv);
  attachPage();
}

function renderPending() {
  $('#pending').innerHTML = state.pending.map((f, i) => `<span class="file-chip"><i class="fa-solid ${f.uploading ? 'fa-spinner fa-spin' : 'fa-paperclip'}"></i><span>${esc(f.name)}</span><button type="button" data-unpend="${i}" aria-label="Retirer">×</button></span>`).join('');
}

// ── Non-lus, son et notifications ───────────────────────────────────────────
// Pastille de la bulle : messages privés + fils de campagne non lus, et mentions du canal général.
function totals() {
  let unread = 0;
  let mentions = 0;
  for (const c of state.convs.values()) {
    unread += c.kind === 'general' ? c.mentions : c.unread;
    mentions += c.mentions;
  }
  return { unread, mentions };
}
function reportUnread() {
  const t = totals();
  document.title = `${t.unread ? `(${t.unread}) ` : ''}Messagerie · House Store`;
  if (embed && window.parent !== window) window.parent.postMessage({ type: 'hi-chat-unread', ...t }, '*');
}

let audioCtx = null;
function ping() {
  try {
    audioCtx = audioCtx || new AudioContext();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    [[880, 0], [1320, 0.11]].forEach(([freq, delay]) => {
      const o = audioCtx.createOscillator();
      const g = audioCtx.createGain();
      const t0 = audioCtx.currentTime + delay;
      o.frequency.value = freq;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(0.12, t0 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.18);
      o.connect(g).connect(audioCtx.destination);
      o.start(t0);
      o.stop(t0 + 0.2);
    });
  } catch { /* son indisponible */ }
}
const notifSupported = () => typeof Notification !== 'undefined';
function updateNotifBanner() {
  $('#notifBanner').hidden = !notifSupported() || Notification.permission !== 'default';
}
function notify(msg, conv, convTitle) {
  ping();
  if (!notifSupported() || Notification.permission !== 'granted') return;
  const where = conv.kind === 'general' ? '# Général' : convTitle || conv.title;
  const title = conv.kind === 'dm' ? msg.fromName : `${msg.fromName} · ${where}`;
  const body = (msg.context ? `[${contextLabel(msg.context)}] ` : '') + (msg.text || (msg.attachments?.length ? `Pièce jointe : ${msg.attachments.map((f) => f.name).join(', ')}` : ''));
  try {
    const n = new Notification(title, { body: body.slice(0, 180), tag: msg.conv, icon: '/campagnes/logo-house.png' });
    n.onclick = () => {
      window.focus();
      if (embed) window.parent.postMessage({ type: 'hi-chat-show' }, '*');
      openConv(msg.conv);
      n.close();
    };
  } catch { /* notifications bloquées */ }
}
// Messages privés et fils de campagne : toujours. Canal général : seulement si l'on est mentionné.
function shouldNotify(msg, conv) {
  if (msg.from === state.me.username) return false;
  const watching = state.visible && document.visibilityState === 'visible' && state.active === msg.conv;
  if (watching) return false;
  return conv.kind !== 'general' || msg.mentions?.includes(state.me.username);
}

// ── Chargement ───────────────────────────────────────────────────────────────
function sortConvs() {
  const rank = { general: 0, dm: 1, campaign: 2 };
  state.order = [...state.convs.values()].sort((a, b) => rank[a.kind] - rank[b.kind]
    || (a.kind === 'campaign' ? 0 : String(b.last?.at || '').localeCompare(String(a.last?.at || ''))))
    .map((c) => c.id);
}
async function bootstrap() {
  const json = await api('/bootstrap');
  state.me = json.me;
  state.members = json.members;
  state.feedback = json.feedback || null;
  renderContext();
  state.convs = new Map(json.conversations.map((c) => [c.id, c]));
  sortConvs();
  $('#meName').textContent = state.me.displayName;
  $('#adminBtn').hidden = !state.me.isAdmin;
}

async function openConv(id, { focus = true } = {}) {
  closeAdmin();
  if (!state.convs.has(id)) id = 'general';
  if (id !== state.active) state.context = null;
  renderContext();
  state.active = id;
  local.set(LAST_KEY, id);
  $('#app').classList.add('in-thread');
  renderList();
  if (!state.messages.has(id)) {
    $('#messages').innerHTML = '<div class="empty">Chargement…</div>';
    try {
      const { messages } = await api(`/messages?conv=${encodeURIComponent(id)}&limit=50`);
      state.messages.set(id, messages);
      state.hasOlder.set(id, messages.length === 50);
    } catch (e) {
      if (e instanceof AuthError) return showLogin();
      $('#messages').innerHTML = `<div class="empty error">${esc(e.message)}</div>`;
      return;
    }
  }
  if (state.active !== id) return;
  renderThread();
  markRead();
  if (focus && state.visible) $('#input').focus();
}
async function loadOlder() {
  const id = state.active;
  const list = state.messages.get(id) || [];
  if (!list.length) return;
  const box = $('#messages');
  const fromBottom = box.scrollHeight - box.scrollTop;
  const { messages } = await api(`/messages?conv=${encodeURIComponent(id)}&limit=50&before=${encodeURIComponent(list[0].at)}`);
  state.messages.set(id, [...messages, ...list]);
  state.hasOlder.set(id, messages.length === 50);
  renderThread();
  box.scrollTop = box.scrollHeight - fromBottom;
}
let readTimer = null;
function markRead() {
  const c = state.convs.get(state.active);
  if (!c || !state.visible || document.visibilityState !== 'visible' || (!c.unread && !c.mentions)) return;
  c.unread = 0;
  c.mentions = 0;
  renderList();
  clearTimeout(readTimer);
  readTimer = setTimeout(() => api('/read', { method: 'POST', body: { conv: c.id } }).catch(() => {}), 300);
}

// ── Temps réel ───────────────────────────────────────────────────────────────
function connect() {
  state.stream?.close();
  const es = new EventSource(`${API}/stream`);
  state.stream = es;
  es.onopen = () => { $('#connState').textContent = 'En ligne'; };
  es.onerror = () => {
    $('#connState').textContent = 'Reconnexion…';
    // Session expirée : le flux échoue en boucle ; on vérifie et on affiche la connexion.
    api('/bootstrap').catch((e) => { if (e instanceof AuthError) { es.close(); showLogin(); } });
  };
  es.addEventListener('message', (ev) => {
    const { message: msg, convTitle } = JSON.parse(ev.data);
    const conv = state.convs.get(msg.conv);
    if (!conv) { bootstrap().then(renderList).catch(() => {}); return; }
    const list = state.messages.get(msg.conv);
    if (list && !list.some((m) => m.id === msg.id)) list.push(msg);
    conv.last = { at: msg.at, fromName: msg.fromName, text: msg.text || 'Pièce jointe' };
    if (msg.from !== state.me.username) {
      conv.unread += 1;
      if (msg.mentions?.includes(state.me.username)) conv.mentions += 1;
      if (shouldNotify(msg, conv)) notify(msg, conv, convTitle);
    }
    sortConvs();
    if (msg.conv === state.active) { renderThread(); markRead(); }
    renderList();
  });
  es.addEventListener('delete', (ev) => {
    const { conv, ids } = JSON.parse(ev.data);
    dropMessages(conv, ids || []);
  });
  es.addEventListener('read', (ev) => {
    const c = state.convs.get(JSON.parse(ev.data).conv);
    if (c) { c.unread = 0; c.mentions = 0; renderList(); }
  });
  es.addEventListener('presence', (ev) => {
    const { username, online } = JSON.parse(ev.data);
    const m = state.members.find((x) => x.username === username);
    if (!m) return;
    m.online = online;
    renderList();
    if (state.convs.get(state.active)?.with === username) renderThread();
  });
}

// ── Envoi ────────────────────────────────────────────────────────────────────
async function send() {
  const input = $('#input');
  const text = input.value.trim();
  if (state.pending.some((f) => f.uploading)) return;
  const attachments = state.pending.map((f) => ({ id: f.id }));
  if (!text && !attachments.length) return;
  $('#sendBtn').disabled = true;
  try {
    const { message } = await api('/messages', { method: 'POST', body: { conv: state.active, text, attachments, context: state.context } });
    const list = state.messages.get(state.active) || [];
    if (!list.some((m) => m.id === message.id)) list.push(message);
    state.messages.set(state.active, list);
    state.convs.get(state.active).last = { at: message.at, fromName: message.fromName, text: message.text || 'Pièce jointe' };
    input.value = '';
    autosize();
    state.pending = [];
    state.context = null;
    renderContext();
    renderPending();
    sortConvs();
    renderThread();
    renderList();
    $('#messages').scrollTop = $('#messages').scrollHeight;
  } catch (e) {
    if (e instanceof AuthError) return showLogin();
    alert(e.message);
  } finally {
    $('#sendBtn').disabled = false;
    input.focus();
  }
}
async function addFiles(files) {
  for (const file of files) {
    const entry = { name: file.name || 'image.png', uploading: true };
    state.pending.push(entry);
    renderPending();
    try {
      const { file: saved } = await api(`/files?conv=${encodeURIComponent(state.active)}`, {
        method: 'POST', raw: file, headers: { 'X-Filename': encodeURIComponent(entry.name), 'Content-Type': 'application/octet-stream' },
      });
      Object.assign(entry, saved, { uploading: false });
    } catch (e) {
      state.pending = state.pending.filter((f) => f !== entry);
      alert(`${entry.name} : ${e.message}`);
    }
    renderPending();
  }
}

// ── Suppression ──────────────────────────────────────────────────────────────
// Retire des messages de l'affichage (suppression locale ou annoncée par le serveur) et rafraîchit les aperçus.
function dropMessages(conv, ids) {
  const list = state.messages.get(conv);
  if (list) state.messages.set(conv, list.filter((m) => !ids.includes(m.id)));
  if (conv === state.active && !state.adminOpen) renderThread();
  bootstrap().then(renderList).catch(() => {});
  if (state.adminOpen) loadAdmin();
}
async function deleteMessage(id) {
  const conv = state.active;
  const msg = (state.messages.get(conv) || []).find((m) => m.id === id);
  if (!msg) return;
  const other = msg.from !== state.me.username;
  const preview = (msg.text || 'Pièce jointe').slice(0, 80);
  if (!confirm(`${other ? `Supprimer le message de ${msg.fromName} ?` : 'Supprimer ce message ?'}\n\n« ${preview} »\n\nIl disparaîtra pour tout le monde, pièces jointes comprises.`)) return;
  try {
    await api(`/messages/${encodeURIComponent(id)}?conv=${encodeURIComponent(conv)}`, { method: 'DELETE' });
    dropMessages(conv, [id]);
  } catch (e) {
    if (e instanceof AuthError) return showLogin();
    alert(e.message);
  }
}

// ── Administration (administrateurs) ─────────────────────────────────────────
const KIND_LABEL = { general: 'Canal', dm: 'Message privé', campaign: 'Campagne' };
const dateTime = (iso) => (iso ? new Date(iso).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');
function openAdmin() {
  state.adminOpen = true;
  state.active = '';
  $('#app').classList.add('in-thread', 'admin-mode');
  renderList();
  $('#threadTitle').textContent = 'Administration de la messagerie';
  $('#threadSub').textContent = 'Conversations, suppression et purge';
  loadAdmin();
}
function closeAdmin() {
  state.adminOpen = false;
  $('#app').classList.remove('admin-mode');
}
async function loadAdmin() {
  const box = $('#messages');
  box.dataset.conv = '';
  if (!box.querySelector('.admin')) box.innerHTML = '<div class="empty">Chargement…</div>';
  let data;
  try { data = await api('/admin/overview'); } catch (e) {
    if (e instanceof AuthError) return showLogin();
    box.innerHTML = `<div class="empty error">${esc(e.message)}</div>`;
    return;
  }
  if (!state.adminOpen) return;
  const rows = data.conversations.map((c) => `<tr>
      <td><span class="kind kind-${c.kind}">${KIND_LABEL[c.kind] || c.kind}</span></td>
      <td class="t">${c.kind === 'dm' ? esc(c.title) : `<button class="link" type="button" data-admin-open="${esc(c.id)}">${esc(c.title)}</button>`}</td>
      <td class="n">${c.count}</td><td class="n">${c.files}</td>
      <td class="nowrap">${dateTime(c.last)}</td>
      <td><button class="btn sm danger" type="button" data-admin-clear="${esc(c.id)}" data-title="${esc(c.title)}" data-count="${c.count}">Vider</button></td>
    </tr>`).join('');
  box.innerHTML = `<div class="admin">
    <div class="admin-cards">
      <div class="card"><strong>${data.totals.messages.toLocaleString('fr-FR')}</strong><span>messages</span></div>
      <div class="card"><strong>${data.totals.files.toLocaleString('fr-FR')}</strong><span>pièces jointes</span></div>
      <div class="card"><strong>${data.members.length}</strong><span>comptes · ${data.members.filter((m) => m.online).length} en ligne</span></div>
    </div>
    <h3>Conversations</h3>
    <p class="muted small">Le contenu des messages privés n’est pas affiché ici ; vous pouvez seulement les vider. Ouvrez le canal Général ou une campagne pour supprimer un message précis (icône corbeille au survol).</p>
    ${rows ? `<div class="table-wrap"><table class="admin-table"><thead><tr><th>Type</th><th>Conversation</th><th class="n">Messages</th><th class="n">Fichiers</th><th>Dernier message</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>` : '<p class="muted">Aucun message enregistré.</p>'}
    <h3>Purge</h3>
    <form class="purge" id="purgeForm">
      <label>Supprimer tous les messages de plus de <input type="number" id="purgeDays" min="1" max="3650" value="180" required> jours</label>
      <button class="btn sm danger" type="submit">Purger</button>
    </form>
    <h3>Comptes ayant la messagerie</h3>
    <p class="members">${data.members.map((m) => `<span class="member">${avatar(m.displayName)}<span>${esc(m.displayName)}<small class="muted"> @${esc(m.username)}</small></span><span class="dot-inline ${m.online ? 'on' : ''}"></span></span>`).join('')}</p>
  </div>`;
}
async function adminClear(btn) {
  const { adminClear: conv, title, count } = btn.dataset;
  if (!confirm(`Vider « ${title} » ?\n\n${count} message(s) et leurs pièces jointes seront supprimés définitivement, pour tout le monde.`)) return;
  try {
    const { removed } = await api('/admin/clear', { method: 'POST', body: { conv } });
    state.messages.delete(conv);
    alert(`${removed} message(s) supprimé(s).`);
    bootstrap().then(renderList).catch(() => {});
    loadAdmin();
  } catch (e) { alert(e.message); }
}
async function adminPurge(days) {
  if (!confirm(`Supprimer définitivement tous les messages de plus de ${days} jours, dans toutes les conversations (messages privés compris) ?`)) return;
  try {
    const { removed } = await api('/admin/purge', { method: 'POST', body: { days } });
    state.messages.clear();
    alert(`${removed} message(s) supprimé(s).`);
    bootstrap().then(renderList).catch(() => {});
    loadAdmin();
  } catch (e) { alert(e.message); }
}

// ── Mentions @ ───────────────────────────────────────────────────────────────
function mentionQuery() {
  const input = $('#input');
  const before = input.value.slice(0, input.selectionStart);
  const m = before.match(/(^|\s)@([\w.-]*)$/);
  return m ? { q: fold(m[2]), start: before.length - m[2].length - 1 } : null;
}
function updateMentionBox() {
  const mq = mentionQuery();
  const box = $('#mentionBox');
  const options = mq ? [{ username: 'tous', displayName: 'Tout le monde' }, ...state.members.filter((m) => m.username !== state.me.username)]
    .filter((m) => fold(m.username).startsWith(mq.q) || fold(m.displayName).split(/\s+/).some((p) => p.startsWith(mq.q))) : [];
  if (!options.length) { box.hidden = true; state.mention = null; return; }
  state.mention = { ...mq, options, sel: Math.min(state.mention?.sel || 0, options.length - 1) };
  box.innerHTML = options.map((m, i) => `<button type="button" class="${i === state.mention.sel ? 'sel' : ''}" data-mention="${i}">${avatar(m.displayName)}<span><strong>${esc(m.displayName)}</strong> <span class="muted small">@${esc(m.username)}</span></span></button>`).join('');
  box.hidden = false;
}
function pickMention(i) {
  const { start, options } = state.mention;
  const input = $('#input');
  const tag = `@${options[i].username} `;
  input.value = input.value.slice(0, start) + tag + input.value.slice(input.selectionStart);
  const pos = start + tag.length;
  input.setSelectionRange(pos, pos);
  $('#mentionBox').hidden = true;
  state.mention = null;
  input.focus();
}
function autosize() {
  const t = $('#input');
  t.style.height = 'auto';
  t.style.height = `${Math.min(t.scrollHeight, 140)}px`;
}

// ── Connexion ────────────────────────────────────────────────────────────────
function showLogin() {
  state.stream?.close();
  $('#app').hidden = true;
  $('#login').hidden = false;
  if (embed) window.parent.postMessage({ type: 'hi-chat-unread', unread: 0, mentions: 0 }, '*');
}
$('#loginForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  $('#lgError').textContent = '';
  try {
    const post = (url) => fetch(url, {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: $('#lgUser').value, password: $('#lgPass').value }),
    }).then(async (r) => ({ r, json: await r.json().catch(() => ({})) }));
    // Compte House Insight d'abord ; compte Windows (ex. administrateur) : connexion Windows.
    let { r, json } = await post('/api/campaigns/auth/login');
    if (r.status === 404 && json?.code === 'NOT_LOCAL_ACCOUNT') ({ r, json } = await post('/api/system/auth/login'));
    if (!r.ok || json?.ok === false) throw new Error(json.error || json.message || 'Connexion refusée.');
    $('#lgPass').value = '';
    await start();
  } catch (e) { $('#lgError').textContent = e.message; }
});

// ── Événements ───────────────────────────────────────────────────────────────
document.addEventListener('click', (ev) => {
  if (audioCtx?.state === 'suspended') audioCtx.resume();
  const conv = ev.target.closest('.conv[data-conv]');
  if (conv) { openConv(conv.dataset.conv); return; }
  if (ev.target.closest('[data-older]')) { loadOlder(); return; }
  const un = ev.target.closest('[data-unpend]');
  if (un) { state.pending.splice(Number(un.dataset.unpend), 1); renderPending(); return; }
  if (ev.target.closest('[data-uncontext]')) { state.context = null; renderContext(); $('#input').focus(); return; }
  const men = ev.target.closest('[data-mention]');
  if (men) { pickMention(Number(men.dataset.mention)); return; }
  const del = ev.target.closest('[data-del]');
  if (del) { deleteMessage(del.dataset.del); return; }
  const aopen = ev.target.closest('[data-admin-open]');
  if (aopen) { openConv(aopen.dataset.adminOpen); return; }
  const aclear = ev.target.closest('[data-admin-clear]');
  if (aclear) adminClear(aclear);
});
document.addEventListener('submit', (ev) => {
  if (ev.target.id !== 'purgeForm') return;
  ev.preventDefault();
  adminPurge(Math.floor(Number($('#purgeDays').value)));
});
$('#adminBtn').addEventListener('click', openAdmin);
$('#backBtn').addEventListener('click', () => { closeAdmin(); $('#app').classList.remove('in-thread'); state.active = ''; renderList(); });
$('#sendBtn').addEventListener('click', send);
$('#feedbackBtn').addEventListener('click', commentPage);
$('#contextBtn').addEventListener('click', attachPage);
$('#enableNotif').addEventListener('click', async () => {
  try { await Notification.requestPermission(); } catch { /* refusé */ }
  updateNotifBanner();
  if (Notification.permission === 'granted') {
    try { new Notification('Notifications activées', { body: 'Vous serez prévenu des nouveaux messages.', icon: '/campagnes/logo-house.png' }); } catch { /* ignoré */ }
  }
});
const inputEl = $('#input');
inputEl.addEventListener('input', () => { autosize(); updateMentionBox(); });
inputEl.addEventListener('click', updateMentionBox);
inputEl.addEventListener('keydown', (ev) => {
  if (state.mention && !$('#mentionBox').hidden) {
    const n = state.mention.options.length;
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      state.mention.sel = (state.mention.sel + (ev.key === 'ArrowDown' ? 1 : n - 1)) % n;
      updateMentionBox();
      return;
    }
    if (ev.key === 'Enter' || ev.key === 'Tab') { ev.preventDefault(); pickMention(state.mention.sel); return; }
    if (ev.key === 'Escape') { ev.stopPropagation(); $('#mentionBox').hidden = true; state.mention = null; return; }
  }
  if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); send(); }
});
inputEl.addEventListener('paste', (ev) => {
  const files = [...(ev.clipboardData?.files || [])];
  if (files.length) { ev.preventDefault(); addFiles(files); }
});
$('#fileInput').addEventListener('change', (ev) => { addFiles([...ev.target.files]); ev.target.value = ''; });
const threadEl = $('#thread');
threadEl.addEventListener('dragover', (ev) => { if (ev.dataTransfer?.types?.includes('Files')) { ev.preventDefault(); $('#dropHint').hidden = false; } });
threadEl.addEventListener('dragleave', (ev) => { if (!threadEl.contains(ev.relatedTarget)) $('#dropHint').hidden = true; });
threadEl.addEventListener('drop', (ev) => { ev.preventDefault(); $('#dropHint').hidden = true; addFiles([...(ev.dataTransfer?.files || [])]); });

// Page parente (bulle) : visibilité du panneau et ouverture d'une conversation précise.
if (embed && window.parent !== window) {
  window.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && !ev.defaultPrevented) {
      window.parent.postMessage({ type: 'hi-chat-close' }, '*');
    }
  });
}

window.addEventListener('message', (ev) => {
  if (ev.source !== window.parent || ev.source === window) return;
  const data = ev.data || {};
  if (data.type === 'hi-chat-visible') {
    state.visible = !!data.visible;
    if (state.visible) { markRead(); if (state.active) $('#input').focus(); }
  } else if (data.type === 'hi-chat-context') {
    state.page = data.context?.app ? data.context : null;
    renderContext();
  } else if (data.type === 'hi-chat-open' && data.conv && state.me) {
    openConv(data.conv);
  }
});
document.addEventListener('visibilitychange', () => {
  if (!embed) state.visible = document.visibilityState === 'visible';
  markRead();
});

async function start() {
  try {
    await bootstrap();
  } catch (e) {
    if (e instanceof AuthError) { showLogin(); return; }
    document.body.insertAdjacentHTML('beforeend', `<p class="error" style="padding:16px">${esc(e.message)}</p>`);
    return;
  }
  $('#login').hidden = true;
  $('#app').hidden = false;
  if (embed) document.body.classList.add('embed');
  updateNotifBanner();
  renderList();
  connect();
  // En bulle on s'ouvre sur la liste (sauf conversation demandée) ; en pleine page, sur la dernière conversation.
  const wanted = params.get('conv');
  if (wanted || !embed) await openConv(wanted || local.get(LAST_KEY) || 'general', { focus: !!wanted });
}
start();
