// CodeClub Arena Mini App. No build step: plain ES modules, DOM built with textContent only (no innerHTML on user data).
const tg = window.Telegram && window.Telegram.WebApp;
if (tg) {
  try { tg.ready(); tg.expand(); } catch { /* optional */ }
  document.documentElement.dataset.scheme = tg.colorScheme || 'dark';
}

// Resilient iOS Telegram / browser auth resolution:
// 1. #auth=<browserToken> from bot's "Open in Browser" button (persisted in localStorage)
// 2. tg.initData (standard Mini App)
// 3. #tgWebAppData=... or ?tgWebAppData=... or sessionStorage (iOS WKWebView fallback)
const STORAGE_BR = 'cc_browser_token';
const STORAGE_TMA = 'cc_tma_init_data';

function extractAuth() {
  try {
    const hash = location.hash ? location.hash.slice(1) : '';
    const hp = new URLSearchParams(hash);
    const brFromHash = hp.get('auth');
    if (brFromHash && brFromHash.startsWith('br.')) {
      try { sessionStorage.setItem(STORAGE_BR, brFromHash); } catch { /* ignore */ }
      try { history.replaceState(null, '', location.pathname + location.search); } catch { /* ignore */ }
      return { kind: 'bearer', token: brFromHash };
    }

    const tmaDirect = tg && tg.initData;
    if (tmaDirect) {
      try { sessionStorage.setItem(STORAGE_TMA, tmaDirect); } catch { /* ignore */ }
      return { kind: 'tma', token: tmaDirect };
    }

    const tmaFromHash = hp.get('tgWebAppData');
    if (tmaFromHash) {
      try { sessionStorage.setItem(STORAGE_TMA, tmaFromHash); } catch { /* ignore */ }
      return { kind: 'tma', token: tmaFromHash };
    }

    const sp = new URLSearchParams(location.search);
    const tmaFromSearch = sp.get('tgWebAppData');
    if (tmaFromSearch) {
      try { sessionStorage.setItem(STORAGE_TMA, tmaFromSearch); } catch { /* ignore */ }
      return { kind: 'tma', token: tmaFromSearch };
    }

    const tgStored = sessionStorage.getItem('__telegram__initParams');
    if (tgStored) {
      const parsed = JSON.parse(tgStored);
      if (parsed && parsed.tgWebAppData) return { kind: 'tma', token: parsed.tgWebAppData };
    }

    const cachedTma = sessionStorage.getItem(STORAGE_TMA);
    if (cachedTma) return { kind: 'tma', token: cachedTma };

    const cachedBr = sessionStorage.getItem(STORAGE_BR);
    if (cachedBr) return { kind: 'bearer', token: cachedBr };
  } catch { /* storage blocked */ }
  return null;
}

const root = document.getElementById('app');
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const ATTEMPT_MULT = [1, 0.6, 0.3];
const HINT_PEN = [0, 0.1, 0.2, 0.4];

// ---------- tiny DOM helper ----------
const h = (tag, props, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
};

const ICONS = {
  home: '<path d="M3 11l9-8 9 8v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
  learn: '<path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z"/><path d="M4 21V5"/>',
  play: '<path d="M8 7l-5 5 5 5M16 7l5 5-5 5M14 4l-4 16"/>',
  ranks: '<path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0zM7 6H4v1a3 3 0 0 0 3 3M17 6h3v1a3 3 0 0 1-3 3"/>',
  event: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.2"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  flame: '<path d="M12 3c1 4 5 5 5 10a5 5 0 0 1-10 0c0-2 1-3 2-4 0 2 1 3 2 3 0-3-1-5 1-9z"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/>',
};
const icon = (name, size = 22) => {
  const s = h('span', { class: 'ico' });
  s.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
  return s;
};

// ---------- state ----------
const S = {
  auth: extractAuth(),
  botUsername: null,
  ev: null, // event screen data (from /event)
  evInput: '',
  evScanInput: '',
  evScanning: false,
  evCamErr: '',
  me: null,
  myQr: null,
  tab: 'home',
  view: 'tab', // tab | question | result
  catalog: null,
  learnTrack: null,
  q: null,
  qLang: null,
  qEmpty: null,
  selected: null,
  wrong: [],
  tip: null,
  result: null,
  overlay: false,
  board: null,
  behind: null,
  rankMode: 'top',
  busy: false,
  gate: null,
  friends: null,
  meet: null,
  sugg: null,
  sent: new Set(),
};

// ---------- api ----------
async function api(path, body) {
  const auth = S.auth || extractAuth();
  if (auth) S.auth = auth;
  const authHeader = auth ? `${auth.kind} ${auth.token}` : '';
  const res = await fetch('/api/v1' + path, {
    method: body ? 'POST' : 'GET',
    headers: { authorization: authHeader, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && S.auth && S.auth.kind === 'bearer') {
      try { sessionStorage.removeItem(STORAGE_BR); } catch { /* ignore */ }
    }
    const e = new Error(data.error || 'request_failed');
    e.status = res.status;
    e.code = data.error;
    throw e;
  }
  return data;
}

// ---------- helpers ----------
const tierOfXp = (xp) => {
  let t = S.me.badges[0].name;
  for (const b of S.me.badges) if (xp >= b.minXp) t = b.name;
  return t;
};
const bandFrac = (xp) => {
  const bs = S.me.badges;
  let i = 0;
  bs.forEach((b, n) => { if (xp >= b.minXp) i = n; });
  const next = bs[i + 1];
  return next ? (xp - bs[i].minXp) / (next.minXp - bs[i].minXp) : 1;
};
const potentialXp = (q) => {
  const attempt = Math.min(3, 3 - q.attemptsLeft + 1);
  return Math.max(1, Math.round(q.xpReward * ATTEMPT_MULT[attempt - 1] * (1 - HINT_PEN[Math.min(q.hintsUsed, 3)])));
};
const haptic = (kind) => {
  try {
    if (!tg || !tg.HapticFeedback) return;
    if (kind === 'ok' || kind === 'error') tg.HapticFeedback.notificationOccurred(kind === 'ok' ? 'success' : 'error');
    else tg.HapticFeedback.impactOccurred('light');
  } catch { /* optional */ }
};
const toast = (msg) => {
  document.querySelectorAll('.toast').forEach((x) => x.remove());
  const t = h('div', { class: 'toast', role: 'status' }, msg);
  document.body.append(t);
  setTimeout(() => t.remove(), 2400);
};
const msgFor = (e) =>
  e.code === 'slow_down' ? 'Slow down a little.' : e.status === 401 ? 'Session expired. Open the app again from the bot.' : 'Something went wrong. Try again.';

const bar = (frac, thin) =>
  h('div', { class: 'bar' + (thin ? ' thin' : ''), role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.round(frac * 100) },
    h('i', { style: `width:${Math.round(Math.min(1, Math.max(0, frac)) * 100)}%` }));
const chip = (tier) => h('span', { class: 'chip', 'data-tier': tier }, tier);

const brandHeader = () =>
  h('div', { class: 'brandbar' },
    h('img', { class: 'brand-logo', src: '/static/assets/logo.jpg', alt: 'CodeClub logo' }),
    h('span', { class: 'brand-name' }, 'CodeClub Arena'));

// ---------- syntax highlight ----------
const KEYWORDS = 'const|let|var|function|return|if|else|for|while|import|from|export|def|class|in|of|new|async|await|print|None|True|False|try|catch|except|with|as|throw|SELECT|FROM|WHERE|INSERT|UPDATE|DELETE|JOIN|ORDER|BY|GROUP|AND|OR|NOT|NULL';
function highlight(code, lang) {
  const hash = /^(python|py|bash|sh|shell|yaml)$/i.test(lang);
  const comment = hash ? '#[^\\n]*' : '\\/\\/[^\\n]*|<!--[\\s\\S]*?-->|\\/\\*[\\s\\S]*?\\*\\/';
  const re = new RegExp(`(${comment})|("(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*'|\`(?:\\\\.|[^\`\\\\])*\`)|(<\\/?[A-Za-z][\\w-]*)|\\b(${KEYWORDS})\\b|\\b(\\d+(?:\\.\\d+)?)\\b`, 'g');
  const frag = document.createDocumentFragment();
  let last = 0;
  for (const m of code.matchAll(re)) {
    if (m.index > last) frag.append(code.slice(last, m.index));
    const cls = m[1] ? 'c' : m[2] ? 's' : m[3] ? 't' : m[4] ? 'k' : 'n';
    frag.append(h('span', { class: cls }, m[0]));
    last = m.index + m[0].length;
  }
  if (last < code.length) frag.append(code.slice(last));
  return frag;
}

// ---------- screens ----------
function gateScreen(title, text, retry) {
  const botUrl = S.botUsername ? `https://t.me/${encodeURIComponent(S.botUsername)}?start=play` : null;
  return h('main', { class: 'gate' },
    h('img', { class: 'gate-logo', src: '/static/assets/logo.jpg', alt: 'CodeClub Arena' }),
    h('h1', null, title),
    h('p', { class: 'muted' }, text),
    botUrl ? h('a', { class: 'btn primary', href: botUrl }, 'Open in Telegram Bot') : null,
    retry ? h('button', { class: 'btn ghost', onclick: () => { S.gate = null; S.me = null; boot(); } }, 'Try again') : null);
}

function qrPassCard() {
  const q = S.myQr;
  if (!q) {
    return h('section', { class: 'card' },
      h('div', { class: 'card-head' },
        h('div', null, h('h3', { class: 'sub' }, '🪪 Club QR Pass'), h('p', { class: 'muted small' }, 'Players scan this in events when they find you.')),
        h('button', { class: 'btn primary small', onclick: loadMyQr }, 'Show QR')));
  }
  return h('section', { class: 'card qr-card' },
    h('div', { class: 'card-head', style: 'width:100%' },
      h('h3', { class: 'sub' }, '🪪 Your Profile QR Pass'),
      h('button', { class: 'btn ghost small', onclick: loadMyQr }, 'Refresh QR')),
    h('div', { class: 'qr-wrap' }, h('img', { class: 'qr-img', src: q.qrDataUrl, alt: 'Member QR Code' })),
    h('div', { class: 'qr-token' }, q.token),
    h('p', { class: 'small muted' }, 'Rotates automatically after someone finds & scans you in an event so you can keep networking.'));
}

function homeScreen() {
  const m = S.me;
  const a = m.active;
  return h('main', { class: 'screen' },
    brandHeader(),
    h('header', { class: 'top' },
      h('div', { class: 'avatar' }, m.name.trim().charAt(0).toUpperCase()),
      h('div', { class: 'who' }, h('h1', null, m.name), h('p', { class: 'muted' }, 'Batch ' + m.batchYear)),
      h('div', { class: 'streak', title: 'Daily streak' }, icon('flame', 16), m.streak ? `${m.streak} day${m.streak === 1 ? '' : 's'}` : 'No streak yet')),
    eventCard(),
    h('section', { class: 'plate', 'aria-label': 'Your badge' },
      h('div', null, h('div', { class: 'plate-tier' }, m.badge), h('div', { class: 'plate-level' }, 'Level ' + m.level)),
      h('div', { class: 'plate-xp' }, h('strong', null, m.xp.toLocaleString()), h('span', null, 'XP')),
      bar(m.band),
      m.pendingBadge ? h('p', { class: 'plate-next' }, `${m.pendingBadge} earned. Meet a club admin to unlock it.`) : null,
      h('p', { class: 'plate-next' }, m.next ? `${m.next.remaining.toLocaleString()} XP to ${m.next.next}` : 'You reached the top tier')),
    a
      ? h('section', { class: 'card' },
          h('div', { class: 'card-head' }, h('h3', { class: 'sub' }, a.name), chip(tierOfXp(a.xp))),
          bar(bandFrac(a.xp), true),
          h('button', { class: 'btn primary block', onclick: () => startQuestion() }, 'Continue ' + a.name))
      : h('section', { class: 'card' },
          h('h3', { class: 'sub' }, 'Pick what to learn'),
          h('p', { class: 'muted' }, 'Choose a track and a language. You can switch any time and keep your progress.'),
          h('button', { class: 'btn primary block', onclick: () => go('learn') }, 'Choose a language')),
    qrPassCard(),
    m.languages.length
      ? h('section', { class: 'card' },
          h('h3', { class: 'sub' }, 'Your languages'),
          h('div', { class: 'list' }, m.languages.map((l) =>
            h('div', { class: 'row', 'data-tier': l.badge },
              h('div', { class: 'grow' }, h('span', { class: 'name' }, l.name), bar(bandFrac(l.xp), true)),
              chip(l.badge)))))
      : null);
}

const TRACK_BLURB = {
  'Full Stack': 'Build websites and web apps.',
  Cyber: 'Understand networks and defend systems.',
  AI: 'Work with data, models and machine learning.',
};

function learnScreen() {
  if (!S.catalog) return h('main', { class: 'screen' }, h('div', { class: 'skel' }), h('div', { class: 'skel' }));
  if (!S.learnTrack) {
    return h('main', { class: 'screen' },
      h('h2', { class: 'title' }, 'What do you want to learn?'),
      h('div', { class: 'list' }, S.catalog.tracks.map((t) =>
        h('button', { class: 'card tap', onclick: () => { S.learnTrack = t.id; haptic(); render(); } },
          h('h3', { class: 'sub' }, t.name),
          h('p', { class: 'muted' }, TRACK_BLURB[t.name] || ''),
          h('p', { class: 'small muted' }, t.languages.map((l) => l.name).join(', '))))));
  }
  const t = S.catalog.tracks.find((x) => x.id === S.learnTrack);
  return h('main', { class: 'screen' },
    h('div', { class: 'card-head' },
      h('h2', { class: 'title' }, t.name),
      h('button', { class: 'btn ghost small', onclick: () => { S.learnTrack = null; render(); } }, 'All tracks')),
    h('div', { class: 'list' }, t.languages.map((l) =>
      h('button', { class: 'row', 'data-tier': l.badge, disabled: l.questions === 0 || S.busy, onclick: () => chooseLanguage(l.id) },
        h('div', { class: 'grow' },
          h('span', { class: 'name' }, l.name),
          l.questions === 0 ? h('span', { class: 'small' }, 'No questions yet') : h('span', { class: 'small' }, l.xp ? `Level ${l.level}, ${l.xp} XP` : 'Not started'),
          l.xp ? bar(bandFrac(l.xp), true) : null),
        l.xp ? chip(l.badge) : null))));
}

function questionScreen() {
  if (S.qEmpty) {
    const e = S.qEmpty;
    return h('main', { class: 'screen' },
      h('div', { class: 'empty' },
        h('h2', { class: 'title' }, e.reason === 'no_context' ? 'Pick a language first' : 'No new questions here right now'),
        h('p', null, e.reason === 'no_context' ? 'Choose what you want to learn to get a question.' : `You have seen every question in ${e.language ? e.language.name : 'this language'}. New ones are added regularly. Try another language meanwhile.`),
        h('button', { class: 'btn primary', onclick: () => { S.view = 'tab'; go('learn'); } }, 'Choose a language')));
  }
  const q = S.q;
  const nextPen = q.hintsUsed < q.hintsTotal ? Math.round(HINT_PEN[Math.min(q.hintsUsed + 1, 3)] * 100) : null;
  return h('main', { class: 'screen flow guard', 'data-tier': q.tier },
    h('div', { class: 'qhead' },
      h('div', { class: 'qmeta' }, h('span', { class: 'chip' }, q.tier), h('span', { class: 'muted' }, S.qLang || '')),
      h('div', { class: 'qmeta' },
        h('span', { class: 'pips', role: 'img', 'aria-label': `${q.attemptsLeft} attempts left` }, [1, 2, 3].map((n) => h('b', { class: n <= q.attemptsLeft ? '' : 'off' }))),
        h('span', { class: 'stake', title: 'XP you earn if you are right now' }, `+${potentialXp(q)} XP`))),
    h('p', { class: 'prompt' }, q.prompt),
    q.hintsShown.length || S.tip
      ? h('div', { class: 'list' },
          S.tip ? h('div', { class: 'note' }, h('b', null, 'Concept'), h('span', null, S.tip)) : null,
          q.hintsShown.map((t, i) => h('div', { class: 'note' }, h('b', null, `Hint ${i + 1}`), h('span', null, t))))
      : null,
    h('div', { class: 'opts', role: 'group', 'aria-label': 'Answers' }, q.options.map((o, i) => {
      const wrong = S.wrong.includes(o.idx);
      return h('button', { class: 'opt' + (wrong ? ' wrong' : ''), 'aria-pressed': S.selected === o.idx, disabled: wrong || S.busy,
        onclick: () => { S.selected = o.idx; haptic(); render(); } },
        h('span', { class: 'letter' }, 'ABCDEF'[i]), h('span', { class: 'text' }, o.text));
    })),
    h('div', { class: 'helpers' },
      q.hasTip && !S.tip ? h('button', { class: 'btn ghost small', onclick: showTip }, 'Concept tip (free)') : null,
      nextPen !== null ? h('button', { class: 'btn ghost small', disabled: S.busy, onclick: takeHint }, `Hint (−${nextPen}% XP)`) : null),
    timerLine(),
    h('div', { class: 'actionbar' },
      h('button', { class: 'btn primary', disabled: S.selected === null || S.busy || readLeft() > 0, onclick: submitAnswer }, readLeft() > 0 ? 'Read the question…' : 'Check answer')));
}

function resultScreen() {
  const r = S.result;
  const xpEl = h('div', { class: 'gain' }, r.correct ? `+${r.xpGain} XP` : '+0 XP');
  if (r.correct && !reduced) countUp(xpEl, r.xpGain);
  return h('main', { class: 'screen flow', 'data-tier': r.badge },
    h('div', { class: 'verdict ' + (r.correct ? 'ok' : 'no') },
      h('h2', null, r.correct ? 'Correct' : 'Not this time'),
      !r.correct ? h('p', null, 'The answer was ', h('strong', { style: 'font-family:var(--mono)' }, r.answer)) : null,
      xpEl,
      r.late ? h('p', { class: 'muted small' }, 'Late answer: half XP') : null),
    h('section', { class: 'plate', style: 'grid-template-columns:1fr auto' },
      h('div', null, h('div', { class: 'plate-tier', style: 'font-size:26px' }, r.badge), h('div', { class: 'plate-level' }, 'Level ' + r.level)),
      h('div', { class: 'plate-xp' }, h('strong', null, r.xp.toLocaleString()), h('span', null, 'XP')),
      bar(r.band),
      h('p', { class: 'plate-next' }, r.next ? `${r.next.remaining.toLocaleString()} XP to ${r.next.next}` : 'Top tier')),
    h('div', { class: 'stats' },
      h('div', { class: 'stat' }, h('strong', null, r.behind), h('span', null, `behind you in ${r.language}`)),
      h('div', { class: 'stat' }, h('strong', null, r.ahead), h('span', null, 'ahead of you')),
      h('div', { class: 'stat' }, h('strong', null, r.solved), h('span', null, 'solved this'))),
    r.friendPrompt && r.friendPrompt.length ? friendCard(r.friendPrompt) : null,
    r.snippet
      ? h('section', { class: 'card' },
          h('div', { class: 'card-head' },
            h('h3', { class: 'sub' }, 'See it in code'),
            h('button', { class: 'btn ghost small', onclick: () => copyCode(r.snippet.code), 'aria-label': 'Copy code' }, icon('copy', 16), ' Copy')),
          h('pre', { class: 'code' }, h('code', null, highlight(r.snippet.code, r.snippet.lang))),
          r.snippet.note ? h('div', { class: 'note' }, h('b', null, 'How it fits'), h('span', null, r.snippet.note)) : null)
      : null,
    h('div', { class: 'actionbar' },
      h('button', { class: 'btn primary', onclick: () => startQuestion() }, 'Next question'),
      h('button', { class: 'btn ghost', onclick: () => { S.view = 'tab'; S.tab = 'home'; render(); } }, 'Back to home')));
}

function overlayEl() {
  const r = S.result;
  return h('div', { class: 'overlay', 'data-tier': r.badge, role: 'dialog', 'aria-label': 'New badge' },
    h('section', { class: 'plate' }, h('div', { class: 'plate-tier' }, r.badge), h('div', { class: 'plate-level' }, 'Level ' + r.level)),
    h('h2', null, `You reached ${r.badge}`),
    r.unlocked.length ? h('p', { class: 'muted' }, r.unlocked.join(', ') + (r.unlocked.length > 1 ? ' are unlocked.' : ' is unlocked.')) : null,
    h('button', { class: 'btn primary', onclick: () => { S.overlay = false; render(); } }, 'Keep going'));
}

// ---------- event game (hidden person + QR verification) ----------
function eventCard() {
  const e = S.me && S.me.event;
  if (!e || e.comingSoon) {
    return h('button', { class: 'card tap evcard', onclick: openEvent },
      h('div', { class: 'card-head' }, h('h3', { class: 'sub' }, '🎯 ' + (e ? e.name : 'Event Game')), h('span', { class: 'tag' }, 'Coming Soon')),
      h('p', { class: 'muted' }, 'Admins will launch the next event game shortly. Stay tuned!'));
  }
  const line = !e.joined
    ? 'A hidden person is waiting. Tap to join and play now.'
    : !e.finished
      ? 'It is live. Solve your puzzle to unlock clues.'
      : e.verified
        ? 'You verified your match! Tap to meet someone new.'
        : 'Puzzles solved! Find your person and scan their QR pass.';
  return h('button', { class: 'card tap evcard', onclick: openEvent },
    h('div', { class: 'card-head' }, h('h3', { class: 'sub' }, '🎯 ' + e.name), h('span', { class: 'tag' }, 'Live')),
    h('p', { class: 'muted' }, line));
}

function promptNode(blocks) {
  const wrap = h('div', { class: 'evprompt' });
  let p = null;
  for (const b of blocks || []) {
    if (b.t === 'pre') { p = null; wrap.append(h('pre', { class: 'code' }, h('code', null, b.v))); continue; }
    const fresh = p === null;
    if (fresh) { p = h('p', { class: 'ptext' }); wrap.append(p); }
    if (b.t === 'code') p.append(h('code', { class: 'ic' }, b.v));
    else if (b.t === 'b') p.append(h('b', null, b.v));
    else p.append(document.createTextNode(fresh ? b.v.replace(/^\n+/, '') : b.v));
  }
  return wrap;
}

function eventScreen() {
  const v = S.ev;
  if (!v) return h('main', { class: 'screen' }, h('div', { class: 'skel' }), h('div', { class: 'skel' }));
  if (v.failed) {
    return h('main', { class: 'screen' }, h('div', { class: 'empty' },
      h('h2', { class: 'title' }, "Couldn't load the game"),
      h('p', null, v.setup
        ? 'The event tables are not set up in the database yet. An admin must run the database migration (npm run db:migrate), then reopen this screen.'
        : 'Could not load the event right now. Tap Try again below.'),
      h('button', { class: 'btn primary', onclick: () => { S.ev = null; render(); loadEvent(); } }, 'Try again')));
  }
  if (v.state === 'coming_soon' || v.none) {
    return h('main', { class: 'screen' },
      h('div', { class: 'empty' },
        h('span', { class: 'tag' }, 'Coming Soon'),
        h('h2', { class: 'title' }, '⏳ ' + (v.event ? v.event.name : 'Club Event Hunt')),
        h('p', null, 'This event has not started yet. Once a club admin starts the event, you can join, solve puzzles, and scan QR passes to network.'),
        v.event && v.event.meetNote ? h('p', { class: 'small muted' }, '📍 ' + v.event.meetNote) : null,
        h('button', { class: 'btn primary', onclick: () => { S.ev = null; render(); loadEvent(); } }, 'Check status')));
  }
  const head = [
    h('h2', { class: 'title' }, '🎯 ' + v.event.name),
    v.event.meetNote ? h('p', { class: 'muted' }, '📍 ' + v.event.meetNote) : null,
  ];

  if (v.state === 'join') {
    return h('main', { class: 'screen' }, head,
      h('section', { class: 'card' },
        h('h3', { class: 'sub' }, 'Find your hidden person'),
        h('p', null, 'Solve the puzzles to unlock anonymous clues, find your person in real life, and scan their Profile QR Pass to validate and meet someone new!'),
        h('div', { class: 'note' }, h('b', null, 'How it works'),
          h('span', null, 'You are paired with someone of your own gender. Their name stays hidden until you meet them and scan their rotating Profile QR Pass.')),
        h('button', { class: 'btn primary block', disabled: S.busy, onclick: joinEventNow }, S.busy ? 'Joining…' : 'Join and play now')));
  }
  if (v.state === 'no_partner') {
    return h('main', { class: 'screen' }, head,
      h('div', { class: 'empty' }, h('h3', { class: 'sub' }, 'You solved everything!'),
        h('p', null, 'Nobody else of your group has joined yet, so your hidden person is not here yet. You will get clues in the bot the moment they join.'),
        h('button', { class: 'btn ghost', onclick: loadEvent }, 'Check again')));
  }
  if (v.state === 'hunt') {
    const c = v.clues;
    return h('main', { class: 'screen' }, head,
      h('section', { class: 'card' },
        h('div', { class: 'card-head' },
          h('h3', { class: 'sub' }, `🕵️ Round ${v.round || 1} — Find Your Person`),
          h('span', { class: 'tag' }, 'Name hidden')),
        h('p', { class: 'muted' }, 'Use these clues to find them in person, then scan their Profile QR Pass to verify!'),
        c ? h('div', { class: 'clue-grid' },
          h('div', { class: 'clue-box' }, h('span', null, 'Batch Year'), h('strong', null, `${c.batchYear} E.C.`)),
          h('div', { class: 'clue-box' }, h('span', null, 'Track'), h('strong', null, c.track)),
          c.language ? h('div', { class: 'clue-box' }, h('span', null, 'Language'), h('strong', null, c.language)) : null,
          h('div', { class: 'clue-box' }, h('span', null, 'Badge Tier'), h('strong', null, c.badge))) : null),
      h('section', { class: 'card' },
        h('div', { class: 'card-head' },
          h('h3', { class: 'sub' }, '📷 Scan Their Profile QR Pass'),
          S.evScanning ? h('span', { class: 'tag' }, 'Live') : null),
        h('div', { class: 'ev-cam-box' },
          S.evScanning
            ? [h('video', { id: 'ev-sc-video', playsinline: true, muted: true, autoplay: true }), h('div', { class: 'ev-reticle' })]
            : h('div', { class: 'ev-cam-idle' },
                h('strong', null, 'Ready to validate'),
                h('span', null, 'Open camera to scan their Profile QR code, upload a photo, or paste their token.'))),
        S.evCamErr ? h('div', { class: 'ev-err', role: 'alert' }, S.evCamErr) : null,
        h('div', { class: 'ev-scan-btns' },
          tg && typeof tg.showScanQrPopup === 'function'
            ? h('button', { class: 'btn primary small', onclick: openTgQrScanner }, '⚡ Quick QR Scan')
            : null,
          S.evScanning
            ? h('button', { class: 'btn ghost small', onclick: () => { stopEvCamera(); render(); } }, 'Stop Camera')
            : h('button', { class: 'btn primary small', onclick: startEvCamera }, 'Scan QR Camera'),
          h('label', { class: 'btn ghost small ev-file-btn' }, 'Upload QR Photo',
            h('input', { type: 'file', accept: 'image/*', capture: 'environment', onchange: handleEvQrImage }))),
        h('div', { class: 'ev-answer-bar ev-answer-row' },
          h('input', { id: 'ev-scan-input', class: 'input', type: 'text', value: S.evScanInput, placeholder: 'Or paste their QR token', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', enterkeyhint: 'send',
            oninput: (e) => { S.evScanInput = e.target.value; },
            onkeydown: (e) => { if (e.key === 'Enter') sendEventScan(S.evScanInput); } }),
          h('button', { class: 'btn primary', disabled: S.busy, onclick: () => sendEventScan(S.evScanInput) }, S.busy ? 'Validating…' : 'Validate QR'))));
  }
  if (v.state === 'done') {
    const r = v.reveal;
    return h('main', { class: 'screen' }, head,
      h('section', { class: 'plate reveal' },
        h('div', { class: 'plate-level' }, 'QR Verified · Match Confirmed!'),
        r ? h('div', { class: 'reveal-name' }, r.name) : h('div', { class: 'reveal-name' }, 'Ask an admin'),
        r ? h('div', { class: 'plate-next' }, 'Batch ' + r.batchYear + ' E.C. · +50 XP Networking Bonus') : h('div', { class: 'plate-next' }, 'That person is no longer available.')),
      h('p', null, 'You both earned +50 XP for networking, and their Profile QR Pass rotated automatically. Ready for your next hidden match?'),
      h('p', { class: 'small muted' }, `People verified so far: ${v.rounds || 1}. Seen anytime in Profile.`),
      h('button', { class: 'btn primary block', disabled: S.busy, onclick: nextRoundNow }, 'Continue to next person'));
  }
  // play (inline answer box + keyboard-safe scrolling so both puzzle & input stay visible on mobile)
  return h('main', { class: 'screen' }, head,
    h('div', { class: 'evsteps', role: 'img', 'aria-label': `Stage ${v.stage} of ${v.total}` },
      Array.from({ length: v.total }, (_, i) => h('b', { class: i < v.stage ? 'on' : '' }))),
    h('section', { class: 'card ev-puzzle-card' },
      h('h3', { class: 'sub' }, `${v.round > 1 ? 'Round ' + v.round + ' · ' : ''}Stage ${v.stage} of ${v.total} · ${v.title}`),
      promptNode(v.blocks)),
    h('section', { class: 'card ev-answer-bar ev-answer-row' },
      h('input', { id: 'ev-answer-input', class: 'input', type: 'text', value: S.evInput, placeholder: 'Type your answer', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', enterkeyhint: 'send', 'aria-label': 'Your answer',
        oninput: (e) => { S.evInput = e.target.value; },
        onkeydown: (e) => { if (e.key === 'Enter') sendEventAnswer(); } }),
      h('button', { class: 'btn primary', disabled: S.busy, onclick: sendEventAnswer }, S.busy ? 'Checking…' : 'Check answer')));
}

function playScreen() {
  const m = S.me;
  return h('main', { class: 'screen' },
    h('h2', { class: 'title' }, 'Play'),
    h('div', { class: 'list' },
      eventCard(),
      h('div', { class: 'lockcard', 'data-tier': 'Bronze' },
        h('div', { class: 'grow' }, h('strong', null, 'Solo quiz'), h('span', { class: 'small muted' }, 'Answer questions at your own pace.')),
        h('button', { class: 'btn primary small', onclick: () => (m.active ? startQuestion() : go('learn')) }, 'Start')),
      m.features.map((f) =>
        h('div', { class: 'lockcard' + (f.unlocked ? '' : ' locked'), 'data-tier': f.minBadge },
          h('div', { class: 'grow' },
            h('strong', null, f.label),
            h('span', { class: 'small muted' }, f.unlocked ? 'Unlocked. Launching soon.' : `Reach ${f.minBadge} to unlock. ${f.xpToUnlock.toLocaleString()} XP to go.`)),
          f.unlocked ? h('span', { class: 'tag' }, 'Soon') : icon('lock', 20)))));
}

function ranksScreen() {
  const top = S.rankMode === 'top';
  const data = top ? S.board : S.behind;
  const list = !data
    ? [h('div', { class: 'skel' }), h('div', { class: 'skel' })]
    : data.rows.length === 0
      ? [h('div', { class: 'empty' }, h('p', null, top ? 'Nobody here yet.' : data.reason === 'no_context' ? 'Pick a language to see who is behind you.' : 'Nobody in your group is behind you in this language yet.'))]
      : data.rows.map((r) =>
          h('div', { class: 'row' + (r.me ? ' me' : ''), 'data-tier': r.badge },
            top ? h('span', { class: 'rank' }, r.rank) : null,
            h('div', { class: 'grow' }, h('span', { class: 'name' }, r.name + (r.me ? ' (you)' : '')), h('span', { class: 'small' }, 'Batch ' + r.batchYear)),
            chip(r.badge), h('span', { class: 'xpnum' }, r.xp.toLocaleString())));
  return h('main', { class: 'screen' },
    h('h2', { class: 'title' }, 'Ranks'),
    h('div', { class: 'seg', role: 'group' },
      h('button', { 'aria-pressed': top, onclick: () => setRankMode('top') }, 'Top 20'),
      h('button', { 'aria-pressed': !top, onclick: () => setRankMode('behind') }, 'Behind me')),
    top && S.board ? h('p', { class: 'muted' }, `You are ${S.board.rank} of ${S.board.size} in your group.`) : null,
    h('div', { class: 'list' }, list));
}

function profileScreen() {
  const m = S.me;
  const reached = (b) => m.xp >= b.minXp;
  const toggle = (label, key) =>
    h('div', { class: 'toggle' }, h('span', null, label),
      h('button', { class: 'switch', role: 'switch', 'aria-checked': m.privacy[key], 'aria-label': label, onclick: () => savePrivacy(key) }));
  return h('main', { class: 'screen' },
    h('header', { class: 'top' },
      h('div', { class: 'avatar' }, m.name.trim().charAt(0).toUpperCase()),
      h('div', { class: 'who' }, h('h1', null, m.name), h('p', { class: 'muted' }, 'Batch ' + m.batchYear)),
      chip(m.badge)),
    qrPassCard(),
    h('section', { class: 'card' },
      h('h3', { class: 'sub' }, 'Badge path'),
      h('div', { class: 'path' }, m.badges.map((b) =>
        h('div', { class: 'step' + (reached(b) ? ' done' : ''), 'data-tier': b.name }, h('span', { class: 'dot' }), h('span', null, b.name), h('span', { class: 'small muted', style: 'margin-left:auto' }, b.minXp.toLocaleString() + ' XP'))))),
    friendsSection(),
    meetSection(),
    h('section', { class: 'card' },
      h('h3', { class: 'sub' }, 'Privacy'),
      toggle('Show my name to other members', 'showName'),
      toggle('Allow members to contact me', 'allowDm')),
    h('section', { class: 'card' },
      h('h3', { class: 'sub' }, 'How it works'),
      h('div', { class: 'list' },
        faq('How do I earn XP?', 'Each correct answer gives XP. You get full XP on the first try, 60% on the second and 30% on the third.'),
        faq('What do hints cost?', 'Hint 1 costs 10% of the XP, hint 2 costs 20% and hint 3 costs 40%. The concept tip is always free.'),
        faq('What unlocks multiplayer?', 'Your badge. Check the Play tab to see what each tier unlocks.'),
        faq('Who can see me?', 'Names, rankings and help lists only show members of your own group. Other members only ever see anonymous counts.')),
      h('a', { class: 'btn ghost block', href: '/terms', target: '_blank', rel: 'noopener' }, 'Terms, Partners & Sponsor Agreement')));
}
const grow = (name, batch) => h('div', { class: 'grow' }, h('span', { class: 'name' }, name), h('span', { class: 'small' }, 'Batch ' + batch));

const personRow = (p) =>
  h('div', { class: 'row', 'data-tier': p.badge },
    grow(p.name, p.batchYear),
    chip(p.badge),
    S.sent.has(p.id) ? h('span', { class: 'tag' }, 'Sent') : h('button', { class: 'btn ghost small', onclick: () => addFriend(p.id) }, 'Add'));

function friendCard(people) {
  return h('section', { class: 'card' },
    h('h3', { class: 'sub' }, 'Meet people in your group'),
    h('p', { class: 'muted' }, 'Send a request. If they accept, you can see each other\u2019s contact when they allow it.'),
    h('div', { class: 'list' }, people.map(personRow)));
}

function meetSection() {
  const rows = S.meet;
  const ev = S.me && S.me.event;
  const act = !ev || ev.comingSoon ? null
    : !ev.joined ? h('button', { class: 'btn primary block', onclick: () => go('event') }, 'Join the event game')
    : !ev.finished ? h('button', { class: 'btn primary block', onclick: () => go('event') }, 'Continue your puzzle')
    : !ev.verified ? h('button', { class: 'btn primary block', onclick: () => go('event') }, 'Scan QR to verify match')
    : h('button', { class: 'btn primary block', disabled: S.busy, onclick: nextRoundNow }, 'Continue to next person');
  if (!rows) return h('section', { class: 'card' }, h('h3', { class: 'sub' }, 'People you can meet'), h('div', { class: 'skel' }));
  return h('section', { class: 'card' },
    h('h3', { class: 'sub' }, 'People you can meet'),
    rows.length
      ? h('div', { class: 'list' }, rows.map((p) =>
          h('div', { class: 'row' },
            grow(p.name, p.batchYear),
            h('span', { class: 'small muted' }, p.eventName),
            S.sent.has(p.id) ? h('span', { class: 'tag' }, 'Sent') : h('button', { class: 'btn ghost small', onclick: () => addFriend(p.id) }, 'Add friend'))))
      : h('p', { class: 'muted' }, 'Solve an event game to reveal someone from your group. They show up here so you can find them and meet up.'),
    act);
}

function friendsSection() {
  const f = S.friends;
  if (!f) return h('section', { class: 'card' }, h('h3', { class: 'sub' }, 'Friends'), h('div', { class: 'skel' }));
  return h('section', { class: 'card' },
    h('h3', { class: 'sub' }, 'Friends'),
    f.incoming.length
      ? h('div', { class: 'list' }, h('p', { class: 'muted' }, 'Requests for you'),
          f.incoming.map((r) =>
            h('div', { class: 'row', 'data-tier': r.badge },
              grow(r.name, r.batchYear),
              h('div', { class: 'btns' },
                h('button', { class: 'btn primary small', onclick: () => respondFriend(r.requestId, true) }, 'Accept'),
                h('button', { class: 'btn ghost small', onclick: () => respondFriend(r.requestId, false) }, 'Decline')))))
      : null,
    f.friends.length
      ? h('div', { class: 'list' }, f.friends.map((fr) =>
          h('div', { class: 'row', 'data-tier': fr.badge },
            grow(fr.name, fr.batchYear),
            h('div', { class: 'btns' },
              fr.contact ? h('button', { class: 'btn ghost small', onclick: () => openContact(fr.contact) }, '@' + fr.contact) : h('span', { class: 'small' }, 'Contact private'),
              h('button', { class: 'btn ghost small', 'aria-label': 'Remove friend', onclick: () => removeFriendAsk(fr.friendshipId) }, 'Remove')))))
      : h('p', { class: 'muted' }, 'No friends yet. You will be offered people from your group as you play.'),
    h('button', { class: 'btn ghost block', onclick: findPeople }, 'Find people'),
    S.sugg ? h('div', { class: 'list' }, S.sugg.length ? S.sugg.map(personRow) : h('p', { class: 'muted' }, 'No one new to suggest right now.')) : null);
}

const faq = (q, a) => h('details', null, h('summary', null, q), h('p', null, a));

// ---------- actions ----------
function countUp(el, to) {
  const t0 = performance.now();
  const step = (t) => {
    const p = Math.min(1, (t - t0) / 700);
    el.textContent = `+${Math.round(to * (1 - Math.pow(1 - p, 3)))} XP`;
    if (p < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

async function copyCode(code) {
  try { await navigator.clipboard.writeText(code); toast('Copied'); } catch { toast('Press and hold the code to copy it'); }
}

async function loadMyQr() {
  try { S.myQr = await api('/my-qr'); render(); } catch (e) { toast(msgFor(e)); }
}

async function loadMeet() {
  try { S.meet = (await api('/meetups')).rows; } catch { S.meet = []; }
  render();
}
async function nextRoundNow() {
  if (S.busy) return;
  S.busy = true; render();
  try {
    const r = await api('/event/next', {});
    if (r.result === 'started') { haptic('ok'); toast('New person, new puzzle!'); S.busy = false; return go('event'); }
    const msg =
      r.result === 'nobody_left' ? 'You have met everyone who joined so far. Check back when more people join.'
      : r.result === 'not_verified' ? 'Find your hidden person and scan their QR pass first!'
      : 'Finish your current puzzle first.';
    toast(msg);
    S.ev = r.view || { none: true };
    refreshMe();
  } catch (e) { toast(msgFor(e)); }
  S.busy = false; render();
}
async function loadFriends() {
  try { S.friends = await api('/friends'); } catch (e) { toast(msgFor(e)); }
  render();
}
async function findPeople() {
  try { S.sugg = (await api('/friends/suggestions')).rows; } catch (e) { toast(msgFor(e)); }
  render();
}
async function addFriend(id) {
  try {
    const r = await api('/friends/request', { studentId: id });
    S.sent.add(id); haptic('ok'); toast(r.message);
    if (r.status === 'accepted') loadFriends();
  } catch (e) { toast(e.status === 404 ? 'That person is not available.' : msgFor(e)); }
  render();
}
async function respondFriend(requestId, accept) {
  try {
    await api('/friends/respond', { requestId, accept });
    toast(accept ? 'Connected' : 'Declined');
    await refreshMe(); await loadFriends();
  } catch (e) { toast(e.status === 404 ? 'That request is no longer available.' : msgFor(e)); await loadFriends(); }
}
function removeFriendAsk(friendshipId) {
  const act = async () => { try { await api('/friends/remove', { friendshipId }); } catch (e) { toast(msgFor(e)); } await loadFriends(); };
  if (tg && tg.showConfirm) tg.showConfirm('Remove this friend?', (ok) => ok && act());
  else if (confirm('Remove this friend?')) act();
}
function openContact(username) {
  const url = 'https://t.me/' + encodeURIComponent(username);
  if (tg && tg.openTelegramLink) tg.openTelegramLink(url); else window.open(url, '_blank');
}

async function refreshMe() { try { S.me = await api('/me'); } catch { /* keep old */ } }

function go(tab) {
  if (tab !== 'event') stopEvCamera();
  S.view = 'tab';
  S.tab = tab;
  if (tab === 'learn') { S.learnTrack = null; loadCatalog(); }
  if (tab === 'ranks') loadRanks();
  if (tab === 'event') { S.ev = null; S.evInput = ''; S.evScanInput = ''; S.evCamErr = ''; loadEvent(); }
  if (tab === 'profile') { S.sugg = null; S.meet = null; loadFriends(); loadMeet(); loadMyQr(); }
  if (tab === 'home') { loadMyQr(); }
  if (tab === 'home' || tab === 'play' || tab === 'profile') refreshMe().then(render);
  haptic();
  render();
}

async function loadCatalog() {
  try { S.catalog = await api('/catalog'); } catch (e) { toast(msgFor(e)); }
  render();
}
async function loadRanks() {
  S.board = null; S.behind = null;
  try {
    S.board = await api('/leaderboard');
    S.behind = await api('/behind');
  } catch (e) { toast(msgFor(e)); }
  render();
}
function setRankMode(m) { S.rankMode = m; haptic(); render(); }

async function chooseLanguage(id) {
  S.busy = true; render();
  try {
    await api('/context', { languageId: id });
    await refreshMe();
    await startQuestion();
  } catch (e) { toast(msgFor(e)); }
  S.busy = false; render();
}

async function startQuestion() {
  S.busy = true;
  try {
    const d = await api('/question');
    S.selected = null; S.wrong = []; S.tip = null; S.result = null; S.overlay = false; S.covered = false;
    S.view = 'question';
    if (!d.question) { S.q = null; S.qEmpty = { reason: d.reason, language: d.language }; }
    else { S.q = d.question; S.qLang = d.language && d.language.name; S.qEmpty = null; S.readyAt = Date.now() + (d.question.readWaitMs || 0); S.lateAt = d.question.timeLeftMs == null ? null : Date.now() + d.question.timeLeftMs; }
  } catch (e) { toast(msgFor(e)); }
  S.busy = false;
  window.scrollTo(0, 0);
  render();
}

async function showTip() {
  try { S.tip = (await api('/question/' + S.q.id + '/tip')).tip; haptic(); render(); } catch (e) { toast(msgFor(e)); }
}

async function takeHint() {
  S.busy = true; render();
  try {
    const r = await api('/hint', { questionId: S.q.id });
    if (r.ok) { S.q.hintsUsed = r.number; S.q.hintsShown.push(r.text); haptic(); }
    else toast('No more hints for this one.');
  } catch (e) { toast(msgFor(e)); }
  S.busy = false; render();
}

async function submitAnswer() {
  if (S.selected === null || S.busy) return;
  S.busy = true; render();
  try {
    const r = await api('/answer', { questionId: S.q.id, choiceIdx: S.selected });
    if (r.status === 'retry') {
      S.wrong.push(S.selected); S.selected = null; S.q.attemptsLeft = r.attemptsLeft;
      haptic('error'); toast(`Not quite. ${r.attemptsLeft} attempt${r.attemptsLeft === 1 ? '' : 's'} left.`);
    } else {
      S.result = r; S.view = 'result'; S.overlay = r.badgeUp;
      haptic(r.correct ? 'ok' : 'error');
      window.scrollTo(0, 0);
      refreshMe();
    }
  } catch (e) {
    if (e.status === 409) { toast('That question is already finished.'); await startQuestion(); }
    else if (e.code === 'too_fast') { toast('Read the question first.'); S.readyAt = Date.now() + 1500; }
    else toast(msgFor(e));
  }
  S.busy = false; render();
}

async function openEvent() {
  window.scrollTo(0, 0);
  go('event');
}
async function loadEvent() {
  try { const r = await api('/event'); S.ev = r.view || { none: true }; }
  catch (e) { toast(msgFor(e)); S.ev = { failed: true, setup: e.code === 'event_setup_missing' }; }
  render();
}
async function joinEventNow() {
  if (S.busy) return;
  S.busy = true; render();
  try {
    const r = await api('/event/join', {});
    if (r.result === 'no_context') { S.busy = false; toast('Choose a language first, then join.'); S.view = 'tab'; return go('learn'); }
    if (r.result === 'not_started') toast('Coming Soon — wait for an admin to start the event.');
    else if (r.result === 'joined') { haptic('ok'); toast("You're in!"); }
    else if (r.result === 'closed') toast('This event is over.');
    S.ev = r.view || { none: true };
    refreshMe();
  } catch (e) { toast(msgFor(e)); }
  S.busy = false; render();
}
async function sendEventAnswer() {
  const text = S.evInput.trim();
  if (!text || S.busy) return;
  S.busy = true; render();
  try {
    const r = await api('/event/answer', { answer: text });
    if (r.view) S.ev = r.view;
    if (r.result === 'wrong') { haptic('error'); toast('Not yet. Read it again and try once more.'); }
    else if (r.result === 'slow') toast('Slow down a little, then try again.');
    else if (r.result === 'next') { haptic('ok'); toast('Correct! Next stage.'); S.evInput = ''; window.scrollTo(0, 0); }
    else if (r.result === 'done') { haptic('ok'); toast('Solved! Find them & scan their QR.'); S.evInput = ''; window.scrollTo(0, 0); refreshMe(); }
    else if (!r.view) S.ev = { none: true };
  } catch (e) { toast(msgFor(e)); }
  S.busy = false; render();
}

let evStream = null;
let evRaf = null;
const evCanvas = document.createElement('canvas');
let lastEvScan = '';
let lastEvScanAt = 0;

function stopEvCamera() {
  S.evScanning = false;
  if (evRaf) { cancelAnimationFrame(evRaf); evRaf = null; }
  if (evStream) {
    for (const t of evStream.getTracks()) t.stop();
    evStream = null;
  }
  const v = document.getElementById('ev-sc-video');
  if (v) v.srcObject = null;
}

async function startEvCamera() {
  S.evCamErr = '';
  stopEvCamera();
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    S.evCamErr = 'Camera unavailable here. Upload a QR photo or paste their token.';
    return render();
  }
  try {
    evStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
    S.evScanning = true;
    render();
    requestAnimationFrame(tickEvCamera);
  } catch (e) {
    S.evCamErr = 'Could not access camera (' + (e.message || 'denied') + '). Upload a QR photo or paste their token.';
    S.evScanning = false;
    render();
  }
}

function tickEvCamera() {
  if (!S.evScanning || !evStream) return;
  const v = document.getElementById('ev-sc-video');
  if (!v) return;
  if (v.srcObject !== evStream) { v.srcObject = evStream; v.play().catch(() => {}); }
  if (v.readyState >= 2 && v.videoWidth > 0 && typeof window.jsQR === 'function') {
    evCanvas.width = v.videoWidth;
    evCanvas.height = v.videoHeight;
    const ctx = evCanvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(v, 0, 0, evCanvas.width, evCanvas.height);
    const img = ctx.getImageData(0, 0, evCanvas.width, evCanvas.height);
    const hit = window.jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
    if (hit && hit.data) {
      const now = Date.now();
      if (hit.data !== lastEvScan || now - lastEvScanAt > 3000) {
        lastEvScan = hit.data;
        lastEvScanAt = now;
        S.evScanInput = hit.data;
        sendEventScan(hit.data);
        return;
      }
    }
  }
  evRaf = requestAnimationFrame(tickEvCamera);
}

function handleEvQrImage(e) {
  const file = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!file || typeof window.jsQR !== 'function') return;
  S.evCamErr = '';
  const img = new Image();
  const url = URL.createObjectURL(file);
  img.onload = () => {
    URL.revokeObjectURL(url);
    const scale = Math.min(1, 1400 / Math.max(img.width, img.height));
    evCanvas.width = Math.round(img.width * scale);
    evCanvas.height = Math.round(img.height * scale);
    const ctx = evCanvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, evCanvas.width, evCanvas.height);
    const d = ctx.getImageData(0, 0, evCanvas.width, evCanvas.height);
    const hit = window.jsQR(d.data, d.width, d.height, { inversionAttempts: 'attemptBoth' });
    if (!hit || !hit.data) { S.evCamErr = 'No QR code found in that image.'; return render(); }
    S.evScanInput = hit.data;
    sendEventScan(hit.data);
  };
  img.onerror = () => { URL.revokeObjectURL(url); S.evCamErr = 'Could not read image.'; render(); };
  img.src = url;
}

function openTgQrScanner() {
  if (!tg || typeof tg.showScanQrPopup !== 'function') return startEvCamera();
  try {
    tg.showScanQrPopup({ text: 'Scan your hidden person’s Profile QR Pass' }, (text) => {
      if (!text) return;
      try { tg.closeScanQrPopup(); } catch { /* ignore */ }
      S.evScanInput = text;
      sendEventScan(text);
      return true;
    });
  } catch {
    startEvCamera();
  }
}

async function sendEventScan(raw) {
  const code = (raw || '').trim();
  if (!code || S.busy) return;
  S.busy = true; S.evCamErr = ''; render();
  try {
    const r = await api('/event/scan', { code });
    if (r.view) S.ev = r.view;
    if (r.result === 'verified') {
      stopEvCamera();
      haptic('ok');
      toast(`Verified ${r.target.name}! +${r.xpGain || 50} XP earned!`);
      S.evScanInput = '';
      refreshMe();
    } else if (r.result === 'wrong_person') {
      haptic('error');
      S.evCamErr = 'Not your hidden person! Check the clues and keep looking.';
      toast('Wrong person — keep looking!');
    } else if (r.result === 'invalid_qr') {
      S.evCamErr = 'Invalid Club QR code. Scan their Profile QR Pass.';
    } else if (r.result === 'already_verified') {
      stopEvCamera();
      toast('Already verified!');
    } else {
      S.evCamErr = 'Cannot validate right now.';
    }
  } catch (e) { toast(msgFor(e)); }
  S.busy = false; render();
}

async function savePrivacy(key) {
  const p = { ...S.me.privacy, [key]: !S.me.privacy[key] };
  S.me.privacy = p; render();
  try { await api('/privacy', p); } catch (e) { S.me.privacy[key] = !p[key]; toast(msgFor(e)); render(); }
}

function timerLine() {
  if (S.lateAt == null) return null;
  const el = h('p', { class: 'muted small timer', role: 'timer' });
  const tick = () => {
    if (!el.isConnected && el.__seen) { clearInterval(el.__t); return; }
    el.__seen = el.__seen || el.isConnected;
    const left = Math.max(0, Math.ceil((S.lateAt - Date.now()) / 1000));
    el.textContent = left > 0 ? `Full XP for ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` : 'Late: this answer earns half XP';
    if (left === 0) clearInterval(el.__t);
  };
  tick();
  el.__t = setInterval(tick, 1000);
  return el;
}

function readLeft() {
  const ms = (S.readyAt || 0) - Date.now();
  if (ms > 0 && !S.readTimer) S.readTimer = setTimeout(() => { S.readTimer = null; if (S.view === 'question') render(); }, ms + 60);
  return ms;
}

// Only shield timed MCQ questions when switching away; never blur interactive text-input event puzzles on mobile keyboard focus.
const inPlay = () => S.view === 'question' && !!S.q && !S.qEmpty;
const isField = (el) => !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT');
let lastInputAt = 0;
let baseViewportH = (window.visualViewport && window.visualViewport.height) || window.innerHeight || 0;

function updateKeyboardClass() {
  const vv = window.visualViewport;
  const curH = vv ? vv.height : window.innerHeight;
  if (!isField(document.activeElement) && curH > baseViewportH) baseViewportH = curH;
  const shrunk = baseViewportH > 0 && curH < baseViewportH - 130;
  const open = isField(document.activeElement) || shrunk;
  document.documentElement.classList.toggle('kb-open', open);
}

function revealFocusedField(el) {
  if (!isField(el)) return;
  const target = el.closest('.ev-answer-bar') || el;
  const scrollNow = () => {
    if (!target.isConnected) return;
    try { target.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch { /* ignore */ }
  };
  setTimeout(scrollNow, 120);
  setTimeout(scrollNow, 340);
}

document.addEventListener('focusin', (e) => {
  if (!isField(e.target)) return;
  lastInputAt = Date.now();
  S.covered = false;
  document.documentElement.classList.add('kb-open');
  revealFocusedField(e.target);
});

document.addEventListener('focusout', () => {
  lastInputAt = Date.now();
  setTimeout(updateKeyboardClass, 180);
});

if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', () => {
    updateKeyboardClass();
    if (isField(document.activeElement)) revealFocusedField(document.activeElement);
  });
}

function cover() {
  if (S.covered || S.gate) return;
  if (!inPlay()) return;
  if (Date.now() - BOOT_AT < 1500) return;
  if (isField(document.activeElement) || Date.now() - lastInputAt < 1200) return;
  S.covered = true; render();
}
const BOOT_AT = Date.now();
document.addEventListener('visibilitychange', () => {
  if (document.hidden) cover();
  else if (S.covered) { S.covered = false; render(); }
});
window.addEventListener('blur', cover);
try { if (tg) tg.onEvent('deactivated', cover); } catch { /* optional */ }
try { if (tg) tg.onEvent('viewportChanged', updateKeyboardClass); } catch { /* optional */ }
const coverEl = () => h('button', { class: 'cover', onclick: () => { S.covered = false; render(); } },
  h('b', null, 'Question hidden'), h('span', null, 'The app lost focus. Tap to continue.'));

// ---------- render ----------
const TABS = [['home', 'Home', 'home'], ['learn', 'Learn', 'learn'], ['play', 'Play', 'play'], ['ranks', 'Ranks', 'ranks'], ['event', 'Event', 'event'], ['profile', 'Profile', 'user']];

function render() {
  const prevActive = document.activeElement;
  const activeId = prevActive && prevActive.id && root.contains(prevActive) ? prevActive.id : null;
  const selStart = activeId && typeof prevActive.selectionStart === 'number' ? prevActive.selectionStart : null;
  const selEnd = activeId && typeof prevActive.selectionEnd === 'number' ? prevActive.selectionEnd : null;

  if (S.gate) { root.replaceChildren(gateScreen(S.gate[0], S.gate[1], S.gate[2])); return; }
  if (!S.me) { root.replaceChildren(h('main', { class: 'screen' }, h('div', { class: 'skel' }), h('div', { class: 'skel' }))); return; }
  document.documentElement.dataset.tier = S.view === 'result' && S.result ? S.result.badge : S.me.badge;
  root.setAttribute('data-tier', document.documentElement.dataset.tier);

  let screen;
  if (S.view === 'question') screen = questionScreen();
  else if (S.view === 'result') screen = resultScreen();
  else if (S.view === 'event') screen = eventScreen();
  else screen = { home: homeScreen, learn: learnScreen, play: playScreen, ranks: ranksScreen, event: eventScreen, profile: profileScreen }[S.tab]();

  if (S.covered && !inPlay()) S.covered = false;
  const kids = [screen];
  if (S.covered) { screen.classList.add('covered'); kids.push(coverEl()); }
  if (S.view === 'tab') {
    kids.push(h('nav', { class: 'tabbar', 'aria-label': 'Main' }, TABS.map(([key, label, ic]) =>
      h('button', { class: 'tab', 'aria-current': S.tab === key ? 'page' : null, onclick: () => go(key) }, icon(ic, 22), label,
        key === 'profile' && S.me.incomingFriends > 0 ? h('i', { class: 'dot', 'aria-label': 'New friend requests' }) : null))));
  }
  if (S.overlay && S.result) kids.push(overlayEl());
  root.replaceChildren(...kids);
  if (activeId) {
    const nextEl = document.getElementById(activeId);
    if (nextEl && typeof nextEl.focus === 'function') {
      try { nextEl.focus({ preventScroll: true }); } catch { nextEl.focus(); }
      if (selStart !== null && typeof nextEl.setSelectionRange === 'function') {
        try { nextEl.setSelectionRange(selStart, selEnd ?? selStart); } catch { /* ignore */ }
      }
    }
  }
  updateKeyboardClass();
  if (S.tab === 'event' && S.ev && S.ev.state === 'hunt' && S.evScanning && evStream) {
    requestAnimationFrame(tickEvCamera);
  }

  if (tg && tg.BackButton) {
    const back = S.view !== 'tab' || (S.tab === 'learn' && S.learnTrack !== null);
    try { back ? tg.BackButton.show() : tg.BackButton.hide(); } catch { /* optional */ }
  }
}

if (tg && tg.BackButton) {
  try {
    tg.BackButton.onClick(() => {
      if (S.view !== 'tab') { S.view = 'tab'; S.tab = 'home'; refreshMe().then(render); }
      else if (S.tab === 'learn' && S.learnTrack !== null) S.learnTrack = null;
      render();
    });
  } catch { /* optional */ }
}

// ---------- boot ----------
async function boot() {
  try {
    const info = await fetch('/api/bot-info').then((r) => r.json()).catch(() => ({}));
    if (info && info.botUsername) S.botUsername = info.botUsername;
  } catch { /* optional */ }

  S.auth = extractAuth();
  if (!S.auth) {
    // Give iOS WKWebView a brief moment to populate Telegram.WebApp.initData if loaded slowly
    await new Promise((r) => setTimeout(r, 200));
    S.auth = extractAuth();
  }

  if (!S.auth) {
    S.gate = [
      'Open from Telegram Bot',
      'Tap "Open in Telegram Bot" below and press /app (or "Open Mini App" / "Open in Browser") to sign in automatically.',
      true,
    ];
    return render();
  }
  render();
  try {
    S.me = await api('/me');
    loadMyQr();
    const startTab = new URLSearchParams(location.search).get('tab');
    if (startTab === 'event' || startTab === 'profile' || startTab === 'play' || startTab === 'learn' || startTab === 'ranks') {
      go(startTab);
      return;
    }
  } catch (e) {
    S.gate =
      e.code === 'not_registered' ? ['Join the club first', 'Open the bot and finish sign-up first, then reopen the app.']
      : e.code === 'pending' ? ['Waiting for approval', 'An admin needs to approve your sign-up. You will get a message in the bot.']
      : e.code === 'banned' ? ['Access removed', 'Contact a club admin if you think this is a mistake.']
      : e.status === 401 ? ['Session expired', 'Tap Open in Telegram Bot below and reopen the app.', true]
      : ['Could not load', e.status ? `The server answered with an error (${e.status}). Tell a club admin if it keeps happening.` : 'No connection to the server. Check your internet.', true];
  }
  render();
}
boot();
