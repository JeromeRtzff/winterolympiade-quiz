// Firebase Realtime Database über die REST-Schnittstelle, ohne SDK.
// Live-Updates kommen per Server-Sent Events; klappt das im Netz nicht, fragt die Seite regelmäßig nach.

export function normalizeDb(input) {
  if (!input) return '';
  let s = String(input).trim();
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  try {
    const u = new URL(s);
    const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
    const firebase = /\.firebasedatabase\.app$/i.test(u.hostname) || /\.firebaseio\.com$/i.test(u.hostname);
    if (!(local || firebase)) return '';
    if (u.protocol !== 'https:' && !local) return '';
    return u.origin;
  } catch {
    return '';
  }
}

function splitPath(p) {
  return String(p || '').split('/').filter(Boolean);
}

function setIn(root, parts, data) {
  if (parts.length === 0) return data === undefined ? null : data;
  const base = root && typeof root === 'object' ? Object.assign({}, root) : {};
  const [k, ...rest] = parts;
  const child = setIn(base[k], rest, data);
  if (child === null || child === undefined) delete base[k];
  else base[k] = child;
  return Object.keys(base).length ? base : null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class DB {
  constructor(base) {
    this.base = base;
  }

  url(path) {
    return `${this.base}/${path}.json`;
  }

  async req(method, path, body, tries = 3) {
    let lastErr;
    for (let i = 0; i < tries; i++) {
      try {
        const opt = { method, cache: 'no-store' };
        if (body !== undefined) {
          opt.body = JSON.stringify(body);
          opt.headers = { 'Content-Type': 'application/json' };
        }
        const r = await fetch(this.url(path), opt);
        if (r.status === 401 || r.status === 403) {
          const err = new Error('Kein Zugriff auf die Datenbank (Regeln prüfen).');
          err.fatal = true;
          throw err;
        }
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return await r.json();
      } catch (e) {
        lastErr = e;
        if (e.fatal) break;
        if (i < tries - 1) await sleep(400 * (i + 1));
      }
    }
    throw lastErr;
  }

  get(path) { return this.req('GET', path); }
  set(path, value) { return this.req('PUT', path, value); }
  update(path, value) { return this.req('PATCH', path, value); }
  remove(path) { return this.req('DELETE', path); }

  // Ruft cb(value) bei jeder Änderung unter path auf. Gibt eine Stopp-Funktion zurück.
  watch(path, cb, onStatus) {
    let value = null;
    let last;
    let stopped = false;
    let es = null;
    let polling = false;
    let pollTimer = null;
    let inflight = false;
    let lastEvent = Date.now();
    let firstTimer = null;

    const status = (s) => { if (onStatus) onStatus(s); };
    const emit = (v) => {
      value = v === undefined ? null : v;
      const s = JSON.stringify(value);
      if (s !== last) {
        last = s;
        try { cb(value); } catch (err) { console.error(err); }
      }
    };

    const pollOnce = async () => {
      if (inflight || stopped) return;
      inflight = true;
      try {
        emit(await this.req('GET', path, undefined, 1));
        status('ok');
      } catch {
        status('offline');
      } finally {
        inflight = false;
      }
    };

    const startPolling = () => {
      if (polling || stopped) return;
      polling = true;
      clearTimeout(firstTimer);
      if (es) { es.close(); es = null; }
      status('polling');
      pollOnce();
      pollTimer = setInterval(pollOnce, 1500);
    };

    const openStream = () => {
      if (stopped || polling) return;
      try {
        es = new EventSource(this.url(path));
      } catch {
        startPolling();
        return;
      }
      let gotFirst = false;
      clearTimeout(firstTimer);
      firstTimer = setTimeout(() => { if (!gotFirst) startPolling(); }, 7000);
      es.addEventListener('put', (e) => {
        lastEvent = Date.now();
        gotFirst = true;
        clearTimeout(firstTimer);
        status('ok');
        const m = JSON.parse(e.data);
        emit(setIn(value, splitPath(m.path), m.data));
      });
      es.addEventListener('patch', (e) => {
        lastEvent = Date.now();
        const m = JSON.parse(e.data);
        let v = value;
        for (const [k, d] of Object.entries(m.data || {})) v = setIn(v, [...splitPath(m.path), ...splitPath(k)], d);
        emit(v);
      });
      es.addEventListener('keep-alive', () => { lastEvent = Date.now(); });
      es.addEventListener('cancel', () => startPolling());
      es.onerror = () => {
        status('reconnecting');
        if (es && es.readyState === EventSource.CLOSED) startPolling();
      };
    };

    if (typeof EventSource === 'function') openStream();
    else startPolling();

    // Wachhund: Ist der Strom lange still, wird er neu geöffnet.
    const dog = setInterval(() => {
      if (stopped || polling || !es) return;
      if (Date.now() - lastEvent > 70000) {
        es.close();
        es = null;
        lastEvent = Date.now();
        openStream();
      }
    }, 10000);

    return () => {
      stopped = true;
      clearTimeout(firstTimer);
      clearInterval(pollTimer);
      clearInterval(dog);
      if (es) es.close();
    };
  }
}
