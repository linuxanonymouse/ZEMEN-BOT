const root = document.getElementById('terms-root');

const h = (tag, props, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
};

fetch('/api/terms')
  .then((r) => {
    if (!r.ok) throw new Error('load_failed');
    return r.json();
  })
  .then((doc) => {
    const sections = Array.isArray(doc.sections) ? doc.sections : [];
    const nodes = [
      h('header', { class: 'terms-head' },
        h('img', { src: '/static/assets/logo.jpg', alt: 'CodeClub logo' }),
        h('div', null,
          h('h1', null, doc.title || 'Terms & Agreement'),
          h('p', null, `Effective: ${doc.effectiveDate} · Version ${doc.version} · ${sections.length} Sections`))),
      h('section', { class: 'card terms-sec' },
        h('p', null, doc.intro),
        h('p', { class: 'small muted' }, 'Registration requires explicit agreement to ALL Platform Terms, Partner Data Sharing & Terms, and Event Sponsor Subscriber Visibility & Terms.')),
      ...sections.map((sec, idx) =>
        h('section', { class: 'card terms-sec', id: 'sec-' + (idx + 1) },
          h('h2', null, sec.title),
          ...(Array.isArray(sec.paragraphs) ? sec.paragraphs : []).map((p) => h('p', null, p)))),
      h('div', { class: 'terms-foot' },
        h('button', {
          class: 'btn ghost',
          type: 'button',
          onclick: () => {
            if (history.length > 1) history.back();
            else {
              window.close();
              location.href = '/signup';
            }
          },
        }, 'Back to Sign Up')),
    ];
    root.replaceChildren(...nodes);
  })
  .catch(() => {
    root.replaceChildren(h('div', { class: 'card' }, h('p', null, 'Could not load Terms & Agreement. Please refresh.')));
  });
