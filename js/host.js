import { DATABASE_URL } from './config.js';
import { DB, normalizeDb } from './fb.js';
import { h, mount, svg, LETTERS, OPT_CLASS, fmt, store, ICONS } from './dom.js';
import { QUIZ_DATA, QUIZ_KEY } from './quiz-data.js';

const app = document.getElementById('app');
const LS_DB = 'wq.host.db';
const LS_GAME = 'wq.host.game';
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

// Testlauf ohne die echten Fragen, damit man Technik und Ablauf vorher ausprobieren kann.
const TEST_QUIZ = {
  title: 'Testlauf',
  questions: [
    { id: 't1', text: 'Testfrage: Welche Farbe hat der Mantel des Weihnachtsmanns meistens?', options: ['Rot', 'Grün', 'Blau', 'Gelb'], correct: 0, duration: 15, fact: 'Funktioniert! So sieht später jede Auflösung aus.' },
    { id: 't2', text: 'Testfrage: Wie viele Tage hat der Dezember?', options: ['28', '30', '31', '24'], correct: 2, duration: 15, fact: 'Alles bereit für das echte Quiz.' },
  ],
  estimate: { id: 'test-est', text: 'Test-Schätzfrage: Wie viele Türchen hat ein klassischer Adventskalender?', unit: 'Türchen', solution: 24, duration: 20, fact: 'Bei Gleichstand nach Punkten entscheidet die Schätzfrage.' },
};

function decodeQuiz() {
  const bin = atob(QUIZ_DATA);
  const key = new TextEncoder().encode(QUIZ_KEY);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i) ^ key[i % key.length];
  return JSON.parse(new TextDecoder().decode(bytes));
}
const REAL_QUIZ = decodeQuiz();

let dbUrl = normalizeDb(DATABASE_URL) || normalizeDb(store.get(LS_DB));
let db = dbUrl ? new DB(dbUrl) : null;
let gameId = null;
let quiz = REAL_QUIZ;
let state = null;
let players = {};
let answers = {};
let results = {};
let stopPlayers = null;
let stopAnswers = null;
let timerHandle = null;
let tickHandle = null;
let revealing = false;
let busy = false;
let net = 'ok';
let known = new Set();
let deleteArmed = false;
let notice = '';

const gpath = (p) => `games/${gameId}/${p}`;
const nameOf = (pid) => (players[pid] && players[pid].name) || 'Unbekannt';
const playerIds = () => Object.keys(players);
const answeredCount = () => Object.keys(answers || {}).filter((pid) => players[pid]).length;

function newCode() {
  const a = new Uint32Array(4);
  crypto.getRandomValues(a);
  return Array.from(a, (n) => ALPHABET[n % ALPHABET.length]).join('');
}

function joinUrl() {
  const u = new URL('./', location.href);
  u.search = '';
  u.hash = '';
  u.searchParams.set('g', gameId);
  if (dbUrl !== normalizeDb(DATABASE_URL)) {
    const host = new URL(dbUrl).hostname;
    u.searchParams.set('db', /firebasedatabase\.app$|firebaseio\.com$/.test(host) ? host : dbUrl);
  }
  return u.toString();
}

function toast(text) {
  let el = document.getElementById('toast');
  if (!el) {
    el = h('div', { id: 'toast', role: 'status', style: 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);padding:12px 20px;border-radius:14px;background:#2A1B40;border:1px solid rgba(231,218,249,.3);font-weight:700;z-index:10;max-width:90vw' });
    document.body.append(el);
  }
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { el.hidden = true; }, 4000);
}

function setNet(s) {
  const prev = net;
  net = s === 'polling' ? 'ok' : s;
  if (prev !== net) {
    const dot = document.getElementById('net');
    if (dot) dot.className = 'status-dot' + (net === 'ok' ? '' : net === 'offline' ? ' off' : ' warn');
  }
}

async function act(fn) {
  if (busy) return;
  busy = true;
  document.querySelectorAll('button.btn').forEach((b) => { b.dataset.wasDisabled = b.disabled ? '1' : ''; b.disabled = true; });
  try {
    await fn();
  } catch (e) {
    console.error(e);
    toast(e && e.fatal ? e.message : 'Verbindung zur Datenbank gestört. Bitte nochmal versuchen.');
  } finally {
    busy = false;
    render();
  }
}

async function writeState(next) {
  const prev = state;
  next.seq = ((state && state.seq) || 0) + 1;
  next.set = quiz === TEST_QUIZ ? 'test' : 'real';
  state = next;
  render();
  try {
    await db.set(gpath('state'), next);
  } catch (e) {
    state = prev; // Bildschirm bleibt beim alten Stand, damit man es nochmal versuchen kann
    throw e;
  }
}

// Führt fn aus, sobald keine andere Aktion mehr läuft (für Timer und automatisches Auflösen).
function actWhenFree(fn) {
  if (busy) { setTimeout(() => actWhenFree(fn), 250); return; }
  act(fn);
}

// ------------------------------------------------------------------ Spiel anlegen, fortsetzen, beenden
async function createGame(test) {
  stopAll();
  quiz = test ? TEST_QUIZ : REAL_QUIZ;
  results = {};
  players = {};
  answers = {};
  state = null;
  known = new Set();
  for (let i = 0; i < 6; i++) {
    gameId = newCode();
    const exists = await db.get(`games/${gameId}/state`);
    if (!exists) break;
  }
  store.set(LS_GAME, gameId);
  startPlayersWatch();
  await writeState({ phase: 'lobby', total: quiz.questions.length, createdAt: Date.now() });
}

async function resumeGame(id) {
  const data = await db.get(`games/${id}`);
  if (!data || !data.state) {
    store.set(LS_GAME, null);
    notice = 'Das letzte Spiel gibt es nicht mehr.';
    return;
  }
  stopAll();
  gameId = id;
  state = data.state;
  quiz = state.set === 'test' ? TEST_QUIZ : REAL_QUIZ;
  results = data.results || {};
  players = data.players || {};
  known = new Set(Object.keys(players));
  startPlayersWatch();
  if (state.phase === 'question' || state.phase === 'estimate') {
    revealing = false;
    watchAnswers(state.qid);
    startTimer(state.endsAt);
  }
}

async function deleteGame() {
  await db.remove(`games/${gameId}`);
  stopAll();
  store.set(LS_GAME, null);
  gameId = null;
  state = null;
  players = {};
  results = {};
  answers = {};
  notice = 'Die Spieldaten sind gelöscht.';
}

function leaveToStart() {
  stopAll();
  gameId = null;
  state = null;
  notice = '';
}

function stopAll() {
  stopTimer();
  if (stopPlayers) stopPlayers();
  if (stopAnswers) stopAnswers();
  stopPlayers = stopAnswers = null;
}

function startPlayersWatch() {
  if (stopPlayers) stopPlayers();
  stopPlayers = db.watch(gpath('players'), (v) => {
    players = v || {};
    if (state && state.phase === 'lobby') render();
    else updateLive();
    checkAllAnswered();
  }, setNet);
}

function watchAnswers(qid) {
  if (stopAnswers) stopAnswers();
  answers = {};
  stopAnswers = db.watch(gpath(`answers/${qid}`), (v) => {
    answers = v || {};
    updateLive();
    checkAllAnswered();
  }, setNet);
}

// ------------------------------------------------------------------ Ablauf
function startTimer(endsAt) {
  stopTimer();
  timerHandle = setTimeout(() => actWhenFree(revealCurrent), Math.max(0, endsAt - Date.now()));
  tickHandle = setInterval(updateTimer, 200);
}

function stopTimer() {
  clearTimeout(timerHandle);
  clearInterval(tickHandle);
  timerHandle = tickHandle = null;
}

function checkAllAnswered() {
  if (!state || (state.phase !== 'question' && state.phase !== 'estimate') || revealing) return;
  const n = playerIds().length;
  if (n > 0 && answeredCount() >= n) {
    revealing = true;
    setTimeout(() => actWhenFree(revealCurrent), 900);
  }
}

function revealCurrent() {
  if (state && state.phase === 'question') return revealQuestion();
  if (state && state.phase === 'estimate') return revealEstimate();
  return undefined;
}

async function startQuestion(i) {
  const q = quiz.questions[i];
  revealing = false;
  const duration = q.duration || 20;
  const endsAt = Date.now() + duration * 1000;
  watchAnswers(q.id);
  await writeState({
    phase: 'question', step: i, total: quiz.questions.length, qid: q.id,
    question: { text: q.text, options: q.options }, duration, endsAt,
  });
  startTimer(endsAt);
}

async function revealQuestion() {
  if (!state || state.phase !== 'question') return;
  revealing = true;
  stopTimer();
  try {
    await revealQuestionInner();
  } catch (e) {
    revealing = false;
    throw e;
  }
}

async function revealQuestionInner() {
  const q = quiz.questions[state.step];
  let snap = answers;
  try { snap = (await db.get(gpath(`answers/${q.id}`))) || answers; } catch { /* nimm den letzten Stand */ }
  const counts = [0, 0, 0, 0];
  const clean = {};
  for (const [pid, a] of Object.entries(snap || {})) {
    const c = Number(a && a.choice);
    if (Number.isInteger(c) && c >= 0 && c < 4) {
      counts[c] += 1;
      clean[pid] = { choice: c };
    }
  }
  results[q.id] = { correct: q.correct, answers: clean };
  await db.set(gpath(`results/${q.id}`), results[q.id]);
  await db.set(gpath('scores'), computeScores());
  await writeState({
    phase: 'reveal', step: state.step, total: quiz.questions.length, qid: q.id,
    question: { text: q.text, options: q.options }, correct: q.correct, counts, fact: q.fact,
    answered: Object.keys(clean).length, right: counts[q.correct],
  });
}

async function startEstimate() {
  const e = quiz.estimate;
  revealing = false;
  const duration = e.duration || 30;
  const endsAt = Date.now() + duration * 1000;
  watchAnswers(e.id);
  await writeState({
    phase: 'estimate', step: quiz.questions.length, total: quiz.questions.length, qid: e.id,
    question: { text: e.text, unit: e.unit }, duration, endsAt,
  });
  startTimer(endsAt);
}

async function revealEstimate() {
  if (!state || state.phase !== 'estimate') return;
  revealing = true;
  stopTimer();
  try {
    await revealEstimateInner();
  } catch (e) {
    revealing = false;
    throw e;
  }
}

async function revealEstimateInner() {
  const e = quiz.estimate;
  let snap = answers;
  try { snap = (await db.get(gpath(`answers/${e.id}`))) || answers; } catch { /* nimm den letzten Stand */ }
  const clean = {};
  for (const [pid, a] of Object.entries(snap || {})) {
    const v = Number(a && a.value);
    if (Number.isFinite(v)) clean[pid] = { value: v };
  }
  results[e.id] = { solution: e.solution, answers: clean };
  await db.set(gpath(`results/${e.id}`), results[e.id]);
  const best = Object.entries(clean)
    .map(([pid, a]) => ({ pid, name: nameOf(pid), value: a.value, diff: Math.abs(a.value - e.solution) }))
    .sort((x, y) => x.diff - y.diff || x.name.localeCompare(y.name, 'de'))
    .slice(0, 3);
  await writeState({
    phase: 'estimate_reveal', step: quiz.questions.length, total: quiz.questions.length, qid: e.id,
    question: { text: e.text, unit: e.unit }, solution: e.solution, unit: e.unit, fact: e.fact, best,
    guesses: Object.keys(clean).length,
  });
}

async function showFinal() {
  await writeState({
    phase: 'final', total: quiz.questions.length, solution: quiz.estimate.solution, unit: quiz.estimate.unit,
    ranking: computeRanking(),
  });
}

function computeScores() {
  const ids = new Set(playerIds());
  for (const q of quiz.questions) {
    const r = results[q.id];
    if (r && r.answers) Object.keys(r.answers).forEach((pid) => ids.add(pid));
  }
  const out = {};
  for (const pid of ids) {
    let correct = 0;
    let answered = 0;
    for (const q of quiz.questions) {
      const r = results[q.id];
      const a = r && r.answers && r.answers[pid];
      if (!a) continue;
      answered += 1;
      if (a.choice === r.correct) correct += 1;
    }
    out[pid] = { correct, answered };
  }
  return out;
}

// Gleiche Logik wie in der Excel: erst Richtige, dann Abstand bei der Schätzfrage.
function computeRanking() {
  const scores = computeScores();
  const est = results[quiz.estimate.id];
  const rows = Object.keys(scores).map((pid) => {
    const v = est && est.answers && est.answers[pid] ? est.answers[pid].value : null;
    const estimate = Number.isFinite(v) ? v : null;
    return {
      pid, name: nameOf(pid), correct: scores[pid].correct,
      estimate, diff: estimate === null ? null : Math.abs(estimate - quiz.estimate.solution),
    };
  });
  const d = (r) => (r.diff === null ? Infinity : r.diff);
  rows.sort((a, b) => b.correct - a.correct || d(a) - d(b) || a.name.localeCompare(b.name, 'de'));
  rows.forEach((r, i) => {
    const p = rows[i - 1];
    r.rank = p && p.correct === r.correct && d(p) === d(r) ? p.rank : i + 1;
  });
  return rows;
}

function next() {
  if (!state) return undefined;
  if (state.phase === 'lobby') return startQuestion(0);
  if (state.phase === 'question' || state.phase === 'estimate') return revealCurrent();
  if (state.phase === 'reveal') {
    return state.step + 1 < quiz.questions.length ? startQuestion(state.step + 1) : startEstimate();
  }
  if (state.phase === 'estimate_reveal') return showFinal();
  return undefined;
}

// ------------------------------------------------------------------ Export
function rankingRows() {
  return (state && state.ranking) || computeRanking();
}

function exportText(sep) {
  const head = ['Platz', 'Name', 'Richtige', 'Schätzung', 'Abstand'];
  const esc = (v) => {
    const s = v === null || v === undefined ? '' : String(v);
    return sep === ';' && /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s.replace(/\t/g, ' ');
  };
  const lines = [head.join(sep)];
  for (const r of rankingRows()) {
    lines.push([r.rank, r.name, r.correct, r.estimate ?? '', r.diff ?? ''].map(esc).join(sep));
  }
  return lines.join('\r\n');
}

async function copyTable() {
  try {
    await navigator.clipboard.writeText(exportText('\t'));
    toast('Tabelle kopiert. In Excel einfach einfügen.');
  } catch {
    toast('Kopieren nicht möglich. Bitte die CSV-Datei nehmen.');
  }
}

function downloadCsv() {
  const blob = new Blob(['﻿' + exportText(';')], { type: 'text/csv;charset=utf-8' });
  const a = h('a', { href: URL.createObjectURL(blob), download: 'weihnachtsquiz-ergebnis.csv' });
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

// ------------------------------------------------------------------ Darstellung
function updateTimer() {
  const num = document.getElementById('timer-num');
  const bar = document.getElementById('timer-bar');
  if (!num || !state || !state.endsAt) return;
  const left = Math.max(0, state.endsAt - Date.now());
  const s = Math.ceil(left / 1000);
  num.textContent = String(s);
  num.classList.toggle('low', s <= 5);
  if (bar) bar.style.transform = `scaleX(${Math.min(1, left / (state.duration * 1000))})`;
}

function updateLive() {
  const el = document.getElementById('answered');
  if (el) mount(el, answeredLine());
  const cnt = document.getElementById('player-count');
  if (cnt) cnt.textContent = String(playerIds().length);
}

function answeredLine() {
  return [h('strong', null, String(answeredCount())), ` von ${playerIds().length} haben geantwortet`];
}

function header() {
  const n = playerIds().length;
  return h('header', { class: 'host-top' },
    h('div', { class: 'brand' },
      h('div', { style: 'width:52px' }, svg(ICONS.crown)),
      h('div', null,
        h('div', { class: 'kicker' }, quiz === TEST_QUIZ ? 'Testlauf' : 'VV-ST Winterolympiade 2026'),
        h('h1', { class: 'title' }, 'Weihnachtsquiz'))),
    gameId ? h('div', { class: 'host-meta' },
      h('span', null, h('span', { id: 'net', class: 'status-dot' + (net === 'ok' ? '' : net === 'offline' ? ' off' : ' warn') }), 'live'),
      h('span', null, h('strong', { id: 'player-count', style: 'color:#fff' }, String(n)), n === 1 ? ' Person' : ' Personen'),
      h('span', { class: 'code-pill' }, `Code ${gameId}`)) : null);
}

function primary(label, opts = {}) {
  return h('button', { id: 'primary', class: 'btn' + (opts.gold ? ' gold' : ''), disabled: opts.disabled || busy, onclick: () => act(next) }, label, ' →');
}

function renderSetup() {
  const input = h('input', { id: 'dburl', type: 'url', placeholder: 'https://…firebasedatabase.app', autocomplete: 'off' });
  const save = () => {
    const v = normalizeDb(input.value);
    if (!v) { toast('Das sieht nicht nach einer Firebase-Adresse aus.'); return; }
    dbUrl = v;
    db = new DB(v);
    store.set(LS_DB, v);
    render();
  };
  return h('div', { class: 'card setup' },
    h('div', { class: 'kicker' }, 'Einrichtung'),
    h('h1', { class: 'title' }, 'Datenbank verbinden'),
    h('p', { class: 'hint' }, 'Trag einmal die Adresse deiner Firebase Realtime Database ein. Sie steht in der Firebase-Konsole im Reiter „Daten“ ganz oben.'),
    h('div', { class: 'field' }, h('label', { for: 'dburl' }, 'Adresse der Datenbank'), input),
    h('div', null, h('button', { class: 'btn', onclick: save }, 'Speichern')));
}

function renderStart() {
  const last = store.get(LS_GAME);
  return h('div', { class: 'card setup' },
    h('div', { class: 'kicker' }, 'VV-ST Winterolympiade 2026'),
    h('h1', { class: 'title' }, 'Weihnachtsquiz: Spielleitung'),
    h('p', { class: 'hint' }, 'Öffne diese Seite auf dem Laptop am Beamer. Alle anderen spielen am Handy über den QR-Code mit, du auch. Die Fragen siehst du erst, wenn sie auf der Leinwand erscheinen.'),
    notice ? h('p', { class: 'error' }, notice) : null,
    h('div', { class: 'start-actions' },
      h('button', { class: 'btn', disabled: busy, onclick: () => act(() => createGame(false)) }, 'Quiz vorbereiten →'),
      h('button', { class: 'btn ghost', disabled: busy, onclick: () => act(() => createGame(true)) }, 'Testlauf ohne echte Fragen'),
      last ? h('button', { class: 'btn ghost', disabled: busy, onclick: () => act(() => resumeGame(last)) }, `Spiel ${last} fortsetzen`) : null),
    h('p', { class: 'hint' }, 'Tipp: Mach vorher einen Testlauf mit zwei Handys. Danach die Testdaten löschen und das echte Quiz vorbereiten.'));
}

function renderLobby() {
  const url = joinUrl();
  let qrSvg = '';
  try {
    const qr = window.qrcode(0, 'M');
    qr.addData(url);
    qr.make();
    qrSvg = qr.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
  } catch (e) { console.error(e); }
  const names = playerIds()
    .map((pid) => ({ pid, name: nameOf(pid), at: (players[pid] && players[pid].joinedAt) || 0 }))
    .sort((a, b) => a.at - b.at);
  const chips = names.map(({ pid, name }) => {
    const fresh = !known.has(pid);
    known.add(pid);
    return h('span', { class: 'chip' + (fresh ? ' new' : '') }, name);
  });
  return [
    h('div', { class: 'lobby' },
      h('section', { class: 'card join' },
        h('div', { class: 'kicker' }, 'Mitspielen'),
        h('h2', { class: 'title' }, 'Handy raus, QR-Code scannen'),
        qrSvg ? h('div', { class: 'qr', role: 'img', 'aria-label': 'QR-Code zum Mitspielen' }, svg(qrSvg)) : null,
        h('div', { class: 'join-url' }, url),
        h('div', { class: 'muted' }, 'oder Code eingeben'),
        h('div', { class: 'join-code' }, gameId)),
      h('section', { class: 'card roster' },
        h('div', { class: 'roster-head' },
          h('h2', { class: 'title' }, 'Schon dabei'),
          h('div', { class: 'roster-count' }, String(names.length))),
        names.length ? h('div', { class: 'chips' }, chips) : h('p', { class: 'hint' }, 'Noch niemand. Sobald jemand beitritt, erscheint der Name hier.'))),
    h('footer', { class: 'host-bottom' },
      h('div', { class: 'answered' }, quiz === TEST_QUIZ ? 'Testlauf mit zwei Testfragen und einer Test-Schätzfrage.' : `${quiz.questions.length} Fragen und eine Schätzfrage, je 20 Sekunden.`),
      primary(quiz === TEST_QUIZ ? 'Testlauf starten' : 'Quiz starten', { disabled: names.length === 0 })),
  ];
}

function optionTiles(revealed) {
  const opts = state.question.options || [];
  const total = Math.max(1, (state.counts || []).reduce((a, b) => a + b, 0));
  return h('div', { class: 'opts' + (revealed ? ' revealed' : '') },
    opts.map((text, i) => {
      const correct = revealed && i === state.correct;
      const count = revealed ? (state.counts || [])[i] || 0 : null;
      return h('div', { class: `opt ${OPT_CLASS[i]}` + (correct ? ' correct' : '') },
        revealed ? h('span', { class: 'fill', style: `width:${Math.round((100 * count) / total)}%` }) : null,
        h('span', { class: 'letter' }, LETTERS[i]),
        h('span', { class: 'opt-label' }, text),
        correct ? h('span', { class: 'check' }, svg(ICONS.check)) : null,
        revealed ? h('span', { class: 'count' }, String(count)) : null);
    }));
}

function stepLabel() {
  return `Frage ${state.step + 1} von ${state.total}`;
}

function renderQuestion() {
  const left = Math.max(0, state.endsAt - Date.now());
  return [
    h('div', { class: 'host-main' },
      h('div', { class: 'q-head' },
        h('div', { class: 'q-step' }, stepLabel()),
        h('div', { class: 'timer' }, h('div', { id: 'timer-num', class: 'timer-num' }, String(Math.ceil(left / 1000))))),
      h('div', { class: 'bar' }, h('span', { id: 'timer-bar', style: `transform:scaleX(${Math.min(1, left / (state.duration * 1000))})` })),
      h('h2', { class: 'q-text' }, state.question.text),
      optionTiles(false)),
    h('footer', { class: 'host-bottom' },
      h('div', { id: 'answered', class: 'answered' }, answeredLine()),
      primary('Auflösen')),
  ];
}

function renderReveal() {
  const last = state.step + 1 >= state.total;
  return [
    h('div', { class: 'host-main' },
      h('div', { class: 'q-head' }, h('div', { class: 'q-step' }, stepLabel())),
      h('h2', { class: 'q-text', style: 'font-size:clamp(24px,2.6vw,52px)' }, state.question.text),
      optionTiles(true),
      state.fact ? h('div', { class: 'card fact' }, h('span', { class: 'kicker' }, 'Gut zu wissen'), h('span', null, state.fact)) : null),
    h('footer', { class: 'host-bottom' },
      h('div', { class: 'answered' }, h('strong', null, String(state.right || 0)), ` von ${state.answered || 0} Antworten richtig`),
      primary(last ? 'Zur Schätzfrage' : 'Nächste Frage', { gold: true })),
  ];
}

function renderEstimate() {
  const left = Math.max(0, state.endsAt - Date.now());
  return [
    h('div', { class: 'host-main' },
      h('div', { class: 'q-head' },
        h('div', { class: 'q-step' }, 'Schätzfrage'),
        h('div', { class: 'timer' }, h('div', { id: 'timer-num', class: 'timer-num' }, String(Math.ceil(left / 1000))))),
      h('div', { class: 'bar' }, h('span', { id: 'timer-bar', style: `transform:scaleX(${Math.min(1, left / (state.duration * 1000))})` })),
      h('h2', { class: 'q-text' }, state.question.text),
      h('div', { class: 'estimate-box' },
        h('div', { class: 'unit muted' }, `Tippt eure Schätzung aufs Handy, Antwort in ${state.question.unit}.`),
        h('div', { class: 'hint', style: 'font-size:clamp(15px,1.3vw,26px)' }, 'Wer am nächsten dran ist, gewinnt bei Punktgleichstand.'))),
    h('footer', { class: 'host-bottom' },
      h('div', { id: 'answered', class: 'answered' }, answeredLine()),
      primary('Auflösen')),
  ];
}

function renderEstimateReveal() {
  const medals = ['#F7C948', '#D9D4E6', '#D9935A'];
  return [
    h('div', { class: 'host-main' },
      h('div', { class: 'q-head' }, h('div', { class: 'q-step' }, 'Schätzfrage')),
      h('h2', { class: 'q-text', style: 'font-size:clamp(22px,2.3vw,46px)' }, state.question.text),
      h('div', { class: 'estimate-box' },
        h('div', null, h('div', { class: 'big' }, fmt(state.solution)), h('div', { class: 'unit' }, state.unit)),
        (state.best || []).length
          ? h('div', { class: 'best' }, state.best.map((b, i) => h('div', { class: 'card', style: `border-color:${medals[i]}` },
            h('div', { class: 'kicker', style: `color:${medals[i]}` }, i === 0 ? 'Am nächsten dran' : `Platz ${i + 1}`),
            h('div', { class: 'who' }, b.name),
            h('div', { class: 'val' }, fmt(b.value)),
            h('div', { class: 'muted' }, b.diff === 0 ? 'genau richtig!' : `${fmt(b.diff)} daneben`))))
          : h('p', { class: 'hint' }, 'Niemand hat geschätzt.')),
      state.fact ? h('div', { class: 'card fact' }, h('span', { class: 'kicker' }, 'Gut zu wissen'), h('span', null, state.fact)) : null),
    h('footer', { class: 'host-bottom' },
      h('div', { class: 'answered' }, h('strong', null, String(state.guesses || 0)), ' Schätzungen abgegeben'),
      primary('Endstand zeigen', { gold: true })),
  ];
}

function winnerLine(rows) {
  if (!rows.length) return 'Niemand hat mitgespielt.';
  const first = rows.filter((r) => r.rank === 1).map((r) => r.name);
  if (first.length === 1) return `Gewonnen hat ${first[0]}!`;
  return `Gleichstand an der Spitze: ${first.slice(0, -1).join(', ')} und ${first[first.length - 1]}!`;
}

function renderFinal() {
  const rows = rankingRows();
  const top = [rows[1], rows[0], rows[2]];
  const cls = ['p2', 'p1', 'p3'];
  const del = h('button', {
    class: 'btn danger small',
    disabled: busy,
    onclick: () => {
      if (!deleteArmed) {
        deleteArmed = true;
        del.textContent = 'Wirklich löschen? Nochmal klicken';
        setTimeout(() => { deleteArmed = false; if (del.isConnected) del.textContent = 'Spieldaten löschen'; }, 5000);
        return;
      }
      deleteArmed = false;
      act(deleteGame);
    },
  }, 'Spieldaten löschen');
  return [
    h('div', { class: 'final' },
      h('section', { class: 'card', style: 'display:flex;flex-direction:column;padding:2vh 1.6vw 0' },
        h('div', { class: 'kicker' }, quiz === TEST_QUIZ ? 'Endstand Testlauf' : 'Endstand'),
        h('h2', { class: 'title', style: 'font-size:clamp(26px,2.6vw,52px)' }, winnerLine(rows)),
        h('div', { class: 'podium', style: 'flex:1' }, top.map((r, i) => (r ? h('div', { class: 'step' },
          h('div', { class: 'who' }, r.name),
          h('div', { class: 'pts' }, `${r.correct} richtig`),
          h('div', { class: `block ${cls[i]}` }, String(r.rank))) : h('div', { class: 'step' }))))),
      h('section', { class: 'card table-wrap' },
        h('div', { class: 'kicker' }, `Für die Excel (Blatt Quiz), Lösung der Schätzfrage: ${fmt(state.solution)}`),
        h('div', { class: 'table-scroll' },
          h('table', { class: 'res' },
            h('thead', null, h('tr', null, h('th', null, 'Platz'), h('th', null, 'Name'), h('th', { class: 'num' }, 'Richtige'), h('th', { class: 'num' }, 'Schätzung'))),
            h('tbody', null, rows.map((r) => h('tr', null,
              h('td', null, `${r.rank}.`), h('td', null, r.name), h('td', { class: 'num' }, String(r.correct)),
              h('td', { class: 'num' }, r.estimate === null || r.estimate === undefined ? '–' : fmt(r.estimate))))))),
        h('div', { class: 'export-row' },
          h('button', { class: 'btn gold small', onclick: copyTable }, 'Tabelle kopieren'),
          h('button', { class: 'btn ghost small', onclick: downloadCsv }, 'CSV herunterladen'),
          del))),
    h('footer', { class: 'host-bottom' },
      h('div', { class: 'answered' }, 'Danke fürs Mitspielen!'),
      h('button', { class: 'btn ghost', onclick: () => { leaveToStart(); render(); } }, 'Zur Startseite')),
  ];
}

function render() {
  let body;
  if (!db) body = renderSetup();
  else if (!gameId || !state) body = renderStart();
  else if (state.phase === 'lobby') body = renderLobby();
  else if (state.phase === 'question') body = renderQuestion();
  else if (state.phase === 'reveal') body = renderReveal();
  else if (state.phase === 'estimate') body = renderEstimate();
  else if (state.phase === 'estimate_reveal') body = renderEstimateReveal();
  else if (state.phase === 'final') body = renderFinal();
  else body = renderStart();
  mount(app, h('div', { class: 'host-wrap' }, header(), body));
  updateTimer();
}

document.addEventListener('keydown', (e) => {
  if (e.target.closest && e.target.closest('input, textarea')) return;
  if (e.key === ' ' || e.key === 'Enter' || e.key === 'ArrowRight') {
    const b = document.getElementById('primary');
    if (b && !b.disabled) {
      e.preventDefault();
      b.click();
    }
  }
});

render();
