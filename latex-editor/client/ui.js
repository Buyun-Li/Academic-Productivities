// Small helpers: API calls, DOM building, dialogs, toasts.

export async function api(method, url, body) {
  const opts = { method, headers: { 'X-Folio': '1' } };
  if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(url, opts);
  const isJson = (res.headers.get('content-type') || '').includes('json');
  const data = isJson ? await res.json() : await res.text();
  if (!res.ok) throw new Error((data && data.error) || `Request failed (${res.status})`);
  return data;
}
export const get = (url) => api('GET', url);
export const post = (url, body = {}) => api('POST', url, body);
export const put = (url, body = {}) => api('PUT', url, body);
export const del = (url) => api('DELETE', url);

export const enc = encodeURIComponent;

/** h('div.cls#id', { onclick, title, ... }, children...) */
export function h(tag, props, ...children) {
  const m = tag.match(/^([a-z0-9]+)?((?:[.#][\w-]+)*)$/i);
  const el = document.createElement(m[1] || 'div');
  for (const part of (m[2] || '').match(/[.#][\w-]+/g) || []) {
    if (part[0] === '.') el.classList.add(part.slice(1));
    else el.id = part.slice(1);
  }
  if (props && (typeof props !== 'object' || props instanceof Node || Array.isArray(props))) {
    children.unshift(props);
    props = null;
  }
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'value') el.value = v;
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  const add = (c) => {
    if (c === null || c === undefined || c === false) return;
    if (Array.isArray(c)) c.forEach(add);
    else el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  };
  children.forEach(add);
  return el;
}

export function toast(message, kind = 'info', ms = 4500) {
  const el = h(`div.toast.${kind}`, message);
  document.getElementById('toasts').append(el);
  setTimeout(() => el.remove(), ms);
  return el;
}

/**
 * Open a modal dialog. `build(close)` returns { body, footer } nodes.
 * Returns a promise resolved with the value passed to close().
 */
export function dialog(title, build, { wide = false } = {}) {
  return new Promise((resolve) => {
    let overlay;
    const close = (value) => {
      overlay.remove();
      document.removeEventListener('keydown', onKey, true);
      resolve(value);
    };
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(undefined); } };
    const { body, footer } = build(close);
    overlay = h('div.overlay', { onmousedown: (e) => { if (e.target === overlay) close(undefined); } },
      h(`div.dialog${wide ? '.wide' : ''}`, { role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
        h('header', h('h2', title), h('button.btn.ghost.icon', { title: 'Close', onclick: () => close(undefined) }, '✕')),
        h('div.body', body),
        footer ? h('footer', footer) : null));
    document.body.append(overlay);
    document.addEventListener('keydown', onKey, true);
    const focusable = overlay.querySelector('textarea, input, select, .btn.primary');
    if (focusable) setTimeout(() => focusable.focus(), 30);
  });
}

export function prompt(title, label, initial = '', { placeholder = '', okLabel = 'OK', hint } = {}) {
  return dialog(title, (close) => {
    const input = h('input', { type: 'text', value: initial, placeholder, onkeydown: (e) => { if (e.key === 'Enter') close(input.value.trim()); } });
    return {
      body: h('label.field', label, input, hint ? h('span.hint', hint) : null),
      footer: [h('button.btn', { onclick: () => close(undefined) }, 'Cancel'), h('button.btn.primary', { onclick: () => close(input.value.trim()) }, okLabel)],
    };
  });
}

export function confirm(title, message, okLabel = 'OK', danger = false) {
  return dialog(title, (close) => ({
    body: h('p', { style: { margin: 0 } }, message),
    footer: [h('button.btn', { onclick: () => close(false) }, 'Cancel'), h(`button.btn.primary${danger ? '.danger' : ''}`, { onclick: () => close(true) }, okLabel)],
  }));
}

export function debounce(fn, ms) {
  let t;
  const d = (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
  d.cancel = () => clearTimeout(t);
  return d;
}

export function timeAgo(date) {
  const s = (Date.now() - new Date(date).getTime()) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)} d ago`;
  return new Date(date).toLocaleDateString();
}

/** Word-level diff for the rewrite preview: returns [{ type: 'same'|'del'|'ins', text }]. */
export function wordDiff(a, b) {
  const A = a.match(/\s+|[^\s]+/g) || [];
  const B = b.match(/\s+|[^\s]+/g) || [];
  if (A.length * B.length > 6e6) return [{ type: 'del', text: a }, { type: 'ins', text: b }];
  const n = A.length; const m = B.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
    dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  }
  const out = [];
  const push = (type, text) => { const last = out[out.length - 1]; if (last && last.type === type) last.text += text; else out.push({ type, text }); };
  let i = 0; let j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) { push('same', A[i]); i++; j++; } else if (dp[i + 1][j] >= dp[i][j + 1]) { push('del', A[i]); i++; } else { push('ins', B[j]); j++; }
  }
  while (i < n) push('del', A[i++]);
  while (j < m) push('ins', B[j++]);
  return out;
}

export function renderDiff(parts) {
  return parts.map((p) => (p.type === 'same' ? document.createTextNode(p.text) : h(p.type === 'del' ? 'del' : 'ins', p.text)));
}
