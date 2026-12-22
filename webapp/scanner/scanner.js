// CodeClub Arena — Web QR Member Validator (login + live camera / photo / manual QR validation)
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

const S = {
  loading: true,
  authenticated: false,
  username: null,
  loginErr: '',
  loginUser: '',
  loginPass: '',
  busy: false,
  manualCode: '',
  scanning: false,
  facingMode: 'environment',
  camErr: '',
  result: null,
  history: [],
};

let stream = null;
let rafId = null;
let videoEl = null;
let scanCanvas = document.createElement('canvas');
let lastScannedText = '';
let lastScannedAt = 0;

function tmaAuthHeader() {
  if (tg && tg.initData) return 'tma ' + tg.initData;
  return null;
}

async function api(path, body) {
  const headers = { ...(body ? { 'content-type': 'application/json' } : {}) };
  const tma = tmaAuthHeader();
  if (tma) headers.authorization = tma;
  const res = await fetch('/api/scanner' + path, {
    method: body ? 'POST' : 'GET',
    credentials: 'same-origin',
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = new Error(data.error || 'request_failed');
    e.status = res.status;
    throw e;
  }
  return data;
}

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
    S.camErr = 'Camera API is unavailable here (requires HTTPS or localhost). Use "Scan Image" or paste token below.';
    render();
    return;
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
    S.camErr = 'Could not open camera (' + (e.message || 'permission denied') + '). You can still upload a QR photo or type the token.';
    S.scanning = false;
    render();
  }
}

function attachStreamAndScan() {
  if (!S.scanning || !stream) return;
  videoEl = document.getElementById('sc-video');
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
          validateCode(hit.data);
        }
      }
    }
    rafId = requestAnimationFrame(tick);
  };
  rafId = requestAnimationFrame(tick);
}

async function handleImageUpload(e) {
  const file = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!file) return;
  S.camErr = '';
  if (typeof window.jsQR !== 'function') {
    S.camErr = 'QR decoder failed to load.';
    return render();
  }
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
      S.camErr = 'No QR code detected in that image. Try a clearer photo or enter the token manually.';
      render();
      return;
    }
    S.manualCode = hit.data;
    validateCode(hit.data);
  };
  img.onerror = () => {
    URL.revokeObjectURL(url);
    S.camErr = 'Could not read that image file.';
    render();
  };
  img.src = url;
}

async function validateCode(code) {
  const trimmed = (code || '').trim();
  if (!trimmed || S.busy) return;
  S.busy = true;
  render();
  try {
    const r = await api('/validate', { code: trimmed });
    S.result = { ...r, scannedAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }), raw: trimmed };
    S.history = [S.result, ...S.history].slice(0, 15);
    if (tg && tg.HapticFeedback) {
      try { tg.HapticFeedback.notificationOccurred(r.valid ? 'success' : 'error'); } catch { /* ignore */ }
    }
  } catch (e) {
    if (e.status === 401) {
      stopCamera();
      S.authenticated = false;
      S.loginErr = 'Session expired. Please sign in again.';
    } else {
      S.camErr = e.message || 'Validation failed.';
    }
  }
  S.busy = false;
  render();
}

async function verifyMember(telegramId) {
  if (S.busy) return;
  S.busy = true;
  render();
  try {
    const r = await api('/verify/' + telegramId, {});
    if (S.result && S.result.member && S.result.member.telegramId === telegramId) {
      S.result.member.verified = true;
      S.result.member.badge = r.badge || S.result.member.badge;
    }
  } catch (e) {
    S.camErr = e.message || 'Could not verify member.';
  }
  S.busy = false;
  render();
}

async function submitLogin(e) {
  e.preventDefault();
  if (S.busy) return;
  S.loginErr = '';
  S.busy = true;
  render();
  try {
    const r = await api('/login', { username: S.loginUser, password: S.loginPass });
    S.authenticated = true;
    S.username = r.username;
    S.loginPass = '';
    const tokenParam = new URLSearchParams(location.search).get('token');
    if (tokenParam) {
      S.manualCode = tokenParam;
      S.busy = false;
      await validateCode(tokenParam);
      return;
    }
  } catch (err) {
    S.loginErr = err.message || 'Login failed.';
  }
  S.busy = false;
  render();
}

async function logout() {
  stopCamera();
  await api('/logout', {}).catch(() => {});
  S.authenticated = false;
  S.username = null;
  S.result = null;
  render();
}

function loginView() {
  return h('main', { class: 'sc-wrap sc-login' },
    h('section', { class: 'card' },
      h('div', { class: 'sc-brand' },
        h('img', { src: '/static/assets/logo.jpg', alt: 'CodeClub logo' }),
        h('div', null,
          h('h1', null, 'Member QR Validator'),
          h('p', null, 'Sign in to scan and verify club members'))),
      h('form', { class: 'sc-form', onsubmit: submitLogin },
        h('label', { class: 'sc-field' }, 'Username',
          h('input', { type: 'text', value: S.loginUser, autocomplete: 'username', required: true, oninput: (e) => { S.loginUser = e.target.value; } })),
        h('label', { class: 'sc-field' }, 'Password',
          h('input', { type: 'password', value: S.loginPass, autocomplete: 'current-password', required: true, oninput: (e) => { S.loginPass = e.target.value; } })),
        S.loginErr ? h('div', { class: 'sc-err', role: 'alert' }, S.loginErr) : null,
        h('button', { class: 'btn primary block', type: 'submit', disabled: S.busy }, S.busy ? 'Signing in…' : 'Sign in'))));
}

function resultCard() {
  const r = S.result;
  if (!r) return null;
  const cls = r.valid ? 'ok' : (r.registered ? 'warn' : 'bad');
  const pillText = r.valid ? '✓ Registered & Active' : (r.registered ? `⚠ ${r.status}` : '✕ Not Registered');
  const m = r.member;
  return h('section', { class: `card sc-result ${cls}` },
    h('div', { class: 'card-head' },
      h('span', { class: 'sc-status-pill' }, pillText),
      h('span', { class: 'small muted' }, r.scannedAt)),
    h('h3', { class: 'sub' }, m ? m.fullName : r.message),
    !m ? h('p', { class: 'muted' }, 'No registered student matches this QR code or token.') : null,
    m ? h('div', { class: 'sc-meta-grid' },
      h('div', { class: 'sc-kv' }, h('span', null, 'Batch Year'), h('strong', null, `${m.batchYear} E.C.`)),
      h('div', { class: 'sc-kv' }, h('span', null, 'Username'), h('strong', null, m.username ? `@${m.username}` : '—')),
      h('div', { class: 'sc-kv' }, h('span', null, 'Gender'), h('strong', null, m.gender)),
      h('div', { class: 'sc-kv' }, h('span', null, 'Badge & XP'), h('strong', null, `${m.badge} · ${m.xp} XP`)),
      h('div', { class: 'sc-kv' }, h('span', null, 'Joined Via'), h('strong', null, m.source === 'qr' ? 'Club QR' : 'Bot Link')),
      h('div', { class: 'sc-kv' }, h('span', null, 'In-Person Check'), h('strong', null, m.verified ? 'Verified ✓' : 'Not verified'))) : null,
    m && !m.verified && r.valid
      ? h('button', { class: 'btn primary block', disabled: S.busy, onclick: () => verifyMember(m.telegramId) }, 'Mark In-Person Verified')
      : null);
}

function scannerView() {
  return h('main', { class: 'sc-wrap' },
    h('header', { class: 'sc-head' },
      h('div', { class: 'sc-brand' },
        h('img', { src: '/static/assets/logo.jpg', alt: 'CodeClub logo' }),
        h('div', null,
          h('h1', null, 'QR Member Validator'),
          h('p', null, `Signed in as ${S.username || 'admin'}`))),
      h('div', { class: 'btns' },
        h('a', { class: 'btn ghost small', href: '/admin' }, 'Admin'),
        h('button', { class: 'btn ghost small', onclick: logout }, 'Sign out'))),

    resultCard(),

    h('section', { class: 'card' },
      h('div', { class: 'card-head' },
        h('h3', { class: 'sub' }, 'Scan Member QR Code'),
        S.scanning ? h('span', { class: 'tag' }, 'Camera live') : null),
      h('div', { class: 'sc-cam-box' },
        S.scanning
          ? [h('video', { id: 'sc-video', playsinline: true, muted: true, autoplay: true }), h('div', { class: 'sc-reticle' })]
          : h('div', { class: 'sc-cam-idle' },
              h('strong', null, 'Camera is off'),
              h('span', null, 'Tap Start Camera to scan a student QR pass, or upload a photo / paste a token below.'))),
      S.camErr ? h('div', { class: 'sc-err', role: 'alert' }, S.camErr) : null,
      h('div', { class: 'sc-controls' },
        S.scanning
          ? h('button', { class: 'btn ghost', onclick: () => { stopCamera(); render(); } }, 'Stop Camera')
          : h('button', { class: 'btn primary', onclick: startCamera }, 'Start Camera'),
        S.scanning
          ? h('button', { class: 'btn ghost', onclick: () => { S.facingMode = S.facingMode === 'environment' ? 'user' : 'environment'; startCamera(); } }, 'Flip Camera')
          : null,
        h('label', { class: 'btn ghost sc-file-label' }, 'Scan Image / Photo',
          h('input', { type: 'file', accept: 'image/*', capture: 'environment', onchange: handleImageUpload })))),

    h('section', { class: 'card' },
      h('h3', { class: 'sub' }, 'Manual Token / Link Lookup'),
      h('form', { class: 'sc-manual', onsubmit: (e) => { e.preventDefault(); validateCode(S.manualCode); } },
        h('input', {
          type: 'text',
          value: S.manualCode,
          placeholder: 'Paste token, QR URL, or Telegram ID',
          autocomplete: 'off',
          autocapitalize: 'none',
          spellcheck: 'false',
          oninput: (e) => { S.manualCode = e.target.value; },
        }),
        h('button', { class: 'btn primary', type: 'submit', disabled: S.busy }, S.busy ? 'Checking…' : 'Validate'))),

    S.history.length
      ? h('section', { class: 'card' },
          h('h3', { class: 'sub' }, `Recent Scans (${S.history.length})`),
          h('div', { class: 'list' }, S.history.map((item) =>
            h('div', { class: 'sc-hist-row' },
              h('div', null,
                h('div', { style: 'font-weight:700' }, item.member ? item.member.fullName : 'Unknown / Not Registered'),
                h('div', { class: 'small muted' }, `${item.scannedAt} · ${item.member ? `Batch ${item.member.batchYear}` : item.raw.slice(0, 24)}`)),
              h('span', { class: 'tag' }, item.valid ? 'Active' : item.registered ? item.status : 'Invalid')))))
      : null);
}

function render() {
  if (S.loading) {
    root.replaceChildren(h('main', { class: 'sc-wrap' }, h('div', { class: 'skel' }), h('div', { class: 'skel' })));
    return;
  }
  root.replaceChildren(S.authenticated ? scannerView() : loginView());
  if (S.scanning && stream) requestAnimationFrame(attachStreamAndScan);
}

async function boot() {
  // Check #auth=<scToken> issued by the /scanner Telegram bot command
  const hp = new URLSearchParams(location.hash ? location.hash.slice(1) : '');
  const tok = hp.get('auth');
  if (tok && tok.startsWith('sc.')) {
    try { history.replaceState(null, '', location.pathname + location.search); } catch { /* ignore */ }
    await api('/login', { token: tok }).catch(() => {});
  }

  try {
    const sess = await api('/session');
    S.authenticated = !!sess.authenticated;
    S.username = sess.username;
  } catch { /* ignore */ }

  S.loading = false;
  render();

  const tokenParam = new URLSearchParams(location.search).get('token');
  if (S.authenticated && tokenParam) {
    S.manualCode = tokenParam;
    await validateCode(tokenParam);
  }
}

boot();
