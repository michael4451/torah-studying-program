/* שינון בעל פה – memorize Mishnah, Gemara and Shulchan Aruch.
 * Part of SAP: runs inside SAP's "שינון בעל פה" screen (an iframe), which also keeps it offline (SAP's service worker).
 * Texts come from the Sefaria API and are stored in IndexedDB for offline use.
 * Progress (XP, levels, stars, spaced repetition) is stored in IndexedDB too. */
'use strict';

const CAT = window.CATALOG;
const CORPORA = {
  mishnah: { name: 'משנה', books: CAT.mishnah, chap: 'פרק', unit: 'משנה' },
  gemara: { name: 'גמרא', books: CAT.gemara, chap: 'דף', unit: 'עמוד' },
  sa: { name: 'שולחן ערוך', books: CAT.sa, chap: 'סימן', unit: 'סעיף' },
};
const DIFFS = [
  { id: 0, name: 'קל', desc: 'חצי מהמילים גלויות', mult: 0.5 },
  { id: 1, name: 'בינוני', desc: 'אות ראשונה של כל מילה', mult: 1 },
  { id: 2, name: 'קשה', desc: 'רק משבצות ריקות', mult: 1.5 },
  { id: 3, name: 'מומחה', desc: 'בלי שום רמז', mult: 2 },
];
const PASS = 0.9;
const SRS_DAYS = [0, 1, 2, 4, 8, 16, 32, 64, 128];
const RANKS = ['מתחיל', 'תינוק של בית רבן', 'תלמיד', 'תלמיד שקדן', 'בן ישיבה', 'בקי', 'צורבא מרבנן', 'מתמיד', 'למדן', 'תלמיד חכם', 'חריף', 'סיני', 'עוקר הרים', 'גאון', 'מאור הגולה'];

/* ---------------- helpers ---------------- */
// SAP is the page around this one (same site). sap() is null when this page is opened on its own.
const sap = () => { try { return window.parent !== window && typeof window.parent.go === 'function' ? window.parent : null; } catch (e) { return null; } };
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const today = () => Math.floor((Date.now() - new Date().getTimezoneOffset() * 60000) / 864e5);
function heNum(n) {
  const ones = ['', 'א', 'ב', 'ג', 'ד', 'ה', 'ו', 'ז', 'ח', 'ט'];
  const tens = ['', 'י', 'כ', 'ל', 'מ', 'נ', 'ס', 'ע', 'פ', 'צ'];
  const hund = ['', 'ק', 'ר', 'ש', 'ת'];
  let s = '';
  let h = Math.floor(n / 100);
  while (h > 4) { s += 'ת'; h -= 4; }
  s += hund[h];
  const r = n % 100;
  if (r === 15) s += 'טו'; else if (r === 16) s += 'טז'; else s += tens[Math.floor(r / 10)] + ones[r % 10];
  return s.length > 1 ? s.slice(0, -1) + '"' + s.slice(-1) : s + "'";
}
const stripNikud = (s) => s.replace(/[֑-ׇ]/g, (c) => (c === '־' ? ' ' : ''));
function starsHtml(n, max = 4) {
  let s = '';
  for (let i = 0; i < max; i++) s += i < n ? '★' : '<span class="off">★</span>';
  return `<span class="stars">${s}</span>`;
}

/* ---------------- storage (IndexedDB) ---------------- */
const DB = {
  db: null,
  open() {
    if (this.db) return Promise.resolve(this.db);
    return new Promise((res, rej) => {
      const r = indexedDB.open('shinun', 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore('books');
        r.result.createObjectStore('kv');
      };
      r.onsuccess = () => { this.db = r.result; res(this.db); };
      r.onerror = () => rej(r.error);
    });
  },
  async get(store, key) {
    const db = await this.open();
    return new Promise((res, rej) => {
      const r = db.transaction(store).objectStore(store).get(key);
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  },
  async put(store, key, val) {
    const db = await this.open();
    return new Promise((res, rej) => {
      const t = db.transaction(store, 'readwrite');
      t.objectStore(store).put(val, key);
      t.oncomplete = () => res();
      t.onerror = () => rej(t.error);
    });
  },
  async del(store, key) {
    const db = await this.open();
    return new Promise((res) => {
      const t = db.transaction(store, 'readwrite');
      t.objectStore(store).delete(key);
      t.oncomplete = () => res();
    });
  },
  async keys(store) {
    const db = await this.open();
    return new Promise((res, rej) => {
      const r = db.transaction(store).objectStore(store).getAllKeys();
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  },
};

/* ---------------- state ---------------- */
const DEFAULT_STATE = () => ({
  v: 1, xp: 0, units: {}, streak: { count: 0, last: -1 }, daily: { day: -1, xp: 0 }, ach: {}, recent: [],
  settings: { nikud: true, live: true, dailyGoal: 100, ignoreParens: true, ttsRate: 0.85, diff: 1, fontSize: 20, rows: true, cover: false, fsV2: true },
});
let S = DEFAULT_STATE();
let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  S.mt = Date.now();
  saveTimer = setTimeout(() => DB.put('kv', 'state', S).then(() => { const p = sap(); if (p && p.sapSyncMark) p.sapSyncMark('shinun'); }).catch(console.error), 300);
}
/* SAP syncs the progress with the server; these let it read and replace the live copy */
window.sapShinun = {
  get: () => JSON.parse(JSON.stringify(S)),
  set: (s) => {
    const d = DEFAULT_STATE(), c = JSON.parse(JSON.stringify(s));
    S = Object.assign(d, c); S.settings = Object.assign(d.settings, c.settings || {});
    clearTimeout(saveTimer); DB.put('kv', 'state', S).catch(console.error);
  },
  // after a sync: redraw, unless a practice is open (not to disturb typing)
  refresh: () => { if (!/^#\/u\//.test(location.hash)) route(); else if (typeof renderTop === 'function') renderTop(); },
};
async function loadState() {
  const st = await DB.get('kv', 'state').catch(() => null);
  if (st) {
    const d = DEFAULT_STATE();
    S = Object.assign(d, st);
    S.settings = Object.assign(d.settings, st.settings || {});
    // the text used to start at 26px – too big on the iPad; move the old default down once
    if (!S.settings.fsV2) { if (S.settings.fontSize >= 24) S.settings.fontSize = 20; S.settings.fsV2 = true; }
    for (const k of Object.keys(S.units)) if (/^gemara:\d+:\d+:[1-9]/.test(k)) delete S.units[k];
    S.recent = S.recent.map((k) => k.replace(/^(gemara:\d+:\d+):\d+$/, '$1:0')).filter((k, i, a) => a.indexOf(k) === i);
  }
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
}

/* ---------------- levels & XP ---------------- */
const xpForLevel = (L) => 50 * L * (L + 1); // total xp needed to reach level L+1
function levelInfo(xp) {
  let L = 0;
  while (xp >= xpForLevel(L + 1)) L++;
  const base = xpForLevel(L), next = xpForLevel(L + 1);
  return { level: L + 1, rank: RANKS[Math.min(L, RANKS.length - 1)], into: xp - base, need: next - base, pct: (xp - base) / (next - base) };
}
function addXp(amount) {
  amount = Math.round(amount);
  if (amount <= 0) return 0;
  const before = levelInfo(S.xp).level;
  S.xp += amount;
  const d = today();
  if (S.daily.day !== d) S.daily = { day: d, xp: 0 };
  const wasBelow = S.daily.xp < S.settings.dailyGoal;
  S.daily.xp += amount;
  // streak counts days with any practice
  if (S.streak.last !== d) {
    S.streak.count = S.streak.last === d - 1 ? S.streak.count + 1 : 1;
    S.streak.last = d;
  }
  const after = levelInfo(S.xp);
  if (after.level > before) {
    toast(`🎉 עלית לרמה ${after.level}! – ${after.rank}`, true);
    confetti();
  }
  if (wasBelow && S.daily.xp >= S.settings.dailyGoal) toast('🔥 השלמת את היעד היומי!', true);
  save();
  renderTop();
  return amount;
}

/* ---------------- achievements ---------------- */
function countBy(fn) { let n = 0; for (const k in S.units) if (fn(S.units[k], k)) n++; return n; }
const ACH = [
  { id: 'first', ico: '🌱', t: 'צעד ראשון', d: 'תרגול ראשון', ok: () => countBy((u) => u.n > 0) >= 1 },
  { id: 'pass1', ico: '✅', t: 'יודע בעל פה', d: 'עברת יחידה ראשונה (90%+)', ok: () => countBy((u) => u.s > 0) >= 1 },
  { id: 'perfect1', ico: '💯', t: 'מושלם', d: '100% ביחידה', ok: () => countBy((u) => u.b >= 100) >= 1 },
  { id: 'perfect25', ico: '💎', t: 'דיוק של סופר', d: '25 יחידות ב-100%', ok: () => countBy((u) => u.b >= 100) >= 25 },
  { id: 'u10', ico: '📗', t: 'עשר', d: '10 יחידות בעל פה', ok: () => countBy((u) => u.s > 0) >= 10 },
  { id: 'u50', ico: '📘', t: 'חמישים', d: '50 יחידות בעל פה', ok: () => countBy((u) => u.s > 0) >= 50 },
  { id: 'u250', ico: '📙', t: 'מאתיים וחמישים', d: '250 יחידות בעל פה', ok: () => countBy((u) => u.s > 0) >= 250 },
  { id: 'u1000', ico: '🏛️', t: 'אלף', d: '1000 יחידות בעל פה', ok: () => countBy((u) => u.s > 0) >= 1000 },
  { id: 'expert', ico: '🧠', t: 'מומחה', d: 'עברת יחידה ברמת מומחה', ok: () => countBy((u) => u.s >= 4) >= 1 },
  { id: 'expert50', ico: '🦉', t: 'כבור סוד שאינו מאבד טיפה', d: '50 יחידות ברמת מומחה', ok: () => countBy((u) => u.s >= 4) >= 50 },
  { id: 'chapter', ico: '📜', t: 'הדרן עלך', d: 'השלמת פרק / דף / סימן שלם', ok: () => !!S.ach._chapter },
  { id: 'book', ico: '🎓', t: 'סיום!', d: 'השלמת מסכת או חלק שלם', ok: () => !!S.ach._book },
  { id: 'three', ico: '🔺', t: 'חוט המשולש', d: 'תרגלת משנה, גמרא ושולחן ערוך', ok: () => ['mishnah', 'gemara', 'sa'].every((c) => countBy((u, k) => k.startsWith(c + ':')) > 0) },
  { id: 'streak3', ico: '🔥', t: 'שלושה ימים', d: 'רצף של 3 ימים', ok: () => S.streak.count >= 3 },
  { id: 'streak7', ico: '🕯️', t: 'שבוע שלם', d: 'רצף של 7 ימים', ok: () => S.streak.count >= 7 },
  { id: 'streak30', ico: '🌕', t: 'חודש', d: 'רצף של 30 ימים', ok: () => S.streak.count >= 30 },
  { id: 'streak100', ico: '👑', t: 'התמדה', d: 'רצף של 100 ימים', ok: () => S.streak.count >= 100 },
  { id: 'xp1000', ico: '⭐', t: 'אלף נקודות', d: '1,000 נקודות', ok: () => S.xp >= 1000 },
  { id: 'xp10000', ico: '🌟', t: 'רבבה', d: '10,000 נקודות', ok: () => S.xp >= 10000 },
  { id: 'xp100000', ico: '✨', t: 'מאה אלף', d: '100,000 נקודות', ok: () => S.xp >= 100000 },
];
function checkAch() {
  for (const a of ACH) {
    if (!S.ach[a.id] && a.ok()) {
      S.ach[a.id] = Date.now();
      toast(`${a.ico} הישג חדש: ${a.t}`, true);
      addXp(25);
    }
  }
  save();
}

/* ---------------- texts ---------------- */
const memBooks = new Map();
function bookKey(corpus, bi) { return CORPORA[corpus].books[bi].t; }
function sefariaUrl(title) {
  return 'https://www.sefaria.org/api/v3/texts/' + encodeURIComponent(title.replace(/ /g, '_')) + '?version=hebrew';
}
async function fetchBook(title) {
  const res = await fetch(sefariaUrl(title));
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const j = await res.json();
  const v = j.versions && j.versions[0];
  if (!v || !Array.isArray(v.text)) throw new Error('no text');
  const rec = { text: v.text, version: v.versionTitle, at: Date.now() };
  await DB.put('books', title, rec);
  return rec;
}
async function getBook(corpus, bi) {
  const title = bookKey(corpus, bi);
  if (memBooks.has(title)) return memBooks.get(title);
  let rec = await DB.get('books', title).catch(() => null);
  if (!rec) rec = await fetchBook(title);
  memBooks.set(title, rec);
  if (memBooks.size > 3) memBooks.delete(memBooks.keys().next().value);
  return rec;
}
let downloadedSet = new Set();
async function refreshDownloaded() { downloadedSet = new Set(await DB.keys('books').catch(() => [])); }

/* ---------------- labels ---------------- */
function chapLabel(corpus, ci) {
  if (corpus === 'gemara') return `${heNum(Math.floor(ci / 2) + 1)} ${ci % 2 ? 'ע"ב' : 'ע"א'}`;
  return heNum(ci + 1);
}
function chapShort(corpus, ci) {
  if (corpus === 'gemara') return heNum(Math.floor(ci / 2) + 1).replace(/["']/g, '') + (ci % 2 ? ':' : '.');
  return heNum(ci + 1).replace(/["']/g, '');
}
function unitLabel(corpus, bi, ci, si) {
  const b = CORPORA[corpus].books[bi];
  const bn = corpus === 'mishnah' ? b.h : corpus === 'sa' ? b.h.replace('שולחן ערוך, ', 'שו"ע ') : 'מסכת ' + b.h;
  const c = CORPORA[corpus];
  if (corpus === 'gemara') return `${bn} דף ${chapLabel(corpus, ci)}`;
  return `${bn} ${c.chap} ${heNum(ci + 1)} ${c.unit} ${heNum(si + 1)}`;
}
const uid = (corpus, bi, ci, si) => `${corpus}:${bi}:${ci}:${si}`;
function parseUid(id) { const [c, b, ch, s] = id.split(':'); return { corpus: c, bi: +b, ci: +ch, si: +s }; }

/* ---------------- text processing & grading ---------------- */
const ABBR = {
  'ר': 'רבי', 'אר': 'אמר רבי', 'תר': 'תנו רבנן', 'תש': 'תא שמע', 'אל': 'אמר ליה', 'מט': 'מאי טעמא', 'הק': 'הכי קאמר',
  'אעפ': 'אף על פי', 'אעפכ': 'אף על פי כן', 'עפ': 'על פי', 'אאכ': 'אלא אם כן', 'כש': 'כל שכן', 'קו': 'קל וחומר', 'המ': 'הני מילי',
  'ממ': 'מכל מקום', 'יא': 'יש אומרים', 'בה': 'בית הלל', 'בש': 'בית שמאי', 'יוט': 'יום טוב', 'יט': 'יום טוב', 'שץ': 'שליח ציבור',
  'קש': 'קריאת שמע', 'בהכנ': 'בית הכנסת', 'בהכ': 'בית הכנסת', 'תח': 'תלמיד חכם', 'הקבה': 'הקדוש ברוך הוא', 'שנא': 'שנאמר',
  'תל': 'תלמוד לומר', 'רשבג': 'רבן שמעון בן גמליאל', 'וכו': '', 'כו': '', 'וגו': '', 'גו': '', 'ש': 'שם', 'עכ': '',
};
const FINALS = { 'ך': 'כ', 'ם': 'מ', 'ן': 'נ', 'ף': 'פ', 'ץ': 'צ' };
function normWord(w) {
  return stripNikud(w).replace(/[^א-ת]/g, '').replace(/[ךםןףץ]/g, (c) => FINALS[c]);
}
// spelling-variant key: ignore ו/י (כתיב מלא/חסר), א/ה at word end, and plural ־ין/־ים
const variantKey = (n) => (n.length > 2 ? (n.replace(/מ$/, 'נ').replace(/[וי]/g, '').replace(/[אה]$/, '') || n) : n);
/** expand a raw token into grading words (handles abbreviations like ר' / א"ר) */
function gradeWords(raw) {
  const n = normWord(raw);
  if (!n) return [];
  if (/["'׳״]/.test(stripNikud(raw))) {
    if (ABBR[n] !== undefined) return ABBR[n] ? ABBR[n].split(' ').map(normWord) : [];
  }
  return [n];
}
/** Clean Sefaria HTML into { header, body } plain text */
function cleanText(html) {
  let s = String(html || '');
  s = s.replace(/<sup[^>]*>.*?<\/sup>/gi, '').replace(/<i[^>]*class="footnote"[^>]*>.*?<\/i>/gi, '');
  let header = '';
  const m = s.match(/^\s*<b>(.*?)<\/b>\s*<br\s*\/?>/i);
  if (m) { header = m[1]; s = s.slice(m[0].length); }
  const strip = (t) => t.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
  return { header: strip(header), body: strip(s) };
}
/** Build display tokens + grading words for a unit's source text */
function buildSource(html) {
  let header, body, segStarts = null;
  if (Array.isArray(html)) {
    const parts = html.map(cleanText);
    header = parts[0] ? parts[0].header : '';
    body = parts.map((p) => p.body).join(' ');
    // token index where each segment starts; big: the segment opens a section (bold מתני׳ / גמ׳ / new topic)
    segStarts = []; let at = 0;
    parts.forEach((p, i) => {
      const n = p.body.replace(/־/g, '־ ').split(/\s+/).filter(Boolean).length;
      if (n) segStarts.push({ at, big: /^\s*<big>/i.test(String(html[i] || '')) });
      at += n;
    });
  } else ({ header, body } = cleanText(html));
  const rawTokens = body.replace(/־/g, '־ ').split(/\s+/).filter(Boolean);
  const disp = []; const words = [];
  let depth = 0;
  for (const t of rawTokens) {
    const opens = (t.match(/[([]/g) || []).length, closes = (t.match(/[)\]]/g) || []).length;
    const inParen = depth > 0 || opens > 0;
    depth = Math.max(0, depth + opens - closes);
    const d = { raw: t, paren: inParen, w: [] };
    if (!(inParen && S.settings.ignoreParens)) {
      for (const g of gradeWords(t)) { d.w.push(words.length); words.push({ n: g, v: variantKey(g), d: disp.length }); }
    }
    disp.push(d);
  }
  return { header, disp, words, segStarts };
}
/* ---------------- mishnah rows (line structure from Wikisource "משנה מנוקדת") ----------------
 * The words stay Sefaria's (grading is unchanged). Wikisource's vocalized chapter page
 * ("משנה ברכות א ניקוד") only supplies where each line starts and how deep it is indented
 * (leading ":" in the wikitext); those breaks are matched onto Sefaria's words. */
const heBare = (n) => heNum(n).replace(/["']/g, '');
function wsChapterTitle(bi, ci) {
  return `${CORPORA.mishnah.books[bi].h} ${heBare(ci + 1)} ניקוד`;
}
function wsClean(s) {
  let t = s.replace(/<ref[^>]*\/>/gi, '').replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, '');
  for (let i = 0; i < 5 && /\{\{[^{}]*\}\}/.test(t); i++) t = t.replace(/\{\{[^{}]*\}\}/g, '');
  t = t.replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1').replace(/'{2,}/g, '').replace(/<[^>]*>/g, '');
  return t.replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
}
/** wikitext of a chapter page → { "<mishnah index>": [[depth, text], ...] } */
function wsParse(wt) {
  const secs = {};
  const re = /<קטע התחלה\s*=\s*"?([^"\/>]+?)"?\s*\/>([\s\S]*?)<קטע סוף\s*=\s*"?\1"?\s*\/>/g;
  let m;
  while ((m = re.exec(wt))) {
    const lab = m[1].trim();
    let idx = -1;
    for (let i = 1; i <= 60; i++) if (heBare(i) === lab) { idx = i - 1; break; }
    if (idx < 0) continue;
    const lines = [];
    for (const raw of m[2].split('\n')) {
      const mm = raw.match(/^\s*([:*#]*)(.*)$/);
      const txt = wsClean(mm[2]);
      if (txt) lines.push([mm[1].length, txt]);
    }
    if (lines.length) secs[idx] = lines;
  }
  return secs;
}
const rowsMem = new Map();
async function cachedRows(bi, ci) {
  const k = `ws:${bi}:${ci}`;
  if (rowsMem.has(k)) return rowsMem.get(k);
  const r = await DB.get('kv', k).catch(() => null);
  if (r) rowsMem.set(k, r);
  return r || null;
}
async function fetchRows(bi, ci) {
  const k = `ws:${bi}:${ci}`;
  const url = 'https://he.wikisource.org/w/api.php?action=parse&format=json&formatversion=2&prop=wikitext&redirects=1&origin=*&page='
    + encodeURIComponent(wsChapterTitle(bi, ci));
  const res = await fetch(url);
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const j = await res.json();
  // a page that doesn't exist is remembered (as empty) so we don't ask again; the text then gets punctuation rows
  const rec = { at: Date.now(), secs: j.parse && j.parse.wikitext ? wsParse(j.parse.wikitext) : {} };
  if (!j.parse && !(j.error && j.error.code === 'missingtitle')) throw new Error('bad reply');
  await DB.put('kv', k, rec).catch(() => {});
  rowsMem.set(k, rec);
  return rec;
}
const rowKey = (raw) => variantKey(normWord(raw));
/** Mark disp tokens that start a row: d.row = indent depth. lines: [[depth, text], ...] or null (punctuation fallback). */
function applyRows(src, lines) {
  const disp = src.disp;
  disp.forEach((d) => { delete d.row; });
  if (!disp.length) return;
  if (!lines || !lines.length) {
    // fallback: a new row after each sentence-ending mark
    disp[0].row = 0;
    for (let i = 0; i < disp.length - 1; i++) if (/[.:;?!]["”׳']?$/.test(stripNikud(disp[i].raw))) disp[i + 1].row = 0;
    src.rowsFrom = 'punct';
    return;
  }
  // wiki words, each tagged with its line
  const ww = [];
  lines.forEach(([dep, txt], li) => txt.replace(/־/g, '־ ').split(/\s+/).forEach((t, k) => {
    const key = rowKey(t);
    if (key) ww.push({ key, li, k });
  }));
  const a = disp.map((d) => rowKey(d.raw));
  // LCS between Sefaria's tokens and the wiki words
  const n = a.length, m = ww.length, W = m + 1;
  const L = new Uint16Array((n + 1) * W);
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
    L[i * W + j] = a[i] && a[i] === ww[j].key ? L[(i + 1) * W + j + 1] + 1 : Math.max(L[(i + 1) * W + j], L[i * W + j + 1]);
  }
  const match = new Map(); // wiki word index → disp index
  for (let i = 0, j = 0; i < n && j < m;) {
    if (a[i] && a[i] === ww[j].key) { match.set(j, i); i++; j++; }
    else if (L[(i + 1) * W + j] >= L[i * W + j + 1]) i++; else j++;
  }
  const matchedDisp = new Set(match.values());
  disp[0].row = lines[0][0];
  let last = 0;
  lines.forEach(([dep], li) => {
    if (li === 0) return;
    const first = ww.findIndex((w, j) => w.li === li && match.has(j));
    if (first < 0) return;
    let at = match.get(first);
    // pull back over this line's leading words that didn't match exactly
    for (let back = ww[first].k; back > 0 && at - 1 > last && !matchedDisp.has(at - 1); back--) at--;
    if (at > last) { disp[at].row = dep; last = at; }
  });
  src.rowsFrom = 'ws';
}
/** Gemara rows: each Sefaria segment (a question, an answer, a statement) is a row; a new section gets space above it */
function gemaraRows(src) {
  src.disp.forEach((d) => { delete d.row; delete d.gap; });
  if (!src.segStarts || !src.disp.length) return applyRows(src, null);
  src.segStarts.forEach(({ at, big }, i) => { const d = src.disp[at]; if (!d) return; d.row = 0; if (big && i > 0) d.gap = true; });
  src.rowsFrom = 'seg';
}
/** Wrap token html into rows when the source has them and rows are on */
function rowsHtml(src, parts) {
  if (!S.settings.rows || !src.disp.some((d) => d.row !== undefined)) return parts.join(' ');
  let out = '', cur = null;
  src.disp.forEach((d, i) => {
    if (d.row !== undefined || cur === null) {
      if (cur !== null) out += cur.join(' ') + '</div>';
      out += `<div class="ln${d.gap ? ' gap' : ''}" style="--ind:${d.row || 0}">`;
      cur = [];
    }
    if (parts[i]) cur.push(parts[i]);
  });
  return out + (cur ? cur.join(' ') + '</div>' : '');
}
/** Give a mishnah practice source its rows: cached Wikisource layout now, otherwise punctuation rows and fetch in the background */
async function attachRows(p) {
  if (p.corpus === 'gemara') { gemaraRows(p.src); return; }
  if (p.corpus !== 'mishnah') return;
  const rec = await cachedRows(p.bi, p.ci);
  if (rec) { applyRows(p.src, rec.secs[p.si] || null); return; }
  applyRows(p.src, null);
  if (!navigator.onLine) return;
  fetchRows(p.bi, p.ci).then((r) => {
    if (P !== p) return;
    applyRows(p.src, r.secs[p.si] || null);
    if (P.mode === 'write') updateLive(); else renderPractice();
  }).catch(() => {});
}
function userWords(text) {
  const toks = text.replace(/־/g, ' ').split(/\s+/).filter(Boolean);
  const out = [];
  toks.forEach((t, ti) => { for (const g of gradeWords(t)) out.push({ n: g, v: variantKey(g), t: ti, raw: t }); });
  return { toks, words: out };
}
function lev1(a, b) {
  // true if edit distance <= 1
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, e = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++e > 1) return false;
    if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
  }
  return e + (a.length - i) + (b.length - j) <= 1;
}
function weight(s, u) {
  if (s.n === u.n || (s.v === u.v && s.v.length >= 2)) return 2;
  if (s.n.length >= 4 && u.n.length >= 4 && lev1(s.n, u.n)) return 1;
  return 0;
}
/** Weighted longest-common-subsequence alignment between source words and user words. */
function align(src, usr) {
  const n = src.length, m = usr.length, W = m + 1;
  const dp = new Uint32Array((n + 1) * (m + 1));
  for (let i = 1; i <= n; i++) {
    const si = src[i - 1];
    for (let j = 1; j <= m; j++) {
      let best = dp[(i - 1) * W + j];
      const left = dp[i * W + j - 1];
      if (left > best) best = left;
      const w = weight(si, usr[j - 1]);
      if (w) { const d = dp[(i - 1) * W + j - 1] + w; if (d > best) best = d; }
      dp[i * W + j] = best;
    }
  }
  const sStat = new Array(n).fill(null), uStat = new Array(m).fill('bad');
  let i = n, j = m;
  // Walk back from the end; skipping source words first pushes matches to the
  // earliest possible place in the source (so repeated phrases match in order).
  while (i > 0 && j > 0) {
    const cur = dp[i * W + j];
    if (cur === dp[(i - 1) * W + j]) { i--; continue; }
    const w = weight(src[i - 1], usr[j - 1]);
    if (w && cur === dp[(i - 1) * W + j - 1] + w) {
      sStat[i - 1] = uStat[j - 1] = w === 2 ? 'ok' : 'near'; i--; j--;
    } else j--;
  }
  return { sStat, uStat };
}

/* ---------------- UI basics ---------------- */
const app = () => $('#app');
function toast(msg, gold) {
  const t = document.createElement('div');
  t.className = 'toast' + (gold ? ' gold' : '');
  t.textContent = msg;
  $('#toasts').appendChild(t);
  setTimeout(() => t.remove(), 3800);
}
function confetti() {
  const colors = ['#c9973f', '#1f8a4c', '#1f2a44', '#e2b45a', '#c0392b', '#5fa8d3'];
  for (let i = 0; i < 70; i++) {
    const c = document.createElement('div');
    c.className = 'confetti';
    c.style.left = Math.random() * 100 + 'vw';
    c.style.background = colors[i % colors.length];
    c.style.animationDuration = 1.8 + Math.random() * 1.8 + 's';
    c.style.animationDelay = Math.random() * 0.5 + 's';
    document.body.appendChild(c);
    setTimeout(() => c.remove(), 4500);
  }
}
function modal(html) {
  const m = $('#modal');
  m.innerHTML = `<div class="sheet">${html}</div>`;
  m.classList.remove('hidden');
  m.onclick = (e) => { if (e.target === m) closeModal(); };
}
function closeModal() { $('#modal').classList.add('hidden'); $('#modal').innerHTML = ''; }
function renderTop() {
  const li = levelInfo(S.xp);
  const d = today();
  const streakAlive = S.streak.last >= d - 1 ? S.streak.count : 0;
  $('#topStats').innerHTML = `<span class="pill">🔥 ${streakAlive}</span><span class="pill">⭐ ${S.xp.toLocaleString()}</span><span class="pill">רמה ${li.level}</span>`;
}
function ring(pct, label) {
  const r = 36, c = 2 * Math.PI * r, p = Math.min(1, pct);
  return `<svg class="ring" viewBox="0 0 86 86"><circle cx="43" cy="43" r="${r}" fill="none" stroke="var(--line)" stroke-width="9"/>
  <circle cx="43" cy="43" r="${r}" fill="none" stroke="${p >= 1 ? 'var(--ok)' : 'var(--gold)'}" stroke-width="9" stroke-linecap="round"
   stroke-dasharray="${c}" stroke-dashoffset="${c * (1 - p)}" transform="rotate(-90 43 43)"/>
  <text x="43" y="48" text-anchor="middle" font-size="15" font-weight="700" fill="currentColor">${label}</text></svg>`;
}

/* ---------------- progress aggregation ---------------- */
/** number of practice units in a chapter (a whole Gemara amud is a single unit) */
function unitsIn(corpus, bi, ci) { const len = CORPORA[corpus].books[bi].c[ci] || 0; return corpus === 'gemara' ? (len ? 1 : 0) : len; }
function bookTotals(corpus, bi) { return CORPORA[corpus].books[bi].c.reduce((a, _, ci) => a + unitsIn(corpus, bi, ci), 0); }
function progressIndex() {
  // { 'corpus:bi': passedCount, 'corpus:bi:ci': passedCount }
  const idx = {};
  for (const k in S.units) {
    if (!(S.units[k].s > 0)) continue;
    const { corpus, bi, ci } = parseUid(k);
    const a = corpus + ':' + bi, b = a + ':' + ci;
    idx[a] = (idx[a] || 0) + 1; idx[b] = (idx[b] || 0) + 1;
  }
  return idx;
}
function dueList() {
  const d = today();
  return Object.keys(S.units).filter((k) => S.units[k].n > 0 && S.units[k].due <= d)
    .sort((a, b) => S.units[a].due - S.units[b].due);
}

/* ---------------- views ---------------- */
function viewHome() {
  const li = levelInfo(S.xp);
  const d = today();
  const dailyXp = S.daily.day === d ? S.daily.xp : 0;
  const streakAlive = S.streak.last >= d - 1 ? S.streak.count : 0;
  const passed = countBy((u) => u.s > 0);
  const perfect = countBy((u) => u.b >= 100);
  const due = dueList();
  const recent = S.recent.slice(0, 6);
  const achCount = ACH.filter((a) => S.ach[a.id]).length;
  let cont = '';
  if (recent.length) {
    const p = parseUid(recent[0]);
    cont = `<a class="btn gold" href="#/u/${recent[0].replace(/:/g, '/')}">▶ המשך: ${esc(unitLabel(p.corpus, p.bi, p.ci, p.si))}</a>`;
  }
  app().innerHTML = `
  <div class="card hero">
    <div class="level-badge"><div><b>${li.level}</b><small>רמה</small></div></div>
    <div style="flex:1;min-width:200px">
      <div style="font-size:21px;font-weight:800">${esc(li.rank)}</div>
      <div class="muted small" style="margin:4px 0 8px">${li.into.toLocaleString()} / ${li.need.toLocaleString()} נקודות לרמה הבאה</div>
      <div class="bar"><i style="width:${li.pct * 100}%"></i></div>
    </div>
    ${ring(dailyXp / S.settings.dailyGoal, `${dailyXp}/${S.settings.dailyGoal}`)}
  </div>
  <div class="stat-row">
    <div class="stat"><b>🔥 ${streakAlive}</b><span>ימי רצף</span></div>
    <div class="stat"><b>⭐ ${S.xp.toLocaleString()}</b><span>נקודות</span></div>
    <div class="stat"><b>✅ ${passed}</b><span>יחידות בעל פה</span></div>
    <div class="stat"><b>💯 ${perfect}</b><span>מושלמות</span></div>
  </div>
  <div class="btn-row" style="margin-top:16px">
    ${cont}
    <a class="btn" href="#/review">🔁 חזרות להיום (${due.length})</a>
  </div>
  <h2>ללמוד</h2>
  <div class="grid two">
    ${['mishnah', 'gemara', 'sa'].map((c) => `<a class="card" href="#/lib/${c}" style="display:flex;gap:14px;align-items:center">
      <span style="font-size:34px">${c === 'mishnah' ? '📜' : c === 'gemara' ? '📚' : '⚖️'}</span>
      <div><div style="font-size:20px;font-weight:800">${CORPORA[c].name}</div>
      <div class="muted small">${CORPORA[c].books.length} ${c === 'sa' ? 'חלקים' : 'מסכתות'} · ${countBy((u, k) => k.startsWith(c + ':') && u.s > 0)} יחידות בעל פה</div></div></a>`).join('')}
  </div>
  ${recent.length ? `<h2>תרגלת לאחרונה</h2><div class="card" style="padding:0">${recent.map((k) => {
    const p = parseUid(k), u = S.units[k] || {};
    return `<a class="list-item" href="#/u/${k.replace(/:/g, '/')}"><div class="grow"><div class="title">${esc(unitLabel(p.corpus, p.bi, p.ci, p.si))}</div>
    <div class="muted small">ציון הכי טוב: ${u.b || 0}%</div></div>${starsHtml(u.s || 0)}</a>`;
  }).join('')}</div>` : `<div class="notice" style="margin-top:16px">👋 ברוך הבא! בחר משנה, דף גמרא או סעיף בשולחן ערוך, קרא אותו, ואז כתוב אותו בעל פה. כל מילה שתכתוב נכון תסומן בירוק מיד.</div>`}
  <h2>הישגים <span class="muted small">(${achCount}/${ACH.length})</span> <a class="small" style="color:var(--gold)" href="#/ach">הצג הכל ←</a></h2>
  <div class="btn-row">${ACH.filter((a) => S.ach[a.id]).slice(-8).map((a) => `<span title="${esc(a.t)}" style="font-size:28px">${a.ico}</span>`).join('') || '<span class="muted small">עדיין אין – בוא נתחיל!</span>'}</div>`;
}

function viewAch() {
  app().innerHTML = `<h1>הישגים</h1><div class="grid two">${ACH.map((a) => `
    <div class="ach ${S.ach[a.id] ? '' : 'locked'}"><div class="ico">${a.ico}</div><div><b>${esc(a.t)}</b><div class="muted small">${esc(a.d)}</div>
    ${S.ach[a.id] ? `<div class="small" style="color:var(--ok)">הושג ${new Date(S.ach[a.id]).toLocaleDateString('he-IL')}</div>` : ''}</div></div>`).join('')}</div>`;
}

let libSeder = {};
async function viewLib(corpus) {
  await refreshDownloaded();
  const C = CORPORA[corpus];
  const idx = progressIndex();
  const groups = {};
  C.books.forEach((b, i) => { (groups[b.s] = groups[b.s] || []).push(i); });
  const sections = Object.keys(groups);
  const cur = libSeder[corpus] && groups[libSeder[corpus]] ? libSeder[corpus] : sections[0];
  const segHtml = sections.length > 1 ? `<div class="seg" style="margin-bottom:14px">${sections.map((s) =>
    `<button class="${s === cur ? 'on' : ''}" data-sec="${esc(s)}">${esc(CAT.sederHe[s] || s)}</button>`).join('')}</div>` : '';
  const books = sections.length > 1 ? groups[cur] : C.books.map((_, i) => i);
  app().innerHTML = `<h1>${C.name}</h1>${segHtml}
  <div class="grid books">${books.map((bi) => {
    const b = C.books[bi], tot = bookTotals(corpus, bi), done = idx[corpus + ':' + bi] || 0;
    const dl = downloadedSet.has(b.t);
    return `<a class="book" href="#/book/${corpus}/${bi}"><span class="dl" title="${dl ? 'זמין אופליין' : 'לא הורד עדיין'}">${dl ? '📥' : '☁️'}</span>
      <div class="name">${esc(corpus === 'mishnah' ? b.h.replace('משנה ', '') : corpus === 'sa' ? b.h.replace('שולחן ערוך, ', '') : b.h)}</div>
      <div class="bar green"><i style="width:${(done / tot) * 100}%"></i></div>
      <div class="meta"><span>${done}/${tot}</span><span>${b.c.filter((x) => x > 0).length} ${C.chap === 'דף' ? 'עמודים' : C.chap === 'פרק' ? 'פרקים' : 'סימנים'}</span></div></a>`;
  }).join('')}</div>`;
  app().querySelectorAll('[data-sec]').forEach((b) => b.onclick = () => { libSeder[corpus] = b.dataset.sec; viewLib(corpus); });
}

async function viewBook(corpus, bi) {
  await refreshDownloaded();
  const C = CORPORA[corpus], b = C.books[bi];
  const idx = progressIndex();
  const tot = bookTotals(corpus, bi), done = idx[corpus + ':' + bi] || 0;
  const dl = downloadedSet.has(b.t);
  app().innerHTML = `<div class="practice-head"><h1>${esc(b.h)}</h1>
    ${dl ? '<span class="muted small">📥 זמין אופליין</span>' : `<button class="btn small ghost" id="dlBtn">📥 הורד לשימוש אופליין</button>`}</div>
  <div class="bar green" style="margin-bottom:6px"><i style="width:${(done / tot) * 100}%"></i></div>
  <div class="muted small" style="margin-bottom:14px">${done} מתוך ${tot} ${C.unit === 'משנה' ? 'משניות' : C.unit === 'סעיף' ? 'סעיפים' : 'עמודים'} בעל פה</div>
  <div class="grid chapters">${b.c.map((len, ci) => {
    if (!len) return '';
    if (corpus === 'gemara') {
      const u = S.units[uid(corpus, bi, ci, 0)];
      return `<a class="chap ${u && u.s > 0 ? 'done' : ''}" href="#/u/${corpus}/${bi}/${ci}/0"><span class="fill" style="height:${u && u.s > 0 ? 100 : 0}%"></span>
      <span>${chapShort(corpus, ci)}</span><small>${u && u.b ? u.b + '%' : '&nbsp;'}</small>${u && u.s ? `<small class="stars">${'★'.repeat(u.s)}</small>` : ''}</a>`;
    }
    const d = idx[corpus + ':' + bi + ':' + ci] || 0;
    return `<a class="chap ${d >= len ? 'done' : ''}" href="#/ch/${corpus}/${bi}/${ci}"><span class="fill" style="height:${(d / len) * 100}%"></span>
      <span>${chapShort(corpus, ci)}</span><small>${d}/${len}</small></a>`;
  }).join('')}</div>`;
  const btn = $('#dlBtn');
  if (btn) btn.onclick = async () => {
    btn.disabled = true; btn.textContent = 'מוריד…';
    try { await getBook(corpus, bi); await refreshDownloaded(); toast('✔ הורד – זמין גם בלי אינטרנט'); viewBook(corpus, bi); }
    catch (e) { btn.disabled = false; btn.textContent = '📥 הורד לשימוש אופליין'; toast('שגיאה בהורדה – בדוק חיבור לאינטרנט'); }
  };
}

async function viewChapter(corpus, bi, ci) {
  if (corpus === 'gemara') { location.replace(`#/u/gemara/${bi}/${ci}/0`); return; }
  const C = CORPORA[corpus], b = C.books[bi];
  app().innerHTML = `<div class="spinner"></div><p class="muted" style="text-align:center">טוען את הטקסט…</p>`;
  let book;
  try { book = await getBook(corpus, bi); await refreshDownloaded(); } catch (e) { return showLoadError(); }
  const segs = book.text[ci] || [];
  const d = today();
  const title = corpus === 'gemara' ? `${b.h} דף ${chapLabel(corpus, ci)}` : `${b.h} – ${C.chap} ${chapLabel(corpus, ci)}`;
  const lastCh = b.c.length - 1;
  let prev = ci - 1; while (prev >= 0 && !b.c[prev]) prev--;
  let next = ci + 1; while (next <= lastCh && !b.c[next]) next++;
  const hdr = segs.length ? cleanText(segs[0]).header : '';
  app().innerHTML = `<div class="practice-head">
    ${prev >= 0 ? `<a class="btn small ghost" href="#/ch/${corpus}/${bi}/${prev}">→</a>` : ''}
    <h1>${esc(title)}</h1>
    ${next <= lastCh ? `<a class="btn small ghost" href="#/ch/${corpus}/${bi}/${next}">←</a>` : ''}</div>
    ${hdr ? `<p class="muted">${esc(hdr)}</p>` : ''}
  <div class="grid units">${segs.map((s, si) => {
    const u = S.units[uid(corpus, bi, ci, si)];
    const snip = stripNikud(cleanText(s).body).slice(0, 60);
    return `<a class="unit ${u && u.n && u.due <= d ? 'due' : ''}" href="#/u/${corpus}/${bi}/${ci}/${si}">
      <div class="ttl">${C.unit} ${heNum(si + 1)} ${u && u.b ? `<span class="muted small">· ${u.b}%</span>` : ''}</div>
      <div class="snip">${esc(snip)}</div>${starsHtml(u ? u.s : 0)}</a>`;
  }).join('')}</div>`;
}
function showLoadError() {
  app().innerHTML = `<div class="card" style="text-align:center"><div style="font-size:40px">📡</div>
  <h2>לא ניתן לטעון את הטקסט</h2><p class="muted">הטקסט הזה עוד לא הורד למכשיר ואין חיבור לאינטרנט.<br>התחבר לאינטרנט פעם אחת, והוא יישמר לשימוש אופליין.</p>
  <button class="btn" onclick="route()">נסה שוב</button></div>`;
}

function viewReview() {
  const due = dueList();
  const all = Object.keys(S.units).filter((k) => S.units[k].n > 0);
  const d = today();
  app().innerHTML = `<h1>חזרה מרווחת</h1>
  <p class="muted">כל יחידה שתרגלת חוזרת אליך במרווחים הולכים וגדלים (יום, יומיים, 4, 8, 16 ימים…) – כך הלימוד נשאר בזיכרון לאורך זמן.</p>
  ${due.length ? `<a class="btn gold" href="#/u/${due[0].replace(/:/g, '/')}?q=review">▶ התחל חזרה (${due.length})</a>` : '<div class="notice">🎉 אין חזרות להיום! אפשר ללמוד משהו חדש.</div>'}
  <h2>לחזרה היום</h2>
  <div class="card" style="padding:0">${due.slice(0, 100).map((k) => rowFor(k)).join('') || '<div class="list-item muted">—</div>'}</div>
  <h2>בקרוב</h2>
  <div class="card" style="padding:0">${all.filter((k) => S.units[k].due > d).sort((a, b) => S.units[a].due - S.units[b].due).slice(0, 30)
    .map((k) => rowFor(k, `בעוד ${S.units[k].due - d} ימים`)).join('') || '<div class="list-item muted">—</div>'}</div>`;
}
function rowFor(k, extra) {
  const p = parseUid(k), u = S.units[k];
  return `<a class="list-item" href="#/u/${k.replace(/:/g, '/')}?q=review"><div class="grow"><div class="title">${esc(unitLabel(p.corpus, p.bi, p.ci, p.si))}</div>
  <div class="muted small">${extra || 'ציון הכי טוב: ' + (u.b || 0) + '%'}</div></div>${starsHtml(u.s || 0)}</a>`;
}

/* ---------------- practice ---------------- */
let P = null; // current practice session
async function viewUnit(corpus, bi, ci, si, query) {
  app().innerHTML = `<div class="spinner"></div>`;
  let book;
  try { book = await getBook(corpus, bi); refreshDownloaded(); } catch (e) { return showLoadError(); }
  const segs = book.text[ci] || [];
  if (corpus === 'gemara' && si !== 0) { location.replace(`#/u/gemara/${bi}/${ci}/0`); return; }
  if (si >= segs.length) { location.hash = `#/book/${corpus}/${bi}`; return; }
  const id = uid(corpus, bi, ci, si);
  const src = buildSource(corpus === 'gemara' ? segs : segs[si]);
  const u = S.units[id];
  const defMode = !u || !u.n ? 'learn' : 'write';
  P = { corpus, bi, ci, si, id, src, mode: P && P.id === id ? P.mode : defMode, review: query.q === 'review',
    hinted: new Set(), revealed: false, startedAt: Date.now(), lastOk: 0, text: '' };
  await attachRows(P);
  // remember recent
  S.recent = [id, ...S.recent.filter((k) => k !== id)].slice(0, 12);
  save();
  renderPractice();
}
function navTargets() {
  const { corpus, bi, ci, si } = P;
  const b = CORPORA[corpus].books[bi];
  let prev = null, next = null;
  if (si > 0) prev = [ci, si - 1];
  else { let c = ci - 1; while (c >= 0 && !b.c[c]) c--; if (c >= 0) prev = [c, unitsIn(corpus, bi, c) - 1]; }
  if (si < unitsIn(corpus, bi, ci) - 1) next = [ci, si + 1];
  else { let c = ci + 1; while (c < b.c.length && !b.c[c]) c++; if (c < b.c.length) next = [c, 0]; }
  const h = (t) => t && `#/u/${corpus}/${bi}/${t[0]}/${t[1]}`;
  if (P.review) {
    const due = dueList().filter((k) => k !== P.id);
    return { prev: h(prev), next: due.length ? `#/u/${due[0].replace(/:/g, '/')}?q=review` : '#/review', nextLabel: due.length ? `החזרה הבאה (${due.length})` : 'סיום חזרה' };
  }
  return { prev: h(prev), next: h(next), nextLabel: 'הבא' };
}
function displayText(src, opts = {}) {
  const nik = S.settings.nikud;
  const body = src.disp.map((d, i) => {
    let t = esc(nik ? d.raw : stripNikud(d.raw));
    let cls = d.paren ? 'paren' : '';
    if (opts.status) {
      const st = opts.status(d, i);
      if (st) cls += ' w ' + st;
    }
    return cls ? `<span class="${cls.trim()}">${t}</span>` : t;
  });
  return (src.header ? `<span class="hdr">${esc(src.header)}</span>` : '') + rowsHtml(src, body);
}
function renderPractice() {
  const { corpus, bi, ci, si, id, src } = P;
  const u = S.units[id] || {};
  const nav = navTargets();
  const fs = S.settings.fontSize;
  const tabs = [['learn', '📖 לימוד'], ['write', '✍️ כתיבה בעל פה'], ['oral', '🗣️ דקלום']];
  app().innerHTML = `
  <div class="practice-head">
    <h1>${esc(unitLabel(corpus, bi, ci, si))}</h1>${starsHtml(u.s || 0)}
  </div>
  <div class="btn-row" style="justify-content:space-between;margin-bottom:12px">
    <div class="seg" id="modeSeg">${tabs.map(([m, l]) => `<button data-mode="${m}" class="${P.mode === m ? 'on' : ''}">${l}</button>`).join('')}</div>
    <div class="btn-row">
      ${corpus === 'sa' && sap() ? `<button class="btn small ghost" id="toStudy" title="הסימן הזה במסך הלימוד של SAP: הטור, הבית יוסף והמפרשים לכל סעיף">📖 טור, ב"י ומפרשים</button>` : ''}
      ${P.mode === 'learn' ? `<button class="btn small ${S.settings.cover ? '' : 'ghost'} coverToggle" aria-pressed="${!!S.settings.cover}" title="מלבן כהה שמכסה את הטקסט – גוררים אותו עם האצבע">⬛ ${S.settings.cover ? 'הסר כיסוי' : 'כיסוי'}</button>` : ''}
      ${nav.prev ? `<a class="btn small ghost" href="${nav.prev}">→ הקודם</a>` : ''}
      ${nav.next ? `<a class="btn small ghost" href="${nav.next}">${nav.nextLabel} ←</a>` : ''}
    </div>
  </div>
  <div id="pbody"></div>`;
  const ts = $('#toStudy');
  if (ts) ts.onclick = () => { stopAudio(); sap().go('study', { key: `P-${bi + 1}_S-${ci + 1}` }); };
  app().querySelectorAll('[data-mode]').forEach((b) => b.onclick = () => { stopAudio(); P.mode = b.dataset.mode; renderPractice(); });
  const body = $('#pbody');
  if (P.mode === 'learn') {
    const cov = S.settings.cover;
    body.innerHTML = `<div class="cover-wrap" id="coverWrap"><div class="text-view" style="font-size:${fs}px">${displayText(src)}</div>${cov ? `<div class="cover" id="cover"></div><div class="cover-grip" id="coverGrip" title="גרור למעלה ולמטה"><span></span></div><div class="cover-side" id="coverR"><span></span></div><div class="cover-side" id="coverL"><span></span></div>` : ''}</div>
    <div class="toolbar">
      ${'speechSynthesis' in window ? '<button class="btn" id="ttsBtn">🔊 השמע</button>' : ''}
      <button class="btn ghost small" id="nikBtn">${S.settings.nikud ? 'הסתר ניקוד' : 'הצג ניקוד'}</button>
      ${P.corpus !== 'sa' ? `<button class="btn ghost small" id="rowsBtn" title="${P.src.rowsFrom === 'ws' ? 'חלוקה לשורות לפי &quot;משנה מנוקדת&quot; בוויקיטקסט' : P.src.rowsFrom === 'seg' ? 'שורה לכל קטע (שאלה, תשובה, מימרא) לפי ספריא' : 'חלוקה לשורות לפי סימני הפיסוק'}">${S.settings.rows ? '¶ טקסט רציף' : '☰ שורות'}</button>` : ''}
      <button class="btn ghost small" id="fsMinus">א-</button><button class="btn ghost small" id="fsPlus">א+</button>
      <button class="btn small ${cov ? '' : 'ghost'} coverToggle" id="coverBtn" aria-pressed="${cov}" title="מלבן כהה שמכסה את הטקסט – גוררים אותו עם האצבע">⬛ ${cov ? 'הסר כיסוי' : 'כיסוי'}</button>
      <span style="flex:1"></span>
      <button class="btn gold" id="goWrite">✍️ עכשיו בעל פה</button>
    </div>
    <p class="muted small">טיפ: קרא את הטקסט כמה פעמים בקול, נסה לומר אותו בלי להסתכל, ואז עבור לכתיבה בעל פה.</p>`;
    $('#nikBtn').onclick = () => { S.settings.nikud = !S.settings.nikud; save(); renderPractice(); };
    const rb = $('#rowsBtn'); if (rb) rb.onclick = () => { S.settings.rows = !S.settings.rows; save(); renderPractice(); };
    $('#fsMinus').onclick = () => { S.settings.fontSize = Math.max(16, fs - 2); save(); renderPractice(); };
    $('#fsPlus').onclick = () => { S.settings.fontSize = Math.min(44, fs + 2); save(); renderPractice(); };
    app().querySelectorAll('.coverToggle').forEach((b) => b.onclick = () => { S.settings.cover = !S.settings.cover; save(); renderPractice(); });
    setupCover();
    $('#goWrite').onclick = () => {
      if (!P.learnedXp) { P.learnedXp = true; addXp(2); }
      P.mode = 'write'; renderPractice();
    };
    const tb = $('#ttsBtn'); if (tb) tb.onclick = () => speak(src, tb);
  } else if (P.mode === 'write') {
    renderWrite(body);
  } else {
    renderOral(body);
  }
}

/* ----- learn mode: the cover (a dark rectangle dragged with the finger) -----
 * It covers from the finger down to the end of the text: it starts covering everything,
 * dragging down reveals line by line, dragging up covers again. */
function setupCover() {
  const wrap = $('#coverWrap'), cv = $('#cover'), grip = $('#coverGrip');
  if (!cv) return;
  let y = 0;
  const set = (v) => {
    y = Math.max(0, Math.min(wrap.clientHeight, v));
    cv.style.top = y + 'px'; cv.style.height = (wrap.clientHeight - y) + 'px';
    grip.style.top = y + 'px';
    for (const sd of sides) sd.firstChild.style.top = y + 'px';
  };
  // the empty margins beside the text drag the cover too
  const sides = [$('#coverR'), $('#coverL')];
  const fitSides = () => {
    if (!wrap.isConnected) { window.removeEventListener('resize', fitSides); return; }
    const r = wrap.getBoundingClientRect(), vw = document.documentElement.clientWidth;
    const right = Math.max(0, vw - r.right - 2), left = Math.max(0, r.left - 2);
    sides[0].style.cssText = `right:${-right}px;width:${right}px`;
    sides[1].style.cssText = `left:${-left}px;width:${left}px`;
    sides[0].hidden = right < 24; sides[1].hidden = left < 24;   // a phone has no margins: drag the cover itself
  };
  fitSides();
  window.addEventListener('resize', fitSides);
  set(0);
  let drag = null;
  const scroller = document.scrollingElement || document.documentElement;
  const toY = (clientY) => clientY - wrap.getBoundingClientRect().top;
  const tick = () => {
    if (!drag) return;
    // finger near the top/bottom of the screen: scroll so the cover can keep going
    const edge = 70, H = window.innerHeight;
    const dy = drag.cy > H - edge ? Math.ceil((drag.cy - (H - edge)) / 4) : drag.cy < edge ? -Math.ceil((edge - drag.cy) / 4) : 0;
    if (dy) { scroller.scrollTop += dy; set(toY(drag.cy)); }
    drag.raf = requestAnimationFrame(tick);
  };
  const down = (e) => {
    e.preventDefault();
    drag = { id: e.pointerId, cy: e.clientY };
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch (_) {}
    set(toY(e.clientY));
    drag.raf = requestAnimationFrame(tick);
  };
  const move = (e) => { if (!drag || e.pointerId !== drag.id) return; drag.cy = e.clientY; set(toY(e.clientY)); };
  // the edge settles between two lines, never through the middle of one
  const gaps = () => {
    const r = document.createRange(); r.selectNodeContents(wrap.querySelector('.text-view'));
    const top = wrap.getBoundingClientRect().top, rows = [];
    for (const q of r.getClientRects()) {
      if (q.height < 4) continue;
      const t = q.top - top, b = q.bottom - top, last = rows[rows.length - 1];
      if (last && t < last.b - 2 && b > last.t + 2) { last.t = Math.min(last.t, t); last.b = Math.max(last.b, b); } else rows.push({ t, b });
    }
    rows.sort((a, b) => a.t - b.t);
    const g = [0];
    for (let i = 0; i < rows.length - 1; i++) g.push((rows[i].b + rows[i + 1].t) / 2);
    g.push(wrap.clientHeight);
    return g;
  };
  const snap = () => { const g = gaps(); set(g.reduce((a, b) => (Math.abs(b - y) < Math.abs(a - y) ? b : a), 0)); };
  const up = () => { if (!drag) return; cancelAnimationFrame(drag.raf); drag = null; snap(); };
  for (const el of [cv, grip, ...sides]) {
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  }
  // a tap on the uncovered text moves the edge there (a swipe still scrolls the page)
  wrap.querySelector('.text-view').addEventListener('click', (e) => { set(toY(e.clientY)); snap(); });
}

/* ----- write mode ----- */
function renderWrite(body) {
  const diff = S.settings.diff;
  const hasMic = !!(window.SpeechRecognition || window.webkitSpeechRecognition);
  body.innerHTML = `
  <div class="btn-row" style="margin-bottom:10px">
    <span class="muted small">רמת קושי:</span>
    <div class="seg" id="diffSeg">${DIFFS.map((d) => `<button data-d="${d.id}" class="${d.id === diff ? 'on' : ''}" title="${esc(d.desc)}">${d.name} <span class="muted small">×${d.mult}</span></button>`).join('')}</div>
  </div>
  <div class="text-view skeleton" id="skel" style="font-size:${Math.round(S.settings.fontSize * 0.92)}px"></div>
  <div class="live"><div class="bar green"><i id="liveBar" style="width:0"></i></div><b id="liveNum">0/${P.src.words.length}</b></div>
  <textarea class="answer" id="ans" placeholder="כתוב כאן בעל פה… (אפשר גם להכתיב בקול עם המיקרופון במקלדת)" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false">${esc(P.text)}</textarea>
  <div class="mirror" id="mirror"></div>
  <div class="toolbar">
    <button class="btn ok" id="checkBtn">✔ סיימתי – בדוק</button>
    <button class="btn ghost" id="hintBtn">💡 רמז (המילה הבאה)</button>
    ${hasMic ? '<button class="btn ghost mic" id="micBtn">🎤 דקלם בקול</button>' : ''}
    <button class="btn ghost small" id="clrBtn">↺ נקה</button>
    <label class="small muted" style="display:flex;gap:6px;align-items:center"><input type="checkbox" id="liveChk" ${S.settings.live ? 'checked' : ''}> בדיקה תוך כדי כתיבה</label>
  </div>
  <div class="legend muted"><span><span class="w ok">ירוק</span> נכון</span><span><span class="w near">צהוב</span> כמעט (שגיאת כתיב)</span><span><span class="w hinted">כתום</span> רמז</span><span><span class="w miss">אדום</span> חסר</span></div>`;
  const ta = $('#ans');
  body.querySelectorAll('[data-d]').forEach((b) => b.onclick = () => { S.settings.diff = +b.dataset.d; save(); P.text = ta.value; renderWrite(body); });
  let tm = null;
  ta.oninput = () => { P.text = ta.value; clearTimeout(tm); tm = setTimeout(updateLive, 220); };
  $('#checkBtn').onclick = () => finishWrite();
  $('#hintBtn').onclick = () => giveHint();
  $('#clrBtn').onclick = () => { ta.value = ''; P.text = ''; P.hinted.clear(); updateLive(); ta.focus(); };
  $('#liveChk').onchange = (e) => { S.settings.live = e.target.checked; save(); updateLive(); };
  const mb = $('#micBtn'); if (mb) mb.onclick = () => toggleMic(mb, ta);
  updateLive();
  if (!('ontouchstart' in window)) ta.focus();
}
function computeAlign() {
  const uw = userWords(P.text);
  const { sStat, uStat } = align(P.src.words, uw.words);
  return { uw, sStat, uStat };
}
function updateLive() {
  if (!$('#skel')) return;
  const live = S.settings.live;
  const { uw, sStat, uStat } = live ? computeAlign() : { uw: userWords(P.text), sStat: [], uStat: [] };
  const words = P.src.words;
  let ok = 0;
  sStat.forEach((s, i) => { if (s && !P.hinted.has(i)) ok += s === 'ok' ? 1 : 0.5; });
  $('#liveBar').style.width = live ? (ok / Math.max(1, words.length)) * 100 + '%' : '0';
  $('#liveNum').textContent = live ? `${Math.floor(ok)}/${words.length}` : `?/${words.length}`;
  // skeleton
  const diff = S.settings.diff;
  const nik = S.settings.nikud;
  const skel = $('#skel');
  if (diff === 3 && !P.hinted.size) {
    skel.style.display = 'none';
  } else {
    skel.style.display = '';
    const html = P.src.disp.map((d, di) => {
      const word = nik ? d.raw : stripNikud(d.raw);
      if (!d.w.length) return d.paren ? `<span class="paren">${esc(word)}</span>` : (diff === 0 ? `<span class="w faded">${esc(word)}</span>` : '');
      const st = d.w.map((wi) => (P.hinted.has(wi) ? 'hinted' : sStat[wi])) ;
      if (st.every((x) => x === 'ok')) return `<span class="w ok">${esc(word)}</span>`;
      if (st.some((x) => x === 'hinted')) return `<span class="w hinted">${esc(word)}</span>`;
      if (st.some((x) => x)) return `<span class="w near">${esc(word)}</span>`;
      const plain = stripNikud(d.raw).replace(/[^א-ת]/g, '');
      if (diff === 3) return `<span class="slot" style="width:${plain.length * 0.5}em"></span>`;
      if (diff === 0 && d.w[0] % 2 === 0) return `<span class="w faded">${esc(word)}</span>`;
      if (diff === 1) return `<span class="slot first">${esc(plain[0] || '')}…</span>`;
      return `<span class="slot" style="width:${plain.length * 0.5}em"></span>`;
    });
    skel.innerHTML = (P.src.header ? `<span class="hdr">${esc(P.src.header)}</span>` : '') + rowsHtml(P.src, html);
    const oks = skel.querySelectorAll('.w.ok, .w.near, .w.hinted');
    const lastEl = oks[oks.length - 1];
    if (lastEl && skel.scrollHeight > skel.clientHeight) skel.scrollTop = Math.max(0, lastEl.offsetTop - skel.clientHeight / 3);
  }
  // mirror of user's own words
  const endsWithSpace = /\s$/.test(P.text);
  const tokStat = uw.toks.map(() => null);
  const rank = { pending: 0, ok: 1, near: 2, bad: 3 };
  uw.words.forEach((w, i) => {
    const s = live ? uStat[i] : 'pending';
    const cur = tokStat[w.t];
    if (!cur || rank[s] > rank[cur]) tokStat[w.t] = s;
  });
  $('#mirror').innerHTML = uw.toks.map((t, ti) => {
    let s = tokStat[ti] || 'pending';
    if (s === 'bad' && ti === uw.toks.length - 1 && !endsWithSpace) s = 'pending';
    return `<span class="w ${s}">${esc(t)}</span>`;
  }).join(' ');
}
function giveHint() {
  const { sStat } = computeAlign();
  // first missing word after the last matched word; else the first missing word
  let last = -1;
  sStat.forEach((s, i) => { if (s) last = i; });
  let target = -1;
  for (let i = last + 1; i < sStat.length; i++) if (!sStat[i] && !P.hinted.has(i)) { target = i; break; }
  if (target < 0) for (let i = 0; i < sStat.length; i++) if (!sStat[i] && !P.hinted.has(i)) { target = i; break; }
  if (target < 0) return toast('אין מילים חסרות 👍');
  P.hinted.add(target);
  updateLive();
  const d = P.src.disp[P.src.words[target].d];
  toast('💡 ' + stripNikud(d.raw));
}
function finishWrite() {
  stopMic();
  const { uw, sStat } = computeAlign();
  const n = P.src.words.length;
  if (!n) return;
  let credit = 0, ok = 0;
  sStat.forEach((s, i) => {
    if (!s || P.hinted.has(i)) return;
    credit += s === 'ok' ? 1 : 0.5; ok++;
  });
  const extra = uw.words.length - ok;
  // small penalty for many extra (wrong) words
  const score = Math.max(0, Math.round(((credit - Math.max(0, extra - n * 0.05) * 0.25) / n) * 100));
  const diff = DIFFS[S.settings.diff];
  recordAttempt(score / 100, diff, credit);
  const u = S.units[P.id];
  const passed = score >= PASS * 100;
  const stat = (d) => {
    if (!d.w.length) return d.paren ? null : null;
    const st = d.w.map((wi) => (P.hinted.has(wi) ? 'hinted' : sStat[wi]));
    if (st.every((x) => x === 'ok')) return 'ok';
    if (st.some((x) => x === 'hinted')) return 'hinted';
    if (st.some((x) => x)) return 'near';
    return 'miss';
  };
  const nav = navTargets();
  modal(`
    <div class="score-big" style="color:${passed ? 'var(--ok)' : score >= 70 ? 'var(--near)' : 'var(--bad)'}">${score}%</div>
    <div class="result-stars">${starsHtml(u.s)}</div>
    <p style="text-align:center;font-size:18px;margin:6px 0">${score >= 100 ? '💯 מושלם! כל הכבוד!' : passed ? '✅ עברת! אתה יודע את זה בעל פה' : score >= 70 ? '👍 כמעט – עוד חזרה אחת' : '📖 כדאי לחזור על הטקסט ולנסות שוב'}</p>
    <p style="text-align:center" class="muted">+${P.lastXp} נקודות · רמת קושי: ${diff.name} · חזרה הבאה ${u.due - today() <= 0 ? 'היום' : 'בעוד ' + (u.due - today()) + ' ימים'}</p>
    <div class="text-view" style="font-size:22px;margin:12px 0">${displayText(P.src, { status: stat })}</div>
    <div class="legend muted"><span><span class="w ok">ירוק</span> כתבת נכון</span><span><span class="w near">צהוב</span> כמעט</span><span><span class="w hinted">כתום</span> קיבלת רמז</span><span><span class="w miss">אדום</span> חסר</span></div>
    <div class="btn-row" style="margin-top:16px;justify-content:center">
      <button class="btn ghost" id="mAgain">↺ נסה שוב</button>
      ${passed && S.settings.diff < 3 ? `<button class="btn ghost" id="mHarder">⬆ נסה ברמה קשה יותר</button>` : ''}
      ${nav.next ? `<a class="btn gold" href="${nav.next}" id="mNext">${nav.nextLabel} ←</a>` : ''}
    </div>`);
  if (passed) confetti();
  $('#mAgain').onclick = () => { closeModal(); P.text = ''; P.hinted.clear(); renderPractice(); };
  const h = $('#mHarder'); if (h) h.onclick = () => { closeModal(); S.settings.diff++; P.text = ''; P.hinted.clear(); save(); renderPractice(); };
  const nx = $('#mNext'); if (nx) nx.onclick = () => closeModal();
}
function recordAttempt(score, diff, credit, oral) {
  const d = today();
  const u = S.units[P.id] || (S.units[P.id] = { b: 0, s: 0, box: 0, due: d, n: 0, t: 0, ld: -1 });
  const repeatToday = u.ld === d && u.lastPass;
  const passed = score >= PASS;
  u.n++;
  u.b = Math.max(u.b, Math.round(score * 100));
  if (passed && !oral) u.s = Math.max(u.s, diff.id + 1);
  if (passed && oral) u.s = Math.max(u.s, 1);
  // spaced repetition box
  if (score >= PASS) u.box = Math.min(SRS_DAYS.length - 1, u.box + 1);
  else if (score < 0.6) u.box = Math.max(0, u.box - 2);
  u.due = d + SRS_DAYS[u.box];
  u.t = Date.now(); u.ld = d; u.lastPass = passed;
  // xp
  let xp = oral ? credit : credit * diff.mult + (passed ? 10 * diff.mult : 0) + (score >= 1 ? 10 : 0);
  if (repeatToday) xp *= 0.5;
  P.lastXp = addXp(xp);
  // chapter / book completion
  if (passed) {
    const { corpus, bi, ci } = P;
    const b = CORPORA[corpus].books[bi];
    const chDone = Array.from({ length: unitsIn(corpus, bi, ci) }, (_, i) => S.units[uid(corpus, bi, ci, i)]).every((x) => x && x.s > 0);
    const key = `done:${corpus}:${bi}:${ci}`;
    if (chDone && !S.ach[key]) {
      S.ach[key] = Date.now(); S.ach._chapter = 1;
      setTimeout(() => toast(corpus === 'gemara' ? `📜 דף ${chapLabel(corpus, ci)} בעל פה! +50` : `📜 הדרן עלך ${CORPORA[corpus].chap} ${chapLabel(corpus, ci)}! +50`, true), 600);
      addXp(50);
      const bookDone = b.c.every((len, c) => !len || S.ach[`done:${corpus}:${bi}:${c}`]);
      if (bookDone && !S.ach['book:' + corpus + ':' + bi]) {
        S.ach['book:' + corpus + ':' + bi] = Date.now(); S.ach._book = 1;
        setTimeout(() => { toast(`🎓 סיום ${b.h}! הדרן עלך! +500`, true); confetti(); }, 1400);
        addXp(500);
      }
    }
  }
  checkAch();
  save();
}

/* ----- oral (recite & self-check) mode ----- */
function renderOral(body) {
  const hasMic = !!(window.SpeechRecognition || window.webkitSpeechRecognition);
  body.innerHTML = `
  <div class="notice" style="margin-bottom:12px">🗣️ אמור את הטקסט בקול בעל פה. אחר כך לחץ "הצג" ובדוק את עצמך בכנות.
  ${hasMic ? '<br>או לחץ על 🎤 כדי שהמכשיר יקשיב לך ויסמן כל מילה שאמרת נכון.' : ''}</div>
  <div class="toolbar">
    <button class="btn ghost small" id="firstLetters">🔤 ${P.oralHint ? 'הסתר' : 'הצג'} אותיות ראשונות</button>
    ${hasMic ? '<button class="btn gold" id="oralMic">🎤 דקלם והמכשיר יבדוק</button>' : ''}
  </div>
  <div class="text-view ${P.revealed ? '' : 'blur'}" id="oralText" style="font-size:${S.settings.fontSize}px">${P.oralHint && !P.revealed
    ? rowsHtml(P.src, P.src.disp.map((d) => esc((stripNikud(d.raw).replace(/[^א-ת]/g, '')[0] || '')) + (d.w.length ? '׳' : '')))
    : displayText(P.src)}</div>
  <div class="toolbar" id="oralBtns">
    ${P.revealed ? `
      <span>איך הלך?</span>
      <button class="btn ok" data-r="1">✅ ידעתי הכל</button>
      <button class="btn gold" data-r="0.75">🟡 ידעתי בערך</button>
      <button class="btn bad" data-r="0.3">❌ עוד לא</button>` : `<button class="btn" id="reveal">👁️ הצג את הטקסט</button>`}
  </div>`;
  if (P.oralHint && !P.revealed) $('#oralText').classList.remove('blur');
  $('#firstLetters').onclick = () => { P.oralHint = !P.oralHint; renderOral(body); };
  const rv = $('#reveal'); if (rv) rv.onclick = () => { P.revealed = true; renderOral(body); };
  body.querySelectorAll('[data-r]').forEach((b) => b.onclick = () => {
    const r = +b.dataset.r;
    recordAttempt(r, DIFFS[0], r >= 1 ? 15 : r > 0.5 ? 6 : 2, true);
    toast(`+${P.lastXp} נקודות`);
    const nav = navTargets();
    P.revealed = false;
    if (nav.next) location.hash = nav.next; else renderPractice();
  });
  const om = $('#oralMic'); if (om) om.onclick = () => {
    S.settings.diff = Math.max(S.settings.diff, 2); P.mode = 'write'; P.text = ''; renderPractice();
    setTimeout(() => { const mb = $('#micBtn'); if (mb) mb.click(); }, 50);
  };
}

/* ----- speech: TTS & recognition ----- */
function speak(src, btn) {
  if (speechSynthesis.speaking) { stopAudio(); btn.textContent = '🔊 השמע'; return; }
  const text = src.disp.filter((d) => !d.paren).map((d) => d.raw).join(' ');
  const ut = new SpeechSynthesisUtterance(text);
  ut.lang = 'he-IL'; ut.rate = S.settings.ttsRate;
  const v = speechSynthesis.getVoices().find((x) => x.lang && x.lang.startsWith('he'));
  if (v) ut.voice = v;
  ut.onend = () => { btn.textContent = '🔊 השמע'; };
  btn.textContent = '⏹ עצור';
  speechSynthesis.speak(ut);
}
function stopAudio() { if ('speechSynthesis' in window) speechSynthesis.cancel(); stopMic(); }
let rec = null;
function stopMic() { if (rec) { try { rec.stop(); } catch (e) {} rec = null; } const mb = $('#micBtn'); if (mb) { mb.classList.remove('on'); mb.textContent = '🎤 דקלם בקול'; } }
function toggleMic(btn, ta) {
  if (rec) return stopMic();
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  rec = new SR();
  rec.lang = 'he-IL'; rec.continuous = true; rec.interimResults = true;
  const base = ta.value ? ta.value.replace(/\s*$/, ' ') : '';
  let finals = '';
  rec.onresult = (e) => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      if (e.results[i].isFinal) finals += e.results[i][0].transcript + ' ';
      else interim += e.results[i][0].transcript;
    }
    ta.value = base + finals + interim;
    P.text = ta.value;
    updateLive();
  };
  rec.onerror = (e) => { toast('זיהוי דיבור לא זמין: ' + (e.error || '')); stopMic(); };
  rec.onend = () => { if (rec) stopMic(); };
  try { rec.start(); btn.classList.add('on'); btn.textContent = '⏹ הפסק להקשיב'; } catch (e) { stopMic(); }
}

/* ---------------- settings ---------------- */
async function viewSettings() {
  await refreshDownloaded();
  let est = '';
  if (navigator.storage && navigator.storage.estimate) {
    const e = await navigator.storage.estimate().catch(() => null);
    if (e) est = `בשימוש: ${(e.usage / 1048576).toFixed(1)}MB`;
  }
  const persisted = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted().catch(() => false) : false;
  const st = S.settings;
  app().innerHTML = `<h1>הגדרות</h1>
  <div class="card">
    <div class="field"><span>יעד נקודות יומי</span><input type="number" id="sGoal" min="10" step="10" value="${st.dailyGoal}" style="width:90px"></div>
    <div class="field"><span>הצג ניקוד</span><input type="checkbox" id="sNik" ${st.nikud ? 'checked' : ''}></div>
    <div class="field"><span>בדיקה תוך כדי כתיבה</span><input type="checkbox" id="sLive" ${st.live ? 'checked' : ''}></div>
    <div class="field"><span>התעלם מטקסט בסוגריים (מראי מקומות)</span><input type="checkbox" id="sPar" ${st.ignoreParens ? 'checked' : ''}></div>
    <div class="field"><span>מהירות הקראה</span><select id="sRate">${[0.6, 0.75, 0.85, 1, 1.15].map((r) => `<option value="${r}" ${r === st.ttsRate ? 'selected' : ''}>${r}</option>`).join('')}</select></div>
  </div>
  <h2>שימוש בלי אינטרנט</h2>
  <div class="card">
    <p class="muted small" style="margin-top:0">כל טקסט שפתחת כבר נשמר במכשיר. כאן אפשר להוריד הכל מראש. ${est} ${persisted ? '· אחסון קבוע ✔' : ''}</p>
    ${['mishnah', 'gemara', 'sa'].map((c) => {
      const books = CORPORA[c].books; const have = books.filter((b) => downloadedSet.has(b.t)).length;
      const size = c === 'mishnah' ? '~8MB' : c === 'gemara' ? '~30MB' : '~12MB';
      return `<div class="field"><span><b>${CORPORA[c].name}</b> <span class="muted small">${have}/${books.length} הורדו · ${size}</span></span>
      <button class="btn small ${have === books.length ? 'ghost' : ''}" data-dl="${c}" ${have === books.length ? 'disabled' : ''}>${have === books.length ? '✔ הכל הורד' : '📥 הורד הכל'}</button></div>`;
    }).join('')}
    <div id="dlProg" class="small muted"></div>
  </div>
  <h2>גיבוי התקדמות</h2>
  <div class="card">
    <p class="muted small" style="margin-top:0">ההתקדמות נשמרת רק במכשיר הזה. מומלץ לגבות מדי פעם לקובץ.</p>
    <div class="btn-row"><button class="btn" id="exp">⬇ ייצוא גיבוי</button>
    <label class="btn ghost">⬆ ייבוא גיבוי<input type="file" id="imp" accept=".json,application/json" hidden></label>
    <button class="btn bad small" id="reset">איפוס כל ההתקדמות</button></div>
  </div>
  <p class="muted small" style="margin-top:20px">לדקלום בקול: לחץ על המיקרופון 🎤 במקלדת של האייפד, והמילים שתאמר ייכתבו ויסומנו.<br>הטקסטים באדיבות <a href="https://www.sefaria.org" style="text-decoration:underline" target="_blank" rel="noopener">ספריא</a> (משנה: מהדורת קהתי מנוקדת · גמרא: מהדורת ויליאם דייווידסון · שו"ע: מהדורת לבוב).</p>`;
  $('#sGoal').onchange = (e) => { st.dailyGoal = Math.max(10, +e.target.value || 100); save(); renderTop(); };
  $('#sNik').onchange = (e) => { st.nikud = e.target.checked; save(); };
  $('#sLive').onchange = (e) => { st.live = e.target.checked; save(); };
  $('#sPar').onchange = (e) => { st.ignoreParens = e.target.checked; save(); };
  $('#sRate').onchange = (e) => { st.ttsRate = +e.target.value; save(); };
  app().querySelectorAll('[data-dl]').forEach((b) => b.onclick = () => downloadAll(b.dataset.dl, b));
  $('#exp').onclick = () => {
    const blob = new Blob([JSON.stringify(S)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `shinun-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };
  $('#imp').onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      if (!data || typeof data.units !== 'object') throw new Error('bad');
      if (!confirm('לייבא את הגיבוי? ההתקדמות הנוכחית תוחלף.')) return;
      const d = DEFAULT_STATE(); S = Object.assign(d, data); S.settings = Object.assign(d.settings, data.settings || {});
      save(); renderTop(); toast('✔ הגיבוי יובא'); viewSettings();
    } catch (err) { toast('הקובץ אינו גיבוי תקין'); }
  };
  $('#reset').onclick = () => {
    if (!confirm('למחוק את כל ההתקדמות, הנקודות וההישגים? לא ניתן לבטל.')) return;
    S = DEFAULT_STATE(); save(); renderTop(); toast('ההתקדמות אופסה'); viewSettings();
  };
}
async function downloadAll(corpus, btn) {
  const books = CORPORA[corpus].books;
  const todo = books.filter((b) => !downloadedSet.has(b.t));
  btn.disabled = true;
  const prog = $('#dlProg');
  let done = 0, failed = 0;
  for (const b of todo) {
    if (prog) prog.textContent = `מוריד ${b.h}… (${done + 1}/${todo.length})`;
    try { await fetchBook(b.t); } catch (e) { failed++; }
    done++;
  }
  await refreshDownloaded();
  toast(failed ? `הורדו ${done - failed}, נכשלו ${failed} – נסה שוב` : `✔ כל ה${CORPORA[corpus].name} זמין אופליין`);
  if (location.hash === '#/settings') viewSettings();
}

/* ---------------- router ---------------- */
function route() {
  stopAudio();
  closeModal();
  const [path, qs] = (location.hash.slice(1) || '/').split('?');
  const query = Object.fromEntries(new URLSearchParams(qs || ''));
  const p = path.split('/').filter(Boolean);
  let tab = 'home';
  window.scrollTo(0, 0);
  if (p[0] === 'lib' && CORPORA[p[1]]) { tab = p[1]; viewLib(p[1]); }
  else if (p[0] === 'book' && CORPORA[p[1]]) { tab = p[1]; viewBook(p[1], +p[2]); }
  else if (p[0] === 'ch' && CORPORA[p[1]]) { tab = p[1]; viewChapter(p[1], +p[2], +p[3]); }
  else if (p[0] === 'u' && CORPORA[p[1]]) { tab = query.q === 'review' ? 'review' : p[1]; viewUnit(p[1], +p[2], +p[3], +p[4], query); }
  else if (p[0] === 'review') { tab = 'review'; viewReview(); }
  else if (p[0] === 'settings') { tab = 'settings'; viewSettings(); }
  else if (p[0] === 'ach') { viewAch(); }
  else viewHome();
  document.querySelectorAll('.tabbar a').forEach((a) => a.classList.toggle('active', a.dataset.tab === tab));
  $('#backBtn').classList.toggle('hidden', !p.length);
  try { localStorage.setItem('shinun:hash', location.hash || '#/'); } catch (e) {}
}
$('#backBtn').onclick = () => history.back();
$('#sapHome').onclick = () => { stopAudio(); const p = sap(); if (p) p.go('home'); else location.href = '../'; };
if (!sap()) $('#sapHome').title = 'SAP';
/* theme button: SAP keeps the choice (tbweb:theme); index.html applies it here */
function themeNow() { try { return JSON.parse(localStorage.getItem('tbweb:theme')) || 'auto'; } catch (e) { return 'auto'; } }
const darkNow = () => { const t = themeNow(); return t === 'dark' || (t === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches); };
// shows where one tap takes you: ☀ while dark, ☾ while light
function showThemeBtn() { const b = $('#sapTheme'), d = darkNow(); b.textContent = d ? '☀' : '☾'; b.title = d ? 'מעבר למצב בהיר' : 'מעבר למצב כהה'; }
showThemeBtn();
window.addEventListener('storage', (e) => { if (e.key === 'tbweb:theme') showThemeBtn(); });
$('#sapTheme').onclick = () => {
  const p = sap();
  if (p && p.cycleTheme) p.cycleTheme();
  else {
    const t = darkNow() ? 'light' : 'dark';
    localStorage.setItem('tbweb:theme', JSON.stringify(t));
    if (t === 'auto') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t;
  }
  showThemeBtn();
};
$('#sapRefresh').onclick = () => { stopAudio(); const p = sap(); if (p && p.sapRefresh) p.sapRefresh(); else location.reload(); };
window.addEventListener('hashchange', route);

(async function init() {
  await loadState();
  await refreshDownloaded();
  renderTop();
  // reopen where you were (the screen is reloaded when SAP restarts)
  let last = null; try { last = localStorage.getItem('shinun:hash'); } catch (e) {}
  if (!location.hash && last && last !== '#/') history.replaceState(null, '', last);
  route();
  // no service worker of its own: SAP's service worker keeps these files offline
})();
