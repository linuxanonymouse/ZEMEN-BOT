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
  .then((r) => r.json())
  .then((doc) => {
    root.replaceChildren(
      h('header', { class: 'terms-head' },
        h('img', { src: '/static/assets/logo.jpg', alt: 'CodeClub logo' }),
        h('div', null,
          h('h1', null, doc.title),
          h('p', null, `Effective: ${doc.effectiveDate} · Version ${doc.version}`))),
      h('section', { class: 'card' },
        h('p', null, doc.intro)),
      doc.sections.map((sec) =>
        h('section', { class: 'card terms-sec' },
          h('h2', null, sec.title),
          sec.paragraphs.map((p) => h('p', null, p)))),
      h('div', { class: 'terms-foot' },
        h('button', { class: 'btn ghost', onclick: () => { if (history.length > 1) history.back(); else window.close(); } }, 'Back')));
  })
  .catch(() => {
    root.replaceChildren(h('div', { class: 'card' }, h('p', null, 'Could not load Terms & Agreement. Please refresh.')));
  });
