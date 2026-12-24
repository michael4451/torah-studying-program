/* SAP – the reading screen ("בית המדרש"): Bavli, Yerushalmi and Mishneh Torah with their commentaries.
 * Texts come from Sefaria, a whole book at a time (small and quick), and are kept on the device (IndexedDB "library").
 * catalog.js (made by build-library-catalog.js): LIB.com = [[en, he]], LIB.books = [{c: b|y|r, s: section, t: title, h: hebrew,
 *   n: structure, p: Bavli chapters [[name, first amud]], m: [[commentary, title or 0, how it is tied to the text]]}]
 *   tied: 2 = several comments per segment, 1 = one per segment, 0 = by Sefaria's links (fetched per page).
 * A page is addressed by its place in the book's nested list: Bavli [amud], Yerushalmi [chapter, halakhah], Rambam [chapter]. */
'use strict';
const $ = (q, r = document) => r.querySelector(q), $$ = (q, r = document) => [...r.querySelectorAll(q)];
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const sap = () => { try { return parent !== window && typeof parent.go === 'function' ? parent : null; } catch { return null; } };
const CORPUS = { b: ['תלמוד בבלי', 'דף אחר דף'], y: ['תלמוד ירושלמי', 'פרק והלכה'], r: ['משנה תורה לרמב"ם', 'י"ד ספרי היד החזקה'] };
const BOOKS = LIB.books, byT = new Map(BOOKS.map((b) => [b.t, b]));
const slug = (t) => encodeURIComponent(t.replace(/ /g, '_'));

/* ---------------- preferences (synced with SAP's settings) ---------------- */
const DEF = {
  com: { b: ['Rashi', 'Tosafot'], y: ['Penei Moshe', 'Korban HaEdah'], r: ["Hasagot HaRa'avad", 'Maggid Mishneh', 'Kessef Mishneh'] },
  off: [], layout: 'side', only: false, rows: true, nikud: true, font: 'ui', rashi: false, fs: 21, cfs: 17, split: 42, c: 'b', last: {},
};
function readPrefs() { let p = null; try { p = JSON.parse(localStorage.getItem('tbweb:library')); } catch {} const o = Object.assign({}, DEF, p || {}); o.com = Object.assign({}, DEF.com, o.com); o.last = Object.assign({}, o.last); if (o.serif && !(p && p.font)) o.font = 'serif'; delete o.serif; return o; }
let P = readPrefs();
function savePrefs() { const p = sap(); if (p && p.sapSetting) p.sapSetting('library', P); else localStorage.setItem('tbweb:library', JSON.stringify(P)); }
window.addEventListener('storage', (e) => { if (e.key === 'tbweb:library') P = readPrefs(); if (e.key === 'tbweb:theme') showTheme(); });

/* ---------------- storage ---------------- */
let dbP = null;
function db() {
  return dbP ||= new Promise((ok, no) => {
    const r = indexedDB.open('library', 1);
    r.onupgradeneeded = () => { for (const s of ['books', 'links']) r.result.createObjectStore(s); };
    r.onsuccess = () => { r.result.onversionchange = () => { r.result.close(); dbP = null; }; ok(r.result); }; r.onerror = () => { dbP = null; no(r.error); };
  });
}
async function idb(store, mode, fn) {
  const d = await db();
  return new Promise((ok, no) => { const t = d.transaction(store, mode), q = fn(t.objectStore(store)); t.oncomplete = () => ok(q && q.result); t.onerror = t.onabort = () => no(t.error); });
}
const dbGet = (s, k) => idb(s, 'readonly', (o) => o.get(k)).catch(() => undefined);
const dbPut = (s, k, v) => idb(s, 'readwrite', (o) => o.put(v, k));
let have = new Set();
const loadHave = async () => { have = new Set(await idb('books', 'readonly', (o) => o.getAllKeys()).catch(() => [])); };

/* ---------------- Sefaria ---------------- */
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(path) {
  for (let k = 0; ; k++) {
    let r = null;
    try { r = await fetch('https://www.sefaria.org' + path); } catch (e) { if (!navigator.onLine || k >= 2) throw new Error('offline'); }
    if (r && r.ok) return r.json();
    if (r && r.status !== 429 && r.status < 500) throw new Error('HTTP ' + r.status);
    if (k >= 3) throw new Error('busy');
    await wait(4000 * (k + 1));      // Sefaria asks fast users to slow down
  }
}
const mem = new Map(), busy = new Map();
/** A whole book: { text: nested lists, v: version, d: first level's name } – null when Sefaria has no plain text for it */
function getBook(title) {
  if (mem.has(title)) { const r = mem.get(title); mem.delete(title); mem.set(title, r); return Promise.resolve(r); }
  if (busy.has(title)) return busy.get(title);
  const p = (async () => {
    let rec = await dbGet('books', title);
    if (rec === undefined) {
      const j = await api('/api/v3/texts/' + slug(title) + '?version=hebrew'), v = j.versions && j.versions[0];
      rec = v && Array.isArray(v.text) ? { text: v.text, v: v.versionTitleInHebrew || v.versionTitle, d: (j.sectionNames || [])[0] } : { text: null };
      await dbPut('books', title, rec).catch((e) => toast('אין מקום לשמור במכשיר: ' + e.message));
      have.add(title);
    }
    mem.set(title, rec); if (mem.size > 24) mem.delete(mem.keys().next().value);
    return rec;
  })().finally(() => busy.delete(title));
  busy.set(title, p);
  return p;
}
/** Sefaria's links of a page, kept as { commentary title: [[ref, segment]] } */
async function getLinks(b, pg) {
  const ref = b.t + (pg.ref ? ' ' + pg.ref : '');
  let rec = await dbGet('links', ref);
  if (!rec) {
    rec = {};
    const all = await api('/api/links/' + slug(ref) + '?with_text=0');
    for (const x of Array.isArray(all) ? all : []) {
      if (x.category !== 'Commentary') continue;
      const tail = String(x.anchorRef).slice(b.t.length + 1).split('-')[0].split(':');
      const seg = tail.slice(0, -1).join(':') === pg.ref ? +tail[tail.length - 1] - 1 : 0;
      (rec[x.index_title] ||= []).push([x.ref, seg]);
    }
    await dbPut('links', ref, rec).catch(() => {});
  }
  return rec;
}

/* ---------------- addresses ---------------- */
function heNum(n) {
  let s = ''; for (; n >= 400; n -= 400) s += 'ת';
  if (n >= 100) { s += ' קרש'[Math.floor(n / 100)]; n %= 100; }
  if (n === 15 || n === 16) return s + (n === 15 ? 'טו' : 'טז');
  if (n >= 10) { s += ' יכלמנסעפצ'[Math.floor(n / 10)]; n %= 10; }
  return s + (n ? ' אבגדהוזחט'[n] : '');
}
const gersh = (s) => s.length > 1 ? s.slice(0, -1) + '"' + s.slice(-1) : s + "'";
const pagesMemo = new Map();
/** Every page of a book: { ref: Sefaria's address, path, label, short } */
function pagesOf(b) {
  if (pagesMemo.has(b)) return pagesMemo.get(b);
  let out = [];
  if (b.c === 'b') [...b.n].forEach((x, i) => { if (x === '1') { const d = Math.floor(i / 2) + 1; out.push({ ref: d + (i % 2 ? 'b' : 'a'), path: [i], label: `דף ${gersh(heNum(d))} ${i % 2 ? 'ע"ב' : 'ע"א'}`, short: heNum(d) + (i % 2 ? ':' : '.') }); } });
  else if (b.c === 'y') b.n.forEach((n, c) => { for (let h = 0; h < n; h++) out.push({ ref: `${c + 1}:${h + 1}`, path: [c, h], label: `פרק ${gersh(heNum(c + 1))} הלכה ${gersh(heNum(h + 1))}`, short: heNum(h + 1) }); });
  else if (b.n) for (let c = 0; c < b.n; c++) out.push({ ref: String(c + 1), path: [c], label: `פרק ${gersh(heNum(c + 1))}`, short: heNum(c + 1) });
  else out = [{ ref: '', path: [], label: '', short: 'הכול' }];
  pagesMemo.set(b, out);
  return out;
}
const pageUrl = (b, pg) => `#/r/${slug(b.t)}/${pg.ref || 'all'}`;
const at = (x, path) => { for (const i of path) x = Array.isArray(x) ? x[i] : undefined; return x; };
const flat = (x) => Array.isArray(x) ? x.flatMap(flat) : x ? [x] : [];
/** The text of a ref such as "Rosh on Berakhot 1:1:2-4" out of the loaded book */
function byRef(rec, title, ref) {
  const [a, z] = ref.slice(title.length + 1).split('-'), num = (p) => { const m = p.match(/^(\d+)([ab])$/); return m ? (m[1] - 1) * 2 + (m[2] === 'b' ? 1 : 0) : +p - 1; };
  const path = a.split(':').map(num); if (path.some(Number.isNaN)) return [];
  const last = path.pop(), up = at(rec.text, path); if (!Array.isArray(up)) return [];
  const end = z && !z.includes(':') ? num(z) : last;
  return flat(up.slice(last, Math.max(last, end) + 1));
}

/* ---------------- text cleaning ---------------- */
const KEEP = new Set(['B', 'STRONG', 'I', 'EM', 'SMALL', 'BIG', 'BR', 'U', 'SUB']);
function clean(html, nikud = true) {
  const t = document.createElement('template'); t.innerHTML = String(html);
  const walk = (n) => {
    if (n.nodeType === 3) return esc(nikud ? n.data : n.data.replace(/[\u0591-\u05BD\u05BF-\u05C7]/g, ''));
    if (n.nodeType !== 1) return '';
    const g = n.tagName;
    if (g === 'SCRIPT' || g === 'STYLE' || (g === 'I' && n.classList.contains('footnote')) || (g === 'SUP' && n.classList.contains('footnote-marker'))) return '';
    if (g === 'I' && n.dataset.overlay) { if (n.dataset.overlay !== 'Vilna Pages') return ''; const m = (n.dataset.value || '').match(/^(\d+)([ab])$/); return m ? `<span class="vp" title="דפוס וילנא">${gersh(heNum(+m[1]))} ${m[2] === 'b' ? 'ע&quot;ב' : 'ע&quot;א'}</span>` : ''; }
    if (g === 'I' && n.dataset.commentator) return '';
    if (g === 'IMG') return /^(data:image\/|https:\/\/[\w.-]*sefaria\.org\/)/.test(n.getAttribute('src') || '') ? `<img alt="" src="${esc(n.getAttribute('src'))}">` : '';
    if (g === 'BR') return '<br>';
    const inner = [...n.childNodes].map(walk).join('');
    return KEEP.has(g) ? `<${g.toLowerCase()}>${inner}</${g.toLowerCase()}>` : inner;
  };
  return [...t.content.childNodes].map(walk).join('').trim();
}
const plain = (h) => { const t = document.createElement('template'); t.innerHTML = clean(h, false); t.content.querySelectorAll('.vp').forEach((e) => e.remove()); return t.content.textContent; };
/** A comment, with its opening words (up to the dash) in bold */
function comment(h) {
  const s = clean(h);
  if (/^<(b|strong|big)>/.test(s)) return s;
  const m = s.match(/^([^<]{2,120}?)(\s[–—-]\s)/) || s.match(/^([^<.]{2,70})(\.\s)/);
  return m ? `<b>${m[1]}</b>${m[2]}${s.slice(m[0].length)}` : s;
}

/* ---------------- commentaries of a page ---------------- */
const comOf = (b) => b.m.map(([ci, t, tie]) => ({ en: LIB.com[ci][0], he: LIB.com[ci][1], t: t || `${LIB.com[ci][0]} on ${b.t}`, tie }));
// a book that has none of the chosen commentaries (Tamid has no Rashi) shows its first two instead
const chosen = (b) => { const all = comOf(b), on = P.com[b.c], r = all.filter((c) => on.includes(c.en)); return r.length || !on.length ? r : all.slice(0, 2); };
/** → { items: [{seg, h: [html]}], err } ; seg -1 = belongs to the page as a whole */
async function pageComments(b, pg, c, nSegs) {
  const rec = await getBook(c.t);
  if (!rec.text) return { items: [], err: 'none' };
  const items = [];
  if (c.tie) {
    const node = at(rec.text, pg.path);
    if (Array.isArray(node)) node.forEach((x, i) => { const h = flat(x); if (h.length) items.push({ seg: Math.min(i, nSegs - 1), h }); });
    return { items };
  }
  let links = null, err; try { links = (await getLinks(b, pg))[c.t] || []; } catch (e) { err = 'links'; }
  const daf = b.c === 'b' && /^(Daf|Talmud)$/.test(rec.d || '') && !/^Rif /.test(c.t);
  if (daf) {   // the commentary is itself arranged by daf: all of it, each piece tied by its link or to where the one before it was
    const where = new Map(); for (const [ref, seg] of links || []) { const m = ref.slice(c.t.length + 1).match(/^(\d+[ab]):(\d+)/); if (m && m[1] === pg.ref && !where.has(+m[2] - 1)) where.set(+m[2] - 1, seg); }
    let seg = -1; const node = at(rec.text, pg.path);
    if (Array.isArray(node)) node.forEach((x, i) => { if (where.has(i)) seg = where.get(i); const h = flat(x); if (h.length) items.push({ seg, h }); });
  } else {
    const seen = new Set();
    for (const [ref, seg] of links || []) { if (seen.has(ref)) continue; seen.add(ref); const h = byRef(rec, c.t, ref); if (h.length) items.push({ seg, h }); }
  }
  return { items: items.sort((x, y) => x.seg - y.seg), err: err && !daf ? err : undefined };
}

/* ---------------- screens ---------------- */
const app = $('#app');
let cur = null, token = 0;       // cur: the open page { b, pg, i, segs, com: Map(en → {c, items, err}), sel }
function toast(t) { const e = $('#toast'); e.textContent = t; e.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => { e.hidden = true; }, 3500); }
function bar(html, up, reading) { $('#where').innerHTML = html; $('#up').hidden = !up; $('#up').onclick = () => { location.hash = up; }; $('#readTools').hidden = !reading; app.className = reading ? 'reading' : ''; closeSheet(); }
const lastOf = (c) => { const l = P.last[c], b = l && byT.get(l[0]); const pg = b && pagesOf(b).find((x) => x.ref === l[1]); return pg ? { b, pg } : null; };
const loadErr = (e) => e.message === 'offline' ? 'אין חיבור לאינטרנט, והספר הזה עוד לא נשמר במכשיר.' : e.message === 'busy' ? 'ספריא עמוסה כרגע. נסה שוב בעוד דקה.' : 'הטעינה נכשלה (' + esc(e.message) + ').';

function showHome() {
  cur = null; bar('<b>בית המדרש</b>', '', false);
  const c = P.c, l = lastOf(c);
  app.innerHTML = `<div class="wrap"><div class="tabs">${Object.entries(CORPUS).map(([k, [h, d]]) => `<button class="tab" data-c="${k}" aria-pressed="${k === c}"><b>${esc(h)}</b><span>${esc(d)}</span></button>`).join('')}</div>
    <div class="row">${l ? `<button class="cont" data-href="${pageUrl(l.b, l.pg)}">המשך: ${esc(l.b.h)} ${esc(l.pg.label)}</button>` : ''}<input id="find" type="search" placeholder="חיפוש ספר" aria-label="חיפוש ספר"></div>
    <div id="books"></div>
    <div id="dl" class="row"></div></div>`;
  const list = (q) => {
    const secs = new Map(); for (const b of BOOKS) if (q ? b.h.replace(/["']/g, '').includes(q) : b.c === c) { const k = q ? CORPUS[b.c][0] : b.s; if (!secs.has(k)) secs.set(k, []); secs.get(k).push(b); }
    $('#books').innerHTML = [...secs].map(([s, bs]) => `<h2>${esc(s)}</h2><div class="books">${bs.map((b) => `<button data-href="#/b/${slug(b.t)}" class="${have.has(b.t) ? 'have' : ''}">${esc(b.h)}</button>`).join('')}</div>`).join('') || '<p class="note">לא נמצא ספר בשם הזה.</p>';
  };
  list(''); $('#find').oninput = (e) => list(e.target.value.trim().replace(/["']/g, ''));
  $$('.tab').forEach((t) => { t.onclick = () => { P.c = t.dataset.c; savePrefs(); showHome(); }; });
  dlRow(BOOKS.filter((b) => b.c === c), `כל ה${c === 'r' ? 'משנה תורה' : c === 'b' ? 'בבלי' : 'ירושלמי'}`, false);
}

function showBook(b) {
  cur = null; bar(`<b>${esc(b.h)}</b><small>${esc(CORPUS[b.c][0])}</small>`, '#/', false);
  const pages = pagesOf(b), l = P.last[b.c], cell = (p) => `<button data-href="${pageUrl(b, p)}" class="${l && l[0] === b.t && l[1] === p.ref ? 'last' : ''}" aria-label="${esc(p.label || p.short)}">${esc(p.short)}</button>`;
  if (!b.n) { location.replace(pageUrl(b, pages[0])); return; }
  let body = '';
  if (b.c === 'b' && b.p.length) b.p.forEach(([name, from], i) => { const to = i + 1 < b.p.length ? b.p[i + 1][1] : 1e9, ps = pages.filter((p) => (i === 0 || p.path[0] >= from) && p.path[0] < to || (p.path[0] === from)); body += `<h2>${esc(perekName(name, i))}</h2><div class="cells">${ps.map(cell).join('')}</div>`; });
  else if (b.c === 'y') b.n.forEach((n, c) => { body += `<h2>פרק ${gersh(heNum(c + 1))}</h2><div class="cells">${pages.filter((p) => p.path[0] === c).map(cell).join('')}</div>`; });
  else body = `<h2>פרקים</h2><div class="cells">${pages.map(cell).join('')}</div>`;
  app.innerHTML = `<div class="wrap"><h1>${esc(b.h)}</h1>${body}<div id="dl" class="row" style="margin-top:28px"></div></div>`;
  dlRow([b], b.c === 'r' ? 'ההלכות האלה' : 'המסכת', true);
}
const perekName = (n, i) => /^פרק/.test(n) ? n : `פרק ${gersh(heNum(i + 1))}: ${n}`;

/* ---------------- offline download ---------------- */
let dl = null;     // { label, done, all, stop }
function dlTitles(books, links) {
  const out = []; for (const b of books) { out.push({ t: b.t }); for (const c of chosen(b)) { out.push({ t: c.t }); } if (links && chosen(b).some((c) => !c.tie)) for (const pg of pagesOf(b)) out.push({ b, pg }); }
  return out;
}
function dlRow(books, label, links) {
  const el = $('#dl'); if (!el) return;
  if (dl) { el.innerHTML = `<div style="flex:1;min-width:220px">${esc(dl.label)}: ${dl.done} מתוך ${dl.all}<div class="prog"><i style="width:${100 * dl.done / dl.all}%"></i></div></div><button id="dlStop">עצור</button>`; $('#dlStop').onclick = () => { dl.stop = true; }; dl.draw = () => dlRow(books, label, links); return; }
  const names = [...new Set(books.flatMap((b) => chosen(b).map((c) => c.he)))], todo = dlTitles(books, false).filter((x) => !have.has(x.t));
  if (!todo.length && !(links && chosen(books[0]).some((c) => !c.tie))) { el.innerHTML = `<span class="muted">✓ שמור במכשיר: ${esc(label)}, עם ${esc(names.join(', ') || 'הטקסט בלבד')}</span>`; return; }
  el.innerHTML = `<button id="dlGo">⬇ הורדת ${esc(label)} לשימוש בלי אינטרנט</button><span class="muted">עם ${esc(names.join(', ') || 'הטקסט בלבד')}. כל ספר שאתה פותח נשמר גם בלי זה.</span>`;
  $('#dlGo').onclick = () => download(books, label, links);
}
async function download(books, label, links) {
  const jobs = dlTitles(books, links).filter((x) => x.pg || !have.has(x.t));
  const me = dl = { label, done: 0, all: jobs.length, stop: false, draw: () => dlRow(books, label, links) }; me.draw();
  try { navigator.storage?.persist?.(); } catch {}
  let bad = 0;
  for (const j of jobs) {
    if (me.stop) break;
    try {
      const t0 = Date.now(); if (j.pg) await getLinks(j.b, j.pg); else await getBook(j.t);
      if (Date.now() - t0 > 60) await wait(700);       // came from the network: keep a gentle pace
    } catch (e) { bad++; if (e.message === 'offline') { me.stop = true; toast('אין חיבור לאינטרנט. מה שירד נשמר, ואפשר להמשיך אחר כך.'); } }
    me.done++; me.draw();
  }
  dl = null; me.draw();
  if (!me.stop) toast(bad ? `ההורדה הסתיימה. ${bad} פריטים לא ירדו; אפשר ללחוץ שוב.` : 'ההורדה הסתיימה. הכול שמור במכשיר.');
}

/* ---------------- the reading page ---------------- */
function applyView() {
  const s = document.documentElement.style; s.setProperty('--fs', P.fs + 'px'); s.setProperty('--cfs', P.cfs + 'px'); s.setProperty('--split', P.split + '%');
  document.body.dataset.font = P.font; document.body.classList.toggle('rashi', P.rashi);
}
async function showPage(b, i) {
  const me = ++token, pages = pagesOf(b), pg = pages[i];
  cur = { b, pg, i, segs: null, com: new Map(), sel: null };
  let pi = -1; if (b.c === 'b') b.p.forEach(([, from], k) => { if (from <= pg.path[0]) pi = k; });
  const perek = pi >= 0 ? perekName(b.p[pi][0], pi) : '';
  bar(`<button id="toc" title="מעבר לדף אחר"><b>${esc(b.h)}${pg.label ? ' · ' + esc(pg.label) : ''}</b>${perek ? `<small>${esc(perek)}</small>` : ''}</button>`, b.n ? '#/b/' + slug(b.t) : '#/', true);
  $('#toc').onclick = $('#up').onclick;
  $('#prev').disabled = !pages[i - 1]; $('#next').disabled = !pages[i + 1];
  app.innerHTML = '<div class="load" style="flex:1">טוען…</div>';
  let rec; try { rec = await getBook(b.t); } catch (e) { if (me === token) { app.innerHTML = `<div class="load" style="flex:1">${loadErr(e)}<br><br><button id="again">נסה שוב</button></div>`; $('#again').onclick = () => showPage(b, i); } return; }
  if (me !== token) return;
  cur.segs = flat2(at(rec.text, pg.path)); cur.v = rec.v;
  P.last[b.c] = [b.t, pg.ref]; P.c = b.c; savePrefs();
  draw(); loadComments();
}
/** One string per segment, keeping the numbering (an inner list is joined) */
const flat2 = (x) => (Array.isArray(x) ? x : x ? [x] : []).map((s) => flat(s).join(' '));

function draw() {
  const { b, pg, i, segs } = cur, pages = pagesOf(b), rows = P.rows || P.layout === 'inline' || b.c === 'r';
  const top = $('.ptext')?.scrollTop || 0, same = cur.drawn;
  const text = segs.map((s, k) => s ? `<span class="seg" tabindex="0" data-s="${k}">${b.c === 'r' ? `<span class="num">${heNum(k + 1)}</span>` : ''}${clean(s, P.nikud)}<span class="cnt"></span></span>` : '').join(rows ? '' : ' ');
  const near = (p, t) => p ? `<button data-href="${pageUrl(b, p)}">${t} ${esc(p.label)}</button>` : '<span></span>';
  app.innerHTML = `<div class="ptext"><div class="text ${rows ? 'rows' : ''}">${text || '<p class="note">אין טקסט בעמוד הזה.</p>'}
    <div class="foot">${near(pages[i - 1], '▸')}${near(pages[i + 1], '◂')}</div><div class="src">הטקסטים מאתר ספריא${cur.v ? ' · ' + esc(cur.v) : ''}</div></div></div>
    ${P.layout === 'side' ? '<div class="gutter" title="גרירה משנה את הרוחב"></div><div class="pcom" aria-label="מפרשים"></div>' : ''}`;
  if (same) $('.ptext').scrollTop = top;
  cur.drawn = true;
  if (P.layout === 'side') gutter();
  drawComments();
}
async function loadComments() {
  const me = cur, list = chosen(me.b);
  await Promise.all(list.filter((c) => !me.com.has(c.en)).map(async (c) => {
    me.com.set(c.en, { c, items: null });
    let r; try { r = await pageComments(me.b, me.pg, c, me.segs.length); } catch (e) { r = { items: [], err: e.message, retry: true }; }
    me.com.set(c.en, { c, ...r });
    if (cur === me) drawComments();
  }));
  if (cur !== me) return;
  drawComments();
  // the next page is usually wanted: its texts are in the same books, so only the links (if used) are worth fetching ahead
  const nx = pagesOf(me.b)[me.i + 1]; if (nx && navigator.onLine && list.some((c) => !c.tie)) getLinks(me.b, nx).catch(() => {});
}
/** The chosen commentaries in order, with a colour each */
const active = () => chosen(cur.b).map((c, k) => ({ ...(cur.com.get(c.en) || { c, items: null }), col: `var(--c${k % 6})` }));
const itemsHtml = (list) => list.map(({ a, it }) => `<div class="c${/^(Rashi|Tosafot)$/.test(a.c.en) ? ' rs' : ''}" style="--cc:${a.col}"><div class="cn">${esc(a.c.he)}</div><div class="ct">${it.h.map((h) => `<p>${comment(h)}</p>`).join('')}</div></div>`).join('');
function drawComments() {
  if (!cur || !cur.segs) return;
  const act = active(), vis = act.filter((a) => !P.off.includes(a.c.en)), groups = new Map();
  for (const a of vis) for (const it of a.items || []) { if (!groups.has(it.seg)) groups.set(it.seg, []); groups.get(it.seg).push({ a, it }); }
  cur.groups = groups;
  // a dot in each commentary's colour marks the segments it comments on
  $$('.seg').forEach((e) => { const g = P.layout !== 'text' && groups.get(+e.dataset.s) || []; $('.cnt', e).innerHTML = [...new Map(g.map((x) => [x.a.c.en, x.a])).values()].map((a) => `<i style="background:${a.col}" title="${esc(a.c.he)}"></i>`).join(''); });
  if (P.layout === 'inline') return drawInline();
  const box = $('.pcom'); if (!box) return;
  const only = P.only && cur.sel != null, keys = [...groups.keys()].sort((x, y) => (x < 0 ? 1e9 : x) - (y < 0 ? 1e9 : y)).filter((k) => !only || k === cur.sel);
  const waiting = act.filter((a) => !a.items), bad = act.filter((a) => a.err && !P.off.includes(a.c.en));
  const top = box.scrollTop;
  box.innerHTML = `<div class="chead">${act.map((a) => `<button class="chip" style="--cc:${a.col}" data-com="${esc(a.c.en)}" aria-pressed="${!P.off.includes(a.c.en)}" title="הצגה או הסתרה">${esc(a.c.he)}</button>`).join('')}<button id="moreCom" title="בחירת מפרשים">+ מפרש</button><span class="sp"></span><button id="onlyBtn" aria-pressed="${P.only}" title="להציג רק את המפרשים על הקטע שנבחר">רק הקטע הנבחר</button></div>
    <div class="clist">${keys.map((k) => `<div class="g${k === cur.sel ? ' on' : ''}" data-g="${k}"><div class="gq">${k < 0 ? 'על הדף (בלי קישור לקטע מסוים)' : esc((cur.b.c === 'r' ? 'הלכה ' + heNum(k + 1) + ' · ' : '') + plain(cur.segs[k] || '').slice(0, 70))}</div>${itemsHtml(groups.get(k))}</div>`).join('')}
    ${waiting.length ? `<p class="note">טוען: ${esc(waiting.map((a) => a.c.he).join(', '))}…</p>` : ''}
    ${bad.map((a) => `<p class="note">${esc(a.c.he)}: ${a.err === 'none' ? 'אין לספר הזה טקסט זמין בספריא.' : a.err === 'links' ? 'כדי לדעת מה הוא כותב על הדף הזה צריך חיבור לאינטרנט.' : loadErr({ message: a.err })}</p>`).join('')}
    ${!act.length ? '<p class="note">לא נבחרו מפרשים. לחץ על "+ מפרש" כדי לבחור.</p>' : !keys.length && !waiting.length && !bad.length ? `<p class="note">${only ? 'אין פירוש על הקטע הזה מהמפרשים שבחרת.' : 'אין פירוש על הדף הזה מהמפרשים שבחרת.'}</p>` : ''}</div>`;
  box.scrollTop = top;
  $('#moreCom').onclick = comSheet;
  $('#onlyBtn').onclick = () => { P.only = !P.only; savePrefs(); drawComments(); if (P.only && cur.sel == null) toast('לחץ על קטע כדי לראות רק את המפרשים שלו'); };
}
function drawInline() {
  $$('.inl').forEach((e) => e.remove());
  if (cur.groups.has(-1)) { const d = document.createElement('details'); d.className = 'inl'; d.innerHTML = `<summary>עוד פירושים על הדף</summary>${itemsHtml(cur.groups.get(-1))}`; $('.foot').before(d); }
  if (cur.sel == null) return;
  const seg = $(`.seg[data-s="${cur.sel}"]`); if (!seg) return;
  const list = cur.groups.get(cur.sel) || [], waiting = active().some((a) => !a.items);
  const d = document.createElement('div'); d.className = 'inl';
  d.innerHTML = list.length ? itemsHtml(list) : `<p class="note">${waiting ? 'טוען מפרשים…' : 'אין פירוש על הקטע הזה מהמפרשים שבחרת.'}</p>`;
  seg.after(d);
}
function select(k) {
  cur.sel = cur.sel === k ? null : k;
  $$('.seg').forEach((e) => e.classList.toggle('on', +e.dataset.s === cur.sel));
  if (P.layout === 'text') return;
  drawComments();
  const box = $('.pcom'); if (!box || cur.sel == null) return;
  if (P.only) { box.scrollTop = 0; return; }
  const gs = $$('.g', box), g = gs.find((e) => +e.dataset.g === k) || gs.filter((e) => +e.dataset.g >= 0 && +e.dataset.g < k).pop();
  if (g) box.scrollTop += g.getBoundingClientRect().top - box.getBoundingClientRect().top - $('.chead', box).offsetHeight;
  if (!cur.groups.has(k)) toast('אין פירוש על הקטע הזה מהמפרשים שבחרת');
}
function gutter() {
  const g = $('.gutter');
  g.onpointerdown = (e) => { g.setPointerCapture(e.pointerId); e.preventDefault(); };
  g.onpointermove = (e) => {
    if (!g.hasPointerCapture(e.pointerId)) return;
    const r = app.getBoundingClientRect(), col = getComputedStyle(app).flexDirection === 'column';
    P.split = Math.round(Math.min(75, Math.max(18, 100 * (col ? (r.bottom - e.clientY) / r.height : (e.clientX - r.left) / r.width))));
    applyView();
  };
  g.onpointerup = savePrefs;
}

/* ---------------- side sheets ---------------- */
function closeSheet() { $('#sheet').hidden = $('#shade').hidden = true; }
function sheet(title, html) { const s = $('#sheet'); s.innerHTML = `<div class="shead"><h3>${title}</h3><button id="shX">סגור</button></div>${html}`; s.scrollTop = 0; s.hidden = $('#shade').hidden = false; $('#shX').onclick = closeSheet; $('#shX').focus(); }
function comSheet() {
  const b = cur.b, me = cur, all = comOf(b), on = chosen(b).map((c) => c.en);
  const line = (c) => `<label class="cl"><input type="checkbox" data-en="${esc(c.en)}" ${on.includes(c.en) ? 'checked' : ''}><span>${esc(c.he)}</span><span data-n="${esc(c.t)}"></span></label>`;
  sheet('מפרשים', `<p class="muted" style="margin:10px 0">הבחירה נשמרת לכל ה${b.c === 'b' ? 'בבלי' : b.c === 'y' ? 'ירושלמי' : 'רמב"ם'}. המספר הוא כמה פירושים מקושרים לדף הפתוח.</p>${all.map(line).join('') || '<p class="note">אין מפרשים לספר הזה.</p>'}`);
  $$('#sheet input').forEach((x) => { x.onchange = () => {
    const en = x.dataset.en, now = [...new Set([...P.com[b.c], ...chosen(b).map((c) => c.en)])]; P.com[b.c] = x.checked ? [...now, en] : now.filter((e) => e !== en); P.off = P.off.filter((e) => e !== en); savePrefs();
    if (P.layout === 'text') { P.layout = 'side'; savePrefs(); draw(); }
    drawComments(); loadComments();
  }; });
  getLinks(b, me.pg).then((l) => { $$('#sheet [data-n]').forEach((e) => { e.textContent = l[e.dataset.n]?.length || ''; }); }).catch(() => {});
}
function viewSheet() {
  const opt = (k, v, t) => `<button data-k="${k}" data-v='${JSON.stringify(v)}' aria-pressed="${P[k] === v}">${t}</button>`;
  const size = (k, t) => `<h4>${t}</h4><div class="opts"><button data-z="${k}" data-d="-1" aria-label="הקטנה">א−</button><button data-z="${k}" data-d="1" aria-label="הגדלה">א+</button></div>`;
  sheet('תצוגה', `${size('fs', 'גודל הטקסט')}${size('cfs', 'גודל המפרשים')}
    <h4>מקום המפרשים</h4><div class="opts">${opt('layout', 'side', 'לצד הטקסט')}${opt('layout', 'inline', 'מתחת לקטע שנבחר')}${opt('layout', 'text', 'בלי מפרשים')}</div>
    ${cur.b.c !== 'r' ? `<h4>מבנה הטקסט</h4><div class="opts">${opt('rows', true, 'שורה לכל קטע')}${opt('rows', false, 'טקסט רציף')}</div>` : ''}
    <h4>ניקוד</h4><div class="opts">${opt('nikud', true, 'עם ניקוד')}${opt('nikud', false, 'בלי ניקוד')}</div>
    <h4>גופן</h4><div class="opts">${opt('font', 'ui', 'מודרני')}${opt('font', 'serif', 'כמו בספר')}${opt('font', 'vilna', 'ש"ס וילנא')}</div>
    <h4>רש"י ותוספות</h4><div class="opts">${opt('rashi', false, 'אותיות רגילות')}${opt('rashi', true, 'כתב רש"י')}</div>`);
  $$('#sheet [data-k]').forEach((x) => { x.onclick = () => { P[x.dataset.k] = JSON.parse(x.dataset.v); savePrefs(); applyView(); const s = $('#sheet').scrollTop; draw(); mark(); viewSheet(); $('#sheet').scrollTop = s; }; });
  $$('#sheet [data-z]').forEach((x) => { x.onclick = () => { const k = x.dataset.z; P[k] = Math.min(40, Math.max(12, P[k] + +x.dataset.d)); savePrefs(); applyView(); }; });
}
const mark = () => $$('.seg').forEach((e) => e.classList.toggle('on', +e.dataset.s === cur.sel));

/* ---------------- wiring ---------------- */
function route() {
  const [, v, t, ref] = location.hash.split('/'); token++;
  let b = null; try { b = t && byT.get(decodeURIComponent(t).replace(/_/g, ' ')); } catch {}
  if (v === 'b' && b) showBook(b);
  else if (v === 'r' && b) { const i = pagesOf(b).findIndex((p) => (p.ref || 'all') === ref); if (i < 0) showBook(b); else showPage(b, i); }
  else showHome();
  if (v !== 'r') app.scrollTop = 0;
}
const step = (d) => { if (!cur) return; const p = pagesOf(cur.b)[cur.i + d]; if (p) location.hash = pageUrl(cur.b, p); };
document.addEventListener('click', (e) => {
  const h = e.target.closest('[data-href]'); if (h) { location.hash = h.dataset.href; return; }
  const c = e.target.closest('[data-com]'); if (c) { const en = c.dataset.com; P.off = P.off.includes(en) ? P.off.filter((x) => x !== en) : [...P.off, en]; savePrefs(); drawComments(); return; }
  const q = e.target.closest('.gq'); if (q) { const k = +q.parentNode.dataset.g, s = $(`.seg[data-s="${k}"]`); if (s) { cur.sel = k; mark(); drawComments(); s.scrollIntoView({ block: 'center', behavior: 'smooth' }); } return; }
  const s = e.target.closest('.seg'); if (s && String(getSelection()) === '') select(+s.dataset.s);
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('#sheet').hidden) return closeSheet();
  if (!cur || !$('#sheet').hidden || /INPUT/.test(e.target.tagName)) return;
  if (e.key === 'ArrowLeft') step(1); else if (e.key === 'ArrowRight') step(-1);
  else if ((e.key === 'Enter' || e.key === ' ') && e.target.classList.contains('seg')) { e.preventDefault(); select(+e.target.dataset.s); }
});
$('#prev').onclick = () => step(-1); $('#next').onclick = () => step(1);
$('#btnCom').onclick = comSheet; $('#btnView').onclick = viewSheet; $('#shade').onclick = closeSheet;
$('#sapHome').onclick = () => { const p = sap(); if (p) p.go('home'); else location.href = '../'; };
$('#sapRefresh').onclick = () => { const p = sap(); if (p && p.sapRefresh) p.sapRefresh(); else location.reload(); };
const isDark = () => { const t = document.documentElement.dataset.theme; return t ? t === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches; };
function showTheme() { const b = $('#sapTheme'), d = isDark(); b.textContent = d ? '☀' : '☾'; b.title = d ? 'מעבר למצב בהיר' : 'מעבר למצב כהה'; }
$('#sapTheme').onclick = () => { const p = sap(), t = isDark() ? 'light' : 'dark'; if (p && p.cycleTheme) p.cycleTheme(); else localStorage.setItem('tbweb:theme', JSON.stringify(t)); document.documentElement.dataset.theme = t; showTheme(); };
window.addEventListener('hashchange', route);
applyView(); showTheme(); loadHave().then(route);
