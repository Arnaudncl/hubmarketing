import { icon } from './vendor/icons.js';
const names = {
  'fa-bell':'bell-ring', 'fa-user-check':'user-check', 'fa-bag-shopping':'shopping-bag',
  'fa-boxes-stacked':'boxes', 'fa-clipboard-check':'clipboard-check', 'fa-file-circle-check':'file-check-2',
  'fa-shield-halved':'shield-check', 'fa-right-from-bracket':'log-in', 'fa-magnifying-glass':'search',
  'fa-barcode':'qr-code', 'fa-cart-plus':'shopping-bag', 'fa-trash':'trash-2', 'fa-trash-can':'trash-2',
  'fa-tag':'tag', 'fa-tags':'tag', 'fa-print':'printer', 'fa-clock-rotate-left':'history',
  'fa-triangle-exclamation':'alert-triangle', 'fa-circle-exclamation':'alert-triangle',
  'fa-circle-check':'check-circle-2', 'fa-spinner':'history', 'fa-folder-open':'file-text',
  'fa-box-open':'boxes', 'fa-paper-plane':'send', 'fa-arrow-left':'chevron-down', 'fa-xmark':'x',
  'fa-lock':'shield-alert', 'fa-plus':'file-plus-2', 'fa-grip':'boxes', 'fa-check':'check', 'fa-ellipsis':'ellipsis',
  // Tuiles du portail (sélecteur d'outils)
  'fa-bullhorn':'megaphone', 'fa-scale-balanced':'shield-check', 'fa-chart-pie':'chart-pie', 'fa-truck-ramp-box':'truck',
};
function replaceIcons() {
  for (const el of document.querySelectorAll('i[class*="fa-"]')) {
    const match = [...el.classList].find(c => names[c]);
    const spinning = el.classList.contains('fa-spin');
    for (const c of [...el.classList]) if (c.startsWith('fa-')) el.classList.remove(c);
    el.classList.add('reference-glyph');
    if (spinning) el.classList.add('reference-spin');
    el.innerHTML = icon(names[match] || 'file-text');
  }
}
replaceIcons();
new MutationObserver(replaceIcons).observe(document.body, { childList: true, subtree: true });
export function animateView(view) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  view.animate([{ opacity: .35, transform: 'translateY(6px)' }, { opacity: 1, transform: 'translateY(0)' }], { duration: 180, easing: 'ease-out' });
}
