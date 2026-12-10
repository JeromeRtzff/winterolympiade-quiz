import { DATABASE_URL } from './config.js';
import { DB, normalizeDb } from './fb.js';
import { h, mount, svg, LETTERS, OPT_CLASS, fmt, store, ICONS } from './dom.js';

const app = document.getElementById('app');
const params = new URLSearchParams(location.search);
const dbParam = params.get('db');
const dbUrl = normalizeDb(dbParam) || normalizeDb(DATABASE_URL);
const db = dbUrl ? new DB(dbUrl) : null;

const cleanCode = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
let gameId = cleanCode(params.get('g'));
let pid = gameId ? store.get(`wq.pid.${gameId}`) : null;
let name = store.get('wq.name') || '';
let state = null;
let score = null;
let joined = false;
let ended = false;
let editing = false;
let busy = false;
let error = '';
let mine = {};
const seen = {};
let stopState = null;
let stopScore = null;
let tick = null;

function loadMine() {
  try { return JSON.parse(store.get(`wq.ans.${gameId}`) || '{}') || {}; } catch { return {}; }
}
function saveMine() {
  store.set(`wq.ans.${gameId}`, JSON.stringify(mine));
}
function newId() {
  const a = new Uint32Array(3);
  crypto.getRandomValues(a);
  return 'p' + Array.from(a, (n) => n.toString(36)).join('');
}

function toast(text) {
  let el = document.getElementById('toast');
  if (!el) {
    el = h('div', { id: 'toast', role: 'status', style: 'position:fixed;left:50%;bottom:20px;transform:translateX(-50%);padding:12px 18px;border-radius:14px;background:#2A1B40;border:1px solid rgba(231,218,249,.3);font-weight:700;z-index:10;width:max-content;max-width:90vw;text-align:center' });
    document.body.append(el);
  }
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { el.hidden = true; }, 4000);
}

// ------------------------------------------------------------------ Beitreten
async function join(nameValue, codeValue) {
  const n = String(nameValue || '').trim().replace(/\s+/g, ' ').slice(0, 40);
  const code = cleanCode(codeValue || gameId);
  if (!n) { error = 'Bitte gib deinen Namen ein.'; render(); return; }
  if (!code) { error = 'Bitte gib den Code von der Leinwand ein.'; render(); return; }
  busy = true;
  error = '';
  render();
  try {
    const st = await db.get(`games/${code}/state`);
    if (!st) {
      error = 'Dieses Spiel gibt es nicht. Stimmt der Code?';
      return;
    }
    if (code !== gameId) {
      gameId = code;
      pid = store.get(`wq.pid.${code}`);
    }
    if (!pid) pid = newId();
    await db.set(`games/${code}/players/${pid}`, { name: n, joinedAt: Date.now() });
    store.set(`wq.pid.${code}`, pid);
    store.set('wq.name', n);
    name = n;
    const q = new URLSearchParams({ g: code });
    if (dbParam) q.set('db', dbParam);
    history.replaceState(null, '', `?${q.toString()}`);
    mine = loadMine();
    editing = false;
    if (!joined) start();
    joined = true;
  } catch (e) {
    error = e && e.fatal ? e.message : 'Keine Verbindung. Bist du online?';
  } finally {
    busy = false;
    render();
  }
}

function start() {
  if (stopState) stopState();
  if (stopScore) stopScore();
  stopState = db.watch(`games/${gameId}/state`, (v) => {
    if (v === null && state !== null) ended = true;
    state = v;
    if (state && state.phase !== 'lobby') editing = false;
    if (state && (state.phase === 'question' || state.phase === 'estimate') && !seen[state.qid]) seen[state.qid] = Date.now();
    render();
  });
  stopScore = db.watch(`games/${gameId}/scores/${pid}`, (v) => {
    score = v;
    const el = document.getElementById('my-score');
    if (el) el.textContent = scoreText();
  });
  clearInterval(tick);
  tick = setInterval(updateTimer, 250);
}

async function tryRejoin() {
  if (!db || !gameId || !pid) { render(); return; }
  try {
    const me = await db.get(`games/${gameId}/players/${pid}`);
    if (me && me.name) {
      name = me.name;
      mine = loadMine();
      joined = true;
      start();
    }
  } catch { /* dann eben neu beitreten */ }
  render();
}

// ------------------------------------------------------------------ Antworten
async function answer(i) {
  if (!state || state.phase !== 'question') return;
  const qid = state.qid;
  if (mine[qid]) return;
  mine[qid] = { choice: i };
  saveMine();
  render();
  try {
    await db.set(`games/${gameId}/answers/${qid}/${pid}`, { choice: i });
  } catch {
    delete mine[qid];
    saveMine();
    toast('Deine Antwort ist nicht angekommen. Bitte nochmal tippen.');
    render();
  }
}

async function sendEstimate(raw) {
  if (!state || state.phase !== 'estimate') return;
  const qid = state.qid;
  const v = Number(String(raw || '').replace(/\./g, '').replace(',', '.').trim());
  if (!String(raw || '').trim() || !Number.isFinite(v) || v < 0) {
    toast('Bitte eine Zahl eingeben.');
    return;
  }
  const value = Math.round(v * 100) / 100;
  mine[qid] = { value };
  saveMine();
  render();
  try {
    await db.set(`games/${gameId}/answers/${qid}/${pid}`, { value });
  } catch {
    delete mine[qid];
    saveMine();
    toast('Deine Schätzung ist nicht angekommen. Bitte nochmal senden.');
    render();
  }
}

// ------------------------------------------------------------------ Darstellung
function scoreText() {
  const c = (score && score.correct) || 0;
  return `${c} richtig`;
}

function secondsLeft() {
  if (!state || !state.duration || !seen[state.qid]) return null;
  return Math.max(0, Math.ceil(state.duration - (Date.now() - seen[state.qid]) / 1000));
}

function updateTimer() {
  const el = document.getElementById('p-timer');
  if (!el) return;
  const s = secondsLeft();
  el.textContent = s === null ? '' : String(s);
}

function top() {
  return h('header', { class: 'p-head' },
    h('div', null, h('div', { class: 'kicker' }, 'Winterolympiade 2026'), h('div', { class: 'title' }, 'Weihnachtsquiz')),
    joined ? h('div', { id: 'my-score', class: 'p-score' }, scoreText()) : null);
}

function renderJoin() {
  const nameInput = h('input', { id: 'name', type: 'text', autocomplete: 'name', maxlength: '40', value: name, placeholder: 'Vor- und Nachname', enterkeyhint: 'go' });
  const codeInput = gameId ? null : h('input', { id: 'code', type: 'text', autocomplete: 'off', maxlength: '6', placeholder: 'z. B. K7QM', style: 'text-transform:uppercase;letter-spacing:.2em', autocapitalize: 'characters' });
  const form = h('form', {
    class: 'card p-card',
    onsubmit: (e) => { e.preventDefault(); join(nameInput.value, codeInput ? codeInput.value : gameId); },
  },
  h('div', { class: 'p-hero', style: 'padding:6px 0 0;flex:none' },
    h('div', { class: 'snow' }, svg(ICONS.snow)),
    h('h1', { class: 'title' }, editing ? 'Name ändern' : 'Mitspielen')),
  h('div', { class: 'field' }, h('label', { for: 'name' }, 'Dein Name'), nameInput,
    h('span', { class: 'hint' }, 'Am besten so wie in der Teilnehmerliste, damit die Punkte richtig zugeordnet werden.')),
  codeInput ? h('div', { class: 'field' }, h('label', { for: 'code' }, 'Code von der Leinwand'), codeInput) : null,
  error ? h('p', { class: 'error', role: 'alert' }, error) : null,
  h('button', { class: 'btn', type: 'submit', disabled: busy }, busy ? 'Einen Moment…' : editing ? 'Speichern' : 'Los geht’s'),
  h('p', { class: 'hint' }, 'Gespeichert werden nur dein Name und deine Antworten, und nur für dieses Quiz. Danach wird alles gelöscht.'));
  return form;
}

function renderWaiting() {
  return h('div', { class: 'p-hero' },
    h('div', { class: 'snow' }, svg(ICONS.snow)),
    h('h1', { class: 'title' }, `Du bist dabei, ${name}!`),
    h('p', { class: 'p-note' }, state && state.set === 'test' ? 'Das ist ein Testlauf. Gleich geht’s los.' : 'Gleich geht’s los. Schau auf die Leinwand.'),
    h('button', { class: 'linkish', type: 'button', onclick: () => { editing = true; render(); } }, 'Name ändern'));
}

function meta(label) {
  const s = secondsLeft();
  return h('div', { class: 'p-meta' },
    h('div', { class: 'q-step' }, label),
    state.phase === 'question' || state.phase === 'estimate' ? h('div', { id: 'p-timer', class: 'p-timer' }, s === null ? '' : String(s)) : null);
}

function stepLabel() {
  return `Frage ${state.step + 1} von ${state.total}`;
}

function renderQuestion() {
  const my = mine[state.qid];
  return h('div', { class: 'card p-card' },
    meta(stepLabel()),
    h('h2', { class: 'p-q' }, state.question.text),
    h('div', { class: 'p-opts' + (my ? ' locked' : '') },
      (state.question.options || []).map((text, i) => h('button', {
        class: `p-opt ${OPT_CLASS[i]}` + (my && my.choice === i ? ' mine' : ''),
        type: 'button',
        disabled: !!my,
        onclick: () => answer(i),
      }, h('span', { class: 'letter' }, LETTERS[i]), h('span', null, text)))),
    h('p', { class: 'p-note' }, my ? 'Antwort gespeichert. Gleich kommt die Auflösung.' : 'Tippe auf deine Antwort.'));
}

function renderReveal() {
  const my = mine[state.qid];
  const right = my && my.choice === state.correct;
  return h('div', { class: 'card p-card' },
    meta(stepLabel()),
    h('div', { class: 'verdict ' + (right ? 'ok' : 'bad') }, right ? 'Richtig!' : my ? 'Leider falsch' : 'Keine Antwort'),
    h('h2', { class: 'p-q', style: 'font-size:19px' }, state.question.text),
    h('div', { class: 'p-opts revealed' },
      (state.question.options || []).map((text, i) => h('button', {
        class: `p-opt ${OPT_CLASS[i]}` + (i === state.correct ? ' correct' : '') + (my && my.choice === i ? ' mine' : ''),
        type: 'button',
        disabled: true,
      }, h('span', { class: 'letter' }, LETTERS[i]), h('span', null, text)))),
    state.fact ? h('p', { class: 'hint' }, state.fact) : null);
}

function renderEstimate() {
  const my = mine[state.qid];
  const input = h('input', { id: 'est', type: 'text', inputmode: 'decimal', autocomplete: 'off', placeholder: 'Deine Zahl', enterkeyhint: 'send' });
  return h('div', { class: 'card p-card' },
    meta('Schätzfrage'),
    h('h2', { class: 'p-q' }, state.question.text),
    my
      ? h('div', { class: 'p-hero', style: 'padding:6px 0' },
        h('div', { class: 'p-note' }, 'Deine Schätzung'),
        h('div', { class: 'p-big' }, fmt(my.value)),
        h('div', { class: 'p-note' }, state.question.unit))
      : h('form', {
        style: 'display:flex;flex-direction:column;gap:14px',
        onsubmit: (e) => { e.preventDefault(); sendEstimate(input.value); },
      },
      h('div', { class: 'field' }, h('label', { for: 'est' }, `Antwort in ${state.question.unit}`), input),
      h('button', { class: 'btn gold', type: 'submit' }, 'Schätzung abgeben')),
    h('p', { class: 'p-note' }, my ? 'Gespeichert. Gleich kommt die Auflösung.' : 'Wer am nächsten dran ist, gewinnt bei Punktgleichstand.'));
}

function renderEstimateReveal() {
  const my = mine[state.qid];
  const diff = my ? Math.abs(my.value - state.solution) : null;
  return h('div', { class: 'card p-card' },
    meta('Schätzfrage'),
    h('div', { class: 'p-hero', style: 'padding:6px 0' },
      h('div', { class: 'p-note' }, 'Richtig ist'),
      h('div', { class: 'p-big' }, fmt(state.solution)),
      h('div', { class: 'p-note' }, state.unit)),
    h('p', { class: 'center', style: 'font-weight:800;font-size:18px' },
      my ? (diff === 0 ? `Du hattest ${fmt(my.value)}: genau richtig!` : `Du hattest ${fmt(my.value)}, also ${fmt(diff)} daneben.`) : 'Du hast keine Schätzung abgegeben.'),
    state.fact ? h('p', { class: 'hint' }, state.fact) : null);
}

function renderFinal() {
  const rows = state.ranking || [];
  const me = rows.find((r) => r.pid === pid);
  return h('div', { class: 'p-hero' },
    h('div', { class: 'kicker' }, 'Endstand'),
    me ? h('div', { class: 'p-big' }, `Platz ${me.rank}`) : null,
    me ? h('p', { class: 'p-note' }, `von ${rows.length}, mit ${me.correct} von ${state.total} richtigen Antworten`) : null,
    h('div', { class: 'p-rank-list' }, rows.slice(0, 3).map((r) => h('div', { class: 'p-rank-row' + (r.pid === pid ? ' me' : '') },
      h('span', null, `${r.rank}. ${r.name}`), h('span', null, `${r.correct} richtig`)))),
    h('p', { class: 'p-note' }, state.set === 'test' ? 'Testlauf beendet. Danke!' : 'Danke fürs Mitspielen! Das Ergebnis fließt in die Gesamtwertung ein.'));
}

function render() {
  let body;
  if (!db) {
    body = h('div', { class: 'p-hero' }, h('h1', { class: 'title' }, 'Weihnachtsquiz'), h('p', { class: 'p-note' }, 'Bitte scanne den QR-Code auf der Leinwand, um mitzuspielen.'));
  } else if (ended) {
    body = h('div', { class: 'p-hero' }, h('h1', { class: 'title' }, 'Das Quiz ist beendet.'), h('p', { class: 'p-note' }, 'Danke fürs Mitspielen!'));
  } else if (!joined || editing) {
    body = renderJoin();
  } else if (!state) {
    body = h('div', { class: 'p-hero' }, h('div', { class: 'snow' }, svg(ICONS.snow)), h('p', { class: 'p-note' }, 'Verbinde…'));
  } else if (state.phase === 'lobby') body = renderWaiting();
  else if (state.phase === 'question') body = renderQuestion();
  else if (state.phase === 'reveal') body = renderReveal();
  else if (state.phase === 'estimate') body = renderEstimate();
  else if (state.phase === 'estimate_reveal') body = renderEstimateReveal();
  else if (state.phase === 'final') body = renderFinal();
  else body = renderWaiting();
  const keepFocus = document.activeElement && document.activeElement.id === 'est' ? document.activeElement.value : null;
  mount(app, top(), body);
  if (keepFocus !== null) {
    const el = document.getElementById('est');
    if (el) { el.value = keepFocus; el.focus(); }
  }
}

if (!db) render();
else tryRejoin();
