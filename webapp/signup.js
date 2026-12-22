const tg = window.Telegram && window.Telegram.WebApp;
if (tg) { try { tg.ready(); tg.expand(); } catch {} }
const token = new URLSearchParams(location.search).get('t') || '';
const $ = (id) => document.getElementById(id);
const err = (m) => { $('err').textContent = m || ''; };

function resolveSignupAuth() {
  const hp = new URLSearchParams(location.hash ? location.hash.slice(1) : '');
  const br = hp.get('auth');
  if (br && br.startsWith('br.')) {
    try { sessionStorage.setItem('cc_browser_token', br); } catch {}
    try { history.replaceState(null, '', location.pathname + location.search); } catch {}
    return { browserToken: br };
  }
  if (tg && tg.initData) return { initData: tg.initData };
  const tmaHash = hp.get('tgWebAppData');
  if (tmaHash) return { initData: tmaHash };
  const sp = new URLSearchParams(location.search).get('tgWebAppData');
  if (sp) return { initData: sp };
  try {
    const cached = sessionStorage.getItem('cc_browser_token');
    if (cached && cached.startsWith('br.')) return { browserToken: cached };
  } catch {}
  return null;
}

let auth = resolveSignupAuth();

const sel = $('year');
sel.innerHTML = '<option value="">Select…</option>';
fetch('/api/batch-years')
  .then((r) => r.json())
  .then(({ min, max }) => {
    for (let y = max; y >= min; y--) {
      const o = document.createElement('option');
      o.value = String(y);
      o.textContent = y + ' E.C.';
      sel.append(o);
    }
  })
  .catch(() => err('Could not load batch years. Close and reopen this page.'));

const requiredIds = ['show', 'dm', 'agree'];
function allAgreed() {
  return requiredIds.every((id) => !!($(id) && $(id).checked));
}
function syncSubmitState() {
  $('go').disabled = !auth || !allAgreed();
}

requiredIds.forEach((id) => {
  if ($(id)) $(id).addEventListener('change', () => { syncSubmitState(); err(''); });
});
syncSubmitState();

setTimeout(() => {
  auth = auth || resolveSignupAuth();
  if (!auth) {
    err('Open this page from the Telegram bot (tap Sign up in the bot).');
  }
  syncSubmitState();
}, 150);

$('f').addEventListener('submit', async (e) => {
  e.preventDefault();
  err('');
  auth = auth || resolveSignupAuth();
  if (!auth) { syncSubmitState(); return err('Open this page from the Telegram bot.'); }

  const fullName = $('name').value.trim();
  const batchYear = Number($('year').value);
  const g = document.querySelector('input[name=gender]:checked');
  if (fullName.length < 2) return err('Please enter your full name.');
  if (!batchYear) return err('Please choose your batch year.');
  if (!g) return err('Please choose your gender.');
  if (!allAgreed()) {
    syncSubmitState();
    return err('You must agree to show your name, allow messages from club members, and accept the Terms and Agreement of Zemen Labs.');
  }

  $('go').disabled = true;
  $('go').textContent = 'Joining…';
  try {
    const res = await fetch('/api/signup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ...auth,
        token: token || undefined,
        fullName,
        batchYear,
        gender: g.value,
        showName: $('show').checked,
        allowDm: $('dm').checked,
        acceptTerms: $('agree').checked,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      err(data.error || 'Something went wrong.');
      syncSubmitState();
      $('go').textContent = 'Join the club';
      return;
    }

    $('f').style.display = 'none';
    $('qrImg').src = data.qrDataUrl || '';
    $('qrTok').textContent = 'Token: ' + (data.memberToken || '');
    if (auth.browserToken) {
      $('openGame').href = '/app#auth=' + encodeURIComponent(auth.browserToken);
    }
    if (!tg || !tg.initData) {
      $('closeBtn').style.display = 'none';
    } else {
      $('closeBtn').onclick = () => tg.close();
    }
    $('pass').classList.add('show');
  } catch {
    err('Network error. Check your connection and try again.');
    syncSubmitState();
    $('go').textContent = 'Join the club';
  }
});
