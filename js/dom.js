// Kleine DOM-Helfer. Texte werden immer als Textknoten gesetzt, nie als HTML.
export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

export function mount(root, ...nodes) {
  root.replaceChildren(...nodes.flat(Infinity).filter(Boolean));
}

export function svg(markup) {
  // Nur für feste, im Code stehende Icons (nie für Daten aus der Datenbank).
  const t = document.createElement('template');
  t.innerHTML = markup.trim();
  return t.content.firstElementChild;
}

export const LETTERS = ['A', 'B', 'C', 'D'];
export const OPT_CLASS = ['opt-a', 'opt-b', 'opt-c', 'opt-d'];

export function fmt(n) {
  return new Intl.NumberFormat('de-DE').format(n);
}

export const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) {
    try { if (v === null || v === undefined) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* privates Fenster */ }
  },
};

export const ICONS = {
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5L20 7"/></svg>',
  snow: '<svg viewBox="0 0 24 24" fill="none" stroke="#F7C948" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2v20M4.9 6.1l14.2 11.8M4.9 17.9L19.1 6.1"/><path d="M9.5 3.5L12 6l2.5-2.5M9.5 20.5L12 18l2.5 2.5M3 9.2l3.4.9-1 3.3M21 14.8l-3.4-.9 1-3.3M3.6 15.7l3.3-1-.9-3.4M20.4 8.3l-3.3 1 .9 3.4"/></svg>',
  crown: '<svg viewBox="0 0 44 28" aria-hidden="true"><path d="M3 21 L6 7 L15 14 L22 4 L29 14 L38 7 L41 21 Z" fill="#F7C948" stroke="#8A5E12" stroke-width="1.2" stroke-linejoin="round"/><rect x="3" y="21" width="38" height="5.5" rx="1.5" fill="#F7C948" stroke="#8A5E12" stroke-width="1.2"/><circle cx="22" cy="16.5" r="2.4" fill="#F00020"/></svg>',
};
