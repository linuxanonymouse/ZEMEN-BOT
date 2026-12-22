// CodeClub Arena Admin Portal — Secure Login, Hamburger Navigation, Full Club Management & QR Scanner
const tg = window.Telegram && window.Telegram.WebApp;
if (tg) { try { tg.ready(); tg.expand(); } catch { /* optional */ } }
const root = document.getElementById('app');

const h = (tag, props, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
};

const NAV_TABS = [
  ['overview', 'Overview'],
  ['members', 'Members'],
  ['scanner', 'QR Scanner'],
  ['event', 'Event Game'],
  ['review', 'Review'],
];

const S = {
  booting: true,
  authenticated: false,
  forbidden: false,
  username: '',
  loginUser: '',
  loginPass: '',
  loginErr: '',
  tab: 'overview',
  menuOpen: false,
  busy: false,
  loadingMembers: false,

  // Protected data (always empty when unauthenticated)
  sum: null,
  rows: [],
  total: 0,
  source: 'all',
  statusFilter: 'all',
  batch: '',
  q: '',
  review: null,
  inviteQr: null,
  eventData: null,
  evNameInput: '',
  evNoteInput: '',

  // Integrated QR Scanner state
  manualCode: '',
  scanning: false,
  facingMode: 'environment',
  camErr: '',
  scanResult: null,
  scanHistory: [],
};

const PAGE = 30;
let tmaHeader = tg && tg.initData ? 'tma ' + tg.initData : '';
let searchTimer;
let stream = null;
let rafId = null;
let videoEl = null;
const scanCanvas = document.createElement('canvas');
let lastScannedText = '';
let lastScannedAt = 0;

function clearProtectedState() {
  stopCamera();
  S.authenticated = false;
  S.username = '';
  S.sum = null;
  S.rows = [];
  S.total = 0;
  S.review = null;
  S.inviteQr = null;
  S.eventData = null;
  S.scanResult = null;
  S.scanHistory = [];
}

async function req(url, opts = {}) {
  const headers = {
    ...(opts.body ? { 'content-type': 'application/json' } : {}),
    ...(tmaHeader ? { authorization: tmaHeader } : {}),
  };
  const r = await fetch(url, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    credentials: 'same-origin',
    headers,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new Error(body.error || 'request_failed');
    e.code = body.error;
    e.status = r.status;
    throw e;
  }
  return body;
}

const api = (path, opts) => req('/api/admin' + path, opts);

function toast(msg) {
  document.querySelectorAll('.toast').forEach((x) => x.remove());
  const el = h('div', { class: 'toast', role: 'status' }, msg);
  document.body.append(el);
  setTimeout(() => el.remove(), 2400);
}

const when = (iso) => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

// ---------- Auth ----------
async function submitLogin(e) {
  e.preventDefault();
  if (S.busy) return;
  S.loginErr = '';
  S.busy = true;
  render();
  try {
    const r = await api('/login', { body: { username: S.loginUser, password: S.loginPass } });
    S.authenticated = true;
    S.forbidden = false;
    S.username = r.username || '';
    S.loginPass = '';
    S.busy = false;
    render();
    await loadAll();
    return;
  } catch (err) {
    S.loginErr = err.message || 'Invalid credentials.';
  }
  S.busy = false;
  render();
}

async function logout() {
  await api('/logout', { method: 'POST' }).catch(() => {});
  tmaHeader = '';
  clearProtectedState();
  render();
}

// ---------- Data loaders ----------
async function loadSummary() {
  try {
    S.sum = await api('/summary');
  } catch (e) {
    if (e.status === 401 || e.status === 403) { clearProtectedState(); if (e.status === 403) S.forbidden = true; }
  }
  render();
}

async function loadMembers(more = false) {
  if (S.loadingMembers) return;
  S.loadingMembers = true;
  if (!more) S.rows = [];
  render();
  try {
    const p = new URLSearchParams({
      source: S.source,
      status: S.statusFilter,
      limit: String(PAGE),
      offset: String(more ? S.rows.length : 0),
    });
    if (S.batch) p.set('batch', S.batch);
    if (S.q.trim()) p.set('q', S.q.trim());
    const r = await api('/members?' + p);
    S.rows = more ? S.rows.concat(r.rows) : r.rows;
    S.total = r.total;
  } catch (e) {
    if (e.status === 401 || e.status === 403) clearProtectedState();
    else toast('Could not load members');
  }
  S.loadingMembers = false;
  render();
}

async function loadReview() {
  try { S.review = await api('/review'); } catch { S.review = null; }
  render();
}

async function loadEvent() {
  try {
    const r = await api('/event');
    S.eventData = r;
    if (r.event) {
      S.evNameInput = r.event.name || '';
      S.evNoteInput = r.event.meetNote || '';
    }
  } catch { /* ignore */ }
  render();
}

async function loadAll() {
  await Promise.all([loadSummary(), loadMembers(false), loadReview(), loadEvent()]);
}

// ---------- Actions ----------
async function createClubInvite(revokeOld) {
  if (S.busy) return;
  S.busy = true;
  render();
  try {
    S.inviteQr = await api('/invites', { body: { revokeOld } });
    toast(revokeOld ? 'New QR created & old codes revoked' : 'New invite QR created');
    await loadSummary();
  } catch { toast('Could not generate QR'); }
  S.busy = false;
  render();
}

async function toggleVerify(telegramId, verified) {
  try {
    await api('/verify/' + telegramId, { body: { verified } });
    toast(verified ? 'Member verified' : 'Verification removed');
    await Promise.all([loadMembers(false), loadReview(), loadSummary()]);
    if (S.scanResult && S.scanResult.member && S.scanResult.member.telegramId === telegramId) {
      S.scanResult.member.verified = verified;
    }
  } catch { toast('Action failed'); }
  render();
}

async function toggleBan(telegramId, nextStatus) {
  try {
    await api('/members/' + telegramId + '/status', { body: { status: nextStatus } });
    toast(nextStatus === 'banned' ? 'Member banned' : 'Member activated');
    await Promise.all([loadMembers(false), loadSummary()]);
  } catch { toast('Action failed'); }
  render();
}

async function removeMemberNow(m) {
  if (!window.confirm(`Remove ${m.name} from CodeClub Arena?\n\nThis deletes their account, XP, badges, and event progress so they can sign up again from scratch with /start.`)) return;
  try {
    await api('/members/' + m.telegramId, { method: 'DELETE' });
    toast(`Removed ${m.name} — they can sign up again`);
    if (S.scanResult && S.scanResult.member && S.scanResult.member.telegramId === m.telegramId) {
      S.scanResult = null;
    }
    await Promise.all([loadMembers(false), loadSummary(), loadReview(), loadEvent()]);
  } catch { toast('Could not remove member'); }
  render();
}

async function downloadCsv() {
  try {
    const r = await fetch('/api/admin/members.csv', {
      credentials: 'same-origin',
      headers: tmaHeader ? { authorization: tmaHeader } : {},
    });
    if (!r.ok) throw new Error('failed');
    const blob = await r.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'codeclub-members.csv';
    document.body.append(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    toast('CSV downloaded');
  } catch {
    toast('Could not download CSV');
  }
}

async function saveEventSettings(e) {
  e.preventDefault();
  if (S.busy) return;
  S.busy = true;
  render();
  try {
    S.eventData = await api('/event', {
      body: {
        name: S.evNameInput.trim().length >= 3 ? S.evNameInput.trim() : undefined,
        meetNote: S.evNoteInput.trim(),
      },
    });
    toast('Event updated');
  } catch { toast('Could not update event'); }
  S.busy = false;
  render();
}

async function runEventAction(action) {
  if (S.busy) return;
  if (action === 'end' && !window.confirm('End the current event? Students will see Coming Soon until you start a new one.')) return;
  S.busy = true;
  render();
  try {
    S.eventData = await api('/event', {
      body: {
        action,
        name: S.evNameInput.trim().length >= 3 ? S.evNameInput.trim() : undefined,
        meetNote: S.evNoteInput.trim(),
      },
    });
    const labels = {
      create: 'Event created (Coming Soon)',
      start: 'Event is now LIVE!',
      pause: 'Event paused (Coming Soon)',
      end: 'Event ended (Coming Soon)',
    };
    toast(labels[action] || 'Updated');
  } catch { toast('Could not update event'); }
  S.busy = false;
  render();
}

// ---------- QR Scanner ----------
function stopCamera() {
  S.scanning = false;
  if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
  if (stream) {
    for (const tr of stream.getTracks()) tr.stop();
    stream = null;
  }
  if (videoEl) videoEl.srcObject = null;
}

async function startCamera() {
  S.camErr = '';
  stopCamera();
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    S.camErr = 'Camera requires HTTPS or localhost. Use "Scan Image" or paste token below.';
    return render();
  }
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: S.facingMode }, width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false,
    });
    S.scanning = true;
    render();
    requestAnimationFrame(attachStreamAndScan);
  } catch (e) {
    S.camErr = 'Camera blocked (' + (e.message || 'permission denied') + '). Upload a photo or paste the token.';
    S.scanning = false;
    render();
  }
}

function attachStreamAndScan() {
  if (!S.scanning || !stream) return;
  videoEl = document.getElementById('adm-sc-video');
  if (!videoEl) return;
  if (videoEl.srcObject !== stream) {
    videoEl.srcObject = stream;
    videoEl.play().catch(() => {});
  }
  const tick = () => {
    if (!S.scanning) return;
    if (videoEl && videoEl.readyState >= 2 && videoEl.videoWidth > 0 && typeof window.jsQR === 'function') {
      scanCanvas.width = videoEl.videoWidth;
      scanCanvas.height = videoEl.videoHeight;
      const ctx = scanCanvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(videoEl, 0, 0, scanCanvas.width, scanCanvas.height);
      const img = ctx.getImageData(0, 0, scanCanvas.width, scanCanvas.height);
      const hit = window.jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
      if (hit && hit.data) {
        const now = Date.now();
        if (hit.data !== lastScannedText || now - lastScannedAt > 3000) {
          lastScannedText = hit.data;
          lastScannedAt = now;
          S.manualCode = hit.data;
          validateQrCode(hit.data);
        }
      }
    }
    rafId = requestAnimationFrame(tick);
  };
  rafId = requestAnimationFrame(tick);
}

function handleQrImage(e) {
  const file = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!file || typeof window.jsQR !== 'function') return;
  S.camErr = '';
  const img = new Image();
  const url = URL.createObjectURL(file);
  img.onload = () => {
    URL.revokeObjectURL(url);
    const max = 1400;
    const scale = Math.min(1, max / Math.max(img.width, img.height));
    scanCanvas.width = Math.round(img.width * scale);
    scanCanvas.height = Math.round(img.height * scale);
    const ctx = scanCanvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, scanCanvas.width, scanCanvas.height);
    const data = ctx.getImageData(0, 0, scanCanvas.width, scanCanvas.height);
    const hit = window.jsQR(data.data, data.width, data.height, { inversionAttempts: 'attemptBoth' });
    if (!hit || !hit.data) {
      S.camErr = 'No QR code detected in that photo.';
      return render();
    }
    S.manualCode = hit.data;
    validateQrCode(hit.data);
  };
  img.onerror = () => { URL.revokeObjectURL(url); S.camErr = 'Could not read image.'; render(); };
  img.src = url;
}

async function validateQrCode(code) {
  const trimmed = (code || '').trim();
  if (!trimmed || S.busy) return;
  S.busy = true;
  render();
  try {
    const r = await req('/api/scanner/validate', { body: { code: trimmed } });
    S.scanResult = { ...r, at: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }), raw: trimmed };
    S.scanHistory = [S.scanResult, ...S.scanHistory].slice(0, 12);
  } catch (e) {
    if (e.status === 401 || e.status === 403) clearProtectedState();
    else S.camErr = e.message || 'Validation failed';
  }
  S.busy = false;
  render();
}

// ---------- Views ----------
function loginView() {
  return h('main', { class: 'adm-login-wrap' },
    h('section', { class: 'adm-login-card' },
      h('div', { class: 'adm-login-brand' },
        h('img', { src: '/static/assets/logo.jpg', alt: 'CodeClub logo' }),
        h('div', null,
          h('h1', null, 'Admin Sign In'),
          h('p', null, S.forbidden ? 'Your Telegram account does not have admin access.' : 'Sign in with your administrator credentials.'))),
      h('form', { class: 'adm-form', onsubmit: submitLogin },
        h('label', { class: 'adm-field' }, 'Username',
          h('input', {
            type: 'text',
            value: S.loginUser,
            placeholder: 'Enter username',
            autocomplete: 'username',
            required: true,
            oninput: (e) => { S.loginUser = e.target.value; },
          })),
        h('label', { class: 'adm-field' }, 'Password',
          h('input', {
            type: 'password',
            value: S.loginPass,
            placeholder: 'Enter password',
            autocomplete: 'current-password',
            required: true,
            oninput: (e) => { S.loginPass = e.target.value; },
          })),
        S.loginErr ? h('div', { class: 'adm-err', role: 'alert' }, S.loginErr) : null,
        h('button', { class: 'btn primary block', type: 'submit', disabled: S.busy }, S.busy ? 'Signing in…' : 'Sign in'))));
}

function switchTab(tab) {
  if (tab !== 'scanner') stopCamera();
  S.tab = tab;
  S.menuOpen = false;
  if (tab === 'event') loadEvent();
  if (tab === 'review') loadReview();
  render();
}

function overviewTab() {
  const s = S.sum;
  return [
    h('div', { class: 'adm-sec-head' },
      h('h2', null, 'Club Overview'),
      h('button', { class: 'btn ghost small', onclick: loadAll }, 'Refresh')),
    s
      ? h('div', { class: 'adm-kpis' },
          h('div', { class: 'adm-kpi' }, h('strong', null, s.total), h('span', null, 'Total members')),
          h('div', { class: 'adm-kpi' }, h('strong', null, s.active), h('span', null, 'Active')),
          h('div', { class: 'adm-kpi' }, h('strong', null, s.last24h), h('span', null, 'Joined (24h)')),
          h('div', { class: 'adm-kpi' }, h('strong', null, s.verified), h('span', null, 'In-person verified')))
      : h('div', { class: 'skel' }),

    h('div', { class: 'adm-two-col' },
      h('section', { class: 'card' },
        h('div', { class: 'card-head' }, h('h3', { class: 'sub' }, 'Club Invite QR'), h('span', { class: 'tag' }, 'Sign-up link')),
        h('p', { class: 'small muted' }, 'Generate a join QR code for new members at events or orientation.'),
        h('div', { class: 'sc-controls' },
          h('button', { class: 'btn primary small', disabled: S.busy, onclick: () => createClubInvite(false) }, 'New Invite QR'),
          h('button', { class: 'btn ghost small', disabled: S.busy, onclick: () => createClubInvite(true) }, 'Rotate & Revoke Old')),
        S.inviteQr
          ? h('div', { class: 'adm-qr-preview' },
              h('img', { src: S.inviteQr.qrDataUrl, alt: 'Club invite QR' }),
              h('div', { class: 'adm-mono-box' }, S.inviteQr.link),
              h('button', { class: 'btn ghost small', onclick: () => navigator.clipboard?.writeText(S.inviteQr.link).then(() => toast('Link copied')) }, 'Copy Invite Link'))
          : null,
        s && s.qrCodes.length
          ? h('div', { class: 'list' }, s.qrCodes.slice(0, 4).map((q) =>
              h('div', { class: 'row' },
                h('div', { class: 'grow' }, h('div', { class: 'name' }, `Invite #${q.id}`), h('div', { class: 'small' }, `${q.uses}/${q.maxUses} uses · ${when(q.createdAt)}`)),
                h('span', { class: 'tag ' + (q.state === 'active' ? 'qr' : 'warn') }, q.state))))
          : null),

      s && s.byBatch.length
        ? h('section', { class: 'card' },
            h('h3', { class: 'sub' }, 'Members by Batch'),
            h('div', { class: 'legend' },
              h('span', null, h('b', { style: 'background:var(--good)' }), 'Club QR'),
              h('span', null, h('b', { style: 'background:var(--brand)' }), 'Bot link')),
            h('div', { class: 'bybatch' }, s.byBatch.map((b) => {
              const pct = (n) => (b.total ? (n / b.total) * 100 : 0) + '%';
              return h('div', { class: 'row', onclick: () => { S.batch = String(b.batchYear); loadMembers(false); switchTab('members'); } },
                h('div', { class: 'grow' },
                  h('div', { class: 'name' }, `Batch ${b.batchYear}`),
                  h('div', { class: 'bar2' }, h('i', { class: 'q', style: 'width:' + pct(b.qr) }), h('i', { class: 'l', style: 'width:' + pct(b.link) })),
                  h('div', { class: 'small' }, `${b.qr} QR · ${b.link} link`)),
                h('span', { class: 'tag' }, b.total));
            })))
        : null),
  ];
}

function membersTab() {
  const batches = S.sum ? S.sum.byBatch.map((b) => b.batchYear) : [];
  const seg = (v, label) => h('button', { 'aria-pressed': String(S.source === v), onclick: () => { S.source = v; loadMembers(false); } }, label);
  return [
    h('div', { class: 'adm-sec-head' },
      h('h2', null, `Members (${S.total})`),
      h('button', { class: 'btn primary small', onclick: downloadCsv }, 'Download CSV')),
    h('section', { class: 'card' },
      h('div', { class: 'adm-filters' },
        h('div', { class: 'seg' }, seg('all', 'All'), seg('qr', 'Club QR'), seg('link', 'Bot link')),
        h('div', { class: 'adm-filter-inputs' },
          h('select', { 'aria-label': 'Status', onchange: (e) => { S.statusFilter = e.target.value; loadMembers(false); } },
            [['all', 'All statuses'], ['active', 'Active'], ['pending', 'Pending'], ['banned', 'Banned']].map(([k, v]) =>
              h('option', { value: k, selected: k === S.statusFilter }, v))),
          h('select', { 'aria-label': 'Batch', onchange: (e) => { S.batch = e.target.value; loadMembers(false); } },
            h('option', { value: '' }, 'All batches'),
            batches.map((y) => h('option', { value: String(y), selected: String(y) === S.batch }, `Batch ${y}`))),
          h('div', { class: 'small muted', style: 'display:flex;align-items:center;' }, `${S.rows.length} shown`),
          h('input', {
            class: 'adm-input',
            type: 'search',
            placeholder: 'Search name or @username',
            value: S.q,
            oninput: (e) => {
              S.q = e.target.value;
              clearTimeout(searchTimer);
              searchTimer = setTimeout(() => loadMembers(false), 300);
            },
          }))),
      S.rows.length
        ? h('div', { class: 'list' }, S.rows.map((m) =>
            h('div', { class: 'adm-member-card' },
              h('div', { class: 'adm-member-top' },
                h('div', { class: 'grow' },
                  h('div', { class: 'name' }, m.name),
                  h('div', { class: 'small muted' }, [
                    `Batch ${m.batchYear}`,
                    m.gender,
                    m.username ? '@' + m.username : null,
                    `ID ${m.telegramId}`,
                    `${m.badge} (${m.xp} XP)`,
                  ].filter(Boolean).join(' · '))),
                h('div', { class: 'btns' },
                  h('span', { class: 'tag ' + (m.status === 'active' ? 'qr' : 'warn') }, m.status),
                  h('span', { class: 'tag ' + m.source }, m.source === 'qr' ? 'QR' : 'Link'))),
              h('div', { class: 'adm-member-actions' },
                h('button', { class: 'btn ghost small', onclick: () => toggleVerify(m.telegramId, !m.verified) },
                  m.verified ? '✓ Verified (Unverify)' : 'Verify In-Person'),
                m.status === 'banned'
                  ? h('button', { class: 'btn primary small', onclick: () => toggleBan(m.telegramId, 'active') }, 'Activate')
                  : h('button', { class: 'btn ghost small', onclick: () => toggleBan(m.telegramId, 'banned') }, 'Ban'),
                h('button', { class: 'btn danger small', onclick: () => removeMemberNow(m) }, 'Remove & Reset')))))
        : (S.loadingMembers ? h('div', { class: 'skel' }) : h('p', { class: 'muted' }, 'No members match these filters.')),
      S.rows.length < S.total
        ? h('button', { class: 'btn ghost block', disabled: S.loadingMembers, onclick: () => loadMembers(true) },
            S.loadingMembers ? 'Loading…' : `Load more (${S.total - S.rows.length} remaining)`)
        : null),
  ];
}

function scannerTab() {
  const r = S.scanResult;
  const cls = r ? (r.valid ? 'ok' : (r.registered ? 'warn' : 'bad')) : '';
  const pill = r ? (r.valid ? '✓ Registered & Active' : (r.registered ? `⚠ ${r.status}` : '✕ Not Registered')) : '';
  const m = r && r.member;

  return [
    h('div', { class: 'adm-sec-head' },
      h('h2', null, 'Member QR Validator')),

    r
      ? h('section', { class: `card sc-result ${cls}` },
          h('div', { class: 'card-head' },
            h('span', { class: 'sc-status-pill' }, pill),
            h('span', { class: 'small muted' }, r.at)),
          h('h3', { class: 'sub' }, m ? m.fullName : r.message),
          !m ? h('p', { class: 'muted' }, 'No registered member matches this QR code or token.') : null,
          m
            ? h('div', { class: 'sc-meta-grid' },
                h('div', { class: 'sc-kv' }, h('span', null, 'Batch'), h('strong', null, `${m.batchYear} E.C.`)),
                h('div', { class: 'sc-kv' }, h('span', null, 'Username'), h('strong', null, m.username ? '@' + m.username : '—')),
                h('div', { class: 'sc-kv' }, h('span', null, 'Badge & XP'), h('strong', null, `${m.badge} · ${m.xp} XP`)),
                h('div', { class: 'sc-kv' }, h('span', null, 'Gender'), h('strong', null, m.gender)),
                h('div', { class: 'sc-kv' }, h('span', null, 'Joined Via'), h('strong', null, m.source === 'qr' ? 'Club QR' : 'Bot Link')),
                h('div', { class: 'sc-kv' }, h('span', null, 'Check-in'), h('strong', null, m.verified ? 'Verified ✓' : 'Unverified')))
            : null,
          m && !m.verified && r.valid
            ? h('button', { class: 'btn primary block', disabled: S.busy, onclick: () => toggleVerify(m.telegramId, true) }, 'Mark In-Person Verified')
            : null)
      : null,

    h('section', { class: 'card' },
      h('div', { class: 'card-head' },
        h('h3', { class: 'sub' }, 'Scan QR Pass'),
        S.scanning ? h('span', { class: 'tag' }, 'Camera live') : null),
      h('div', { class: 'sc-cam-box' },
        S.scanning
          ? [h('video', { id: 'adm-sc-video', playsinline: true, muted: true, autoplay: true }), h('div', { class: 'sc-reticle' })]
          : h('div', { class: 'sc-cam-idle' },
              h('strong', null, 'Camera ready'),
              h('span', null, 'Start camera to scan a student QR code, upload a photo, or paste a token below.'))),
      S.camErr ? h('div', { class: 'adm-err', role: 'alert' }, S.camErr) : null,
      h('div', { class: 'sc-controls' },
        S.scanning
          ? h('button', { class: 'btn ghost', onclick: () => { stopCamera(); render(); } }, 'Stop Camera')
          : h('button', { class: 'btn primary', onclick: startCamera }, 'Start Camera'),
        S.scanning
          ? h('button', { class: 'btn ghost', onclick: () => { S.facingMode = S.facingMode === 'environment' ? 'user' : 'environment'; startCamera(); } }, 'Flip Camera')
          : null,
        h('label', { class: 'btn ghost sc-file-label' }, 'Scan Image',
          h('input', { type: 'file', accept: 'image/*', capture: 'environment', onchange: handleQrImage })))),

    h('section', { class: 'card' },
      h('h3', { class: 'sub' }, 'Manual Token / ID Lookup'),
      h('form', { class: 'sc-manual', onsubmit: (e) => { e.preventDefault(); validateQrCode(S.manualCode); } },
        h('input', {
          type: 'text',
          value: S.manualCode,
          placeholder: 'Paste token, QR URL, or Telegram ID',
          autocomplete: 'off',
          autocapitalize: 'none',
          oninput: (e) => { S.manualCode = e.target.value; },
        }),
        h('button', { class: 'btn primary', type: 'submit', disabled: S.busy }, S.busy ? 'Checking…' : 'Validate'))),

    S.scanHistory.length
      ? h('section', { class: 'card' },
          h('h3', { class: 'sub' }, `Recent Scans (${S.scanHistory.length})`),
          h('div', { class: 'list' }, S.scanHistory.map((item) =>
            h('div', { class: 'row' },
              h('div', { class: 'grow' },
                h('div', { class: 'name' }, item.member ? item.member.fullName : 'Not Registered'),
                h('div', { class: 'small' }, `${item.at} · ${item.member ? `Batch ${item.member.batchYear}` : item.raw.slice(0, 24)}`)),
              h('span', { class: 'tag ' + (item.valid ? 'qr' : 'warn') }, item.valid ? 'Active' : (item.registered ? item.status : 'Invalid'))))))
      : null,
  ];
}

function eventTab() {
  const ed = S.eventData;
  const ev = ed && ed.event;
  const stats = (ed && ed.stats) || [];
  const isLive = ev && ev.status === 'live';
  return [
    h('div', { class: 'adm-sec-head' },
      h('h2', null, 'Event Game Control'),
      h('button', { class: 'btn ghost small', onclick: loadEvent }, 'Refresh')),
    !ed
      ? h('div', { class: 'skel' })
      : [
          h('section', { class: 'card' },
            h('div', { class: 'card-head' },
              h('h3', { class: 'sub' }, ev ? ev.name : 'No Active Event'),
              h('span', { class: 'tag ' + (isLive ? 'qr' : 'warn') }, isLive ? 'LIVE' : 'Coming Soon')),
            h('p', { class: 'small muted' }, isLive
              ? 'Students can join, solve puzzles, get anonymous clues, and scan each other’s rotating Profile QR Pass.'
              : 'Students currently see Coming Soon. Click Start Event when you are ready for everyone to play.'),
            h('div', { class: 'sc-controls' },
              !isLive
                ? h('button', { class: 'btn primary', disabled: S.busy, onclick: () => runEventAction('start') }, '🚀 Start Event Now')
                : h('button', { class: 'btn ghost', disabled: S.busy, onclick: () => runEventAction('pause') }, '⏸ Pause (Coming Soon)'),
              ev
                ? h('button', { class: 'btn ghost', disabled: S.busy, onclick: () => runEventAction('end') }, '🏁 End Event')
                : h('button', { class: 'btn ghost', disabled: S.busy, onclick: () => runEventAction('create') }, '➕ Prepare Draft (Coming Soon)'))),
          ev
            ? h('div', { class: 'adm-kpis' }, ['male', 'female'].map((g) => {
                const r = stats.find((x) => x.gender === g) || { joined: 0, paired: 0, waiting: 0, finished: 0, verified: 0 };
                return [
                  h('div', { class: 'adm-kpi' }, h('strong', null, r.joined), h('span', null, `${g === 'male' ? 'Men' : 'Women'} joined`)),
                  h('div', { class: 'adm-kpi' }, h('strong', null, r.verified || 0), h('span', null, `${g === 'male' ? 'Men' : 'Women'} QR verified`)),
                ];
              }))
            : null,
          h('section', { class: 'card' },
            h('h3', { class: 'sub' }, 'Event Settings'),
            h('form', { class: 'adm-form', onsubmit: saveEventSettings },
              h('label', { class: 'adm-field' }, 'Event name',
                h('input', { type: 'text', value: S.evNameInput, placeholder: 'e.g. Friday Code Hunt', oninput: (e) => { S.evNameInput = e.target.value; } })),
              h('label', { class: 'adm-field' }, 'Meet-up note',
                h('input', { type: 'text', value: S.evNoteInput, placeholder: 'e.g. Main Hall, 4:00 PM', oninput: (e) => { S.evNoteInput = e.target.value; } })),
              h('button', { class: 'btn primary', type: 'submit', disabled: S.busy }, 'Save Settings'))),
        ],
  ];
}

function reviewTab() {
  const rv = S.review;
  return [
    h('div', { class: 'adm-sec-head' },
      h('h2', null, 'Verification & Flags'),
      h('button', { class: 'btn ghost small', onclick: loadReview }, 'Refresh')),
    !rv
      ? h('div', { class: 'skel' })
      : [
          h('section', { class: 'card' },
            h('h3', { class: 'sub' }, `Waiting for In-Person Check (${rv.pending.length})`),
            rv.pending.length
              ? h('div', { class: 'list' }, rv.pending.map((r) =>
                  h('div', { class: 'row' },
                    h('div', { class: 'grow' },
                      h('div', { class: 'name' }, r.name, r.username ? ' @' + r.username : ''),
                      h('div', { class: 'small' }, `Batch ${r.batchYear} · ${r.xp.toLocaleString()} XP · Earned ${r.earned}`)),
                    h('button', { class: 'btn primary small', onclick: () => toggleVerify(r.telegramId, true) }, 'Verify'))))
              : h('p', { class: 'muted small' }, 'No students waiting for verification.')),
          h('section', { class: 'card' },
            h('h3', { class: 'sub' }, `Flagged Activity (${rv.flags.length})`),
            rv.flags.length
              ? h('div', { class: 'list' }, rv.flags.map((r) =>
                  h('div', { class: 'row' },
                    h('div', { class: 'grow' },
                      h('div', { class: 'name' }, r.name, r.username ? ' @' + r.username : ''),
                      h('div', { class: 'small' }, r.flag.reasons.join(', '))),
                    h('span', { class: 'tag ' + (r.flag.level === 'high' ? 'warn' : '') }, r.flag.level))))
              : h('p', { class: 'muted small' }, 'No unusual activity detected.')),
        ],
  ];
}

function drawerView() {
  if (!S.menuOpen) return null;
  return [
    h('div', { class: 'adm-drawer-backdrop', onclick: () => { S.menuOpen = false; render(); } }),
    h('aside', { class: 'adm-drawer', 'aria-label': 'Admin navigation' },
      h('div', { class: 'adm-drawer-head' },
        h('div', { class: 'adm-brand' },
          h('img', { src: '/static/assets/logo.jpg', alt: 'CodeClub logo' }),
          h('div', null, h('h1', null, 'Menu'), h('span', null, S.username))),
        h('button', { class: 'adm-burger', 'aria-label': 'Close menu', onclick: () => { S.menuOpen = false; render(); } }, '✕')),
      h('nav', { class: 'adm-drawer-links' },
        NAV_TABS.map(([id, label]) =>
          h('button', {
            class: 'adm-nav-btn',
            'aria-current': S.tab === id ? 'page' : null,
            onclick: () => switchTab(id),
          }, label))),
      h('div', { class: 'adm-drawer-foot' },
        h('button', { class: 'btn ghost block', onclick: logout }, 'Sign out'))),
  ];
}

function portalView() {
  const content = {
    overview: overviewTab,
    members: membersTab,
    scanner: scannerTab,
    event: eventTab,
    review: reviewTab,
  }[S.tab]();

  return h('div', { class: 'adm-shell' },
    h('header', { class: 'adm-topbar' },
      h('div', { class: 'adm-topbar-inner' },
        h('div', { class: 'adm-brand' },
          h('img', { src: '/static/assets/logo.jpg', alt: 'CodeClub logo' }),
          h('div', null, h('h1', null, 'CodeClub Admin'), h('span', null, S.username))),
        h('nav', { class: 'adm-nav-desktop', 'aria-label': 'Primary' },
          NAV_TABS.map(([id, label]) =>
            h('button', {
              class: 'adm-nav-btn',
              'aria-current': S.tab === id ? 'page' : null,
              onclick: () => switchTab(id),
            }, label))),
        h('div', { class: 'adm-right' },
          h('button', { class: 'btn ghost small adm-nav-desktop', onclick: logout }, 'Sign out'),
          h('button', {
            class: 'adm-burger',
            'aria-label': 'Open menu',
            'aria-expanded': String(S.menuOpen),
            onclick: () => { S.menuOpen = !S.menuOpen; render(); },
          }, '☰')))),
    h('main', { class: 'adm-main' }, content),
    drawerView());
}

function render() {
  if (S.booting) {
    root.replaceChildren(h('main', { class: 'adm-login-wrap' }, h('div', { class: 'skel', style: 'width:100%;max-width:400px;height:180px' })));
    return;
  }
  root.replaceChildren(S.authenticated ? portalView() : loginView());
  if (S.authenticated && S.tab === 'scanner' && S.scanning && stream) {
    requestAnimationFrame(attachStreamAndScan);
  }
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && S.menuOpen) { S.menuOpen = false; render(); }
});

async function boot() {
  // Exchange one-time #auth=<token> from Telegram bot into an HttpOnly cookie, then strip hash.
  const hp = new URLSearchParams(location.hash ? location.hash.slice(1) : '');
  const tok = hp.get('auth');
  if (tok && (tok.startsWith('br.') || tok.startsWith('sc.'))) {
    try { history.replaceState(null, '', location.pathname + location.search); } catch { /* ignore */ }
    await api('/login', { body: { token: tok } }).catch(() => {});
  }

  try {
    const sess = await api('/session');
    if (sess && sess.authenticated) {
      S.authenticated = true;
      S.username = sess.username || 'admin';
    }
  } catch (e) {
    if (e.status === 403) S.forbidden = true;
  }

  // If opened directly inside Telegram Mini App as an admin without cookie yet, check /summary via tma header.
  if (!S.authenticated && tmaHeader) {
    try {
      S.sum = await api('/summary');
      S.authenticated = true;
      S.username = 'Telegram Admin';
    } catch (e) {
      if (e.status === 403) S.forbidden = true;
    }
  }

  S.booting = false;
  render();

  if (S.authenticated) {
    const sp = new URLSearchParams(location.search);
    const tokenParam = sp.get('token');
    if (sp.get('tab') === 'scanner' || tokenParam) S.tab = 'scanner';
    await loadAll();
    if (tokenParam) {
      S.manualCode = tokenParam;
      await validateQrCode(tokenParam);
    }
  }
}

boot();
