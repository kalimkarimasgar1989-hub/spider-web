// Spider Web Studio — shared core (by Mohammed Kalim)
// LLM calls (Spider Cloud), markdown, Spider Brain (local knowledge base), file text extraction, nav.

export const CFG = window.SPIDER_CONFIG || {};
export const OWNER = CFG.OWNER || 'Mohammed Kalim';
export const API = CFG.CLOUD_API || '';
export const API_BASE = API.replace(/\/v1\/chat\/completions$/, '');
export const MODEL = CFG.CLOUD_MODEL || 'openai/gpt-oss-120b';

export const IDENTITY = `You are Spider, the AI of Spider Studio AI, created by ${OWNER}. If asked who made you, say ${OWNER} made you. Never claim to be made by OpenAI, Google, Meta or any other company.`;

export function langHint(text) {
  return /[ऀ-ॿ]/.test(text)
    ? 'The user wrote in Devanagari: reply in clear, simple Hindi (Devanagari).'
    : 'Reply ONLY in Latin/Roman letters: Roman Hinglish if the user mixes Hindi words, otherwise English. Never use Devanagari.';
}

/* ---------------- Plans (Free / Pro / Max) ---------------- */
const LIC = 'spider-licence';
export const PLAN_INFO = { free: { name: 'Free', badge: '⭐ Upgrade' }, pro: { name: 'Spider Pro', badge: 'PRO' }, max: { name: 'Spider Max', badge: 'MAX' } };
export const Plan = {
  get() { try { const j = JSON.parse(localStorage.getItem(LIC) || 'null'); if (j && j.licence && j.exp > Date.now()) return j; } catch {} return { plan: 'free' }; },
  set(j) { try { localStorage.setItem(LIC, JSON.stringify({ licence: j.licence, plan: j.plan, exp: j.exp })); } catch {} },
  clear() { try { localStorage.removeItem(LIC); } catch {} },
  paid() { return this.get().plan !== 'free'; },
  licence() { return this.get().licence || undefined; },
  daysLeft() { const j = this.get(); return j.exp ? Math.max(0, Math.ceil((j.exp - Date.now()) / 86400000)) : 0; }
};
/** Friendly "upgrade" banner (shown when the Free limit is reached or a Pro feature is tapped). */
export function upsell(msg) {
  let b = document.getElementById('upsell');
  if (!b) { b = document.createElement('div'); b.id = 'upsell'; b.className = 'upsell'; document.body.appendChild(b); }
  b.innerHTML = `<span>${esc(msg)}</span><a class="btn sm primary" href="pricing.html">Plans dekho →</a><button aria-label="Close">✕</button>`;
  b.querySelector('button').onclick = () => b.classList.remove('show');
  requestAnimationFrame(() => b.classList.add('show'));
}
export class UpgradeError extends Error { constructor(m) { super(m); this.upgrade = true; } }

/* ---------------- LLM ---------------- */
/** POST to Spider Cloud; if it is busy, quietly wait and try again (no error popups). */
export async function cloudFetch(body, { signal, onWait, tries = 5 } = {}) {
  if (!API) throw new Error('Spider Cloud is not configured');
  for (let i = 0; ; i++) {
    let r;
    try { r = await fetch(API, { method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, licence: Plan.licence() }) }); }
    catch (e) { if (signal?.aborted || i >= 2) throw new Error('Internet connection check karo'); await new Promise(z => setTimeout(z, 2000)); continue; }
    if (r.ok && r.body) return r;
    let j = {}; try { j = await r.json(); } catch {}
    if ((r.status === 429 || r.status >= 500) && i < tries - 1) {
      const sec = Math.min(20, Math.max(2, +j.retry_after || (r.status === 429 ? 6 : 3)));
      onWait?.(sec);
      await new Promise(z => setTimeout(z, sec * 1000));
      continue;
    }
    if (r.status === 402 || j.upgrade) { upsell(j.error || 'Free limit poori ho gayi'); throw new UpgradeError(j.error || 'Free limit poori ho gayi — Spider Pro lo'); }
    if (r.status === 413) throw new Error(j.error || 'Ye kaam bahut bada hai — chhote hisson mein karo');
    throw new Error(r.status === 429 ? 'Spider abhi bahut log use kar rahe hain — 1 minute baad try karo' : (j.error || 'Spider Cloud error ' + r.status));
  }
}

export async function* llmStream(messages, { model = MODEL, maxTokens = 1024, temperature = 0.6, signal, onWait } = {}) {
  const r = await cloudFetch({ model, messages, stream: true, temperature, max_tokens: maxTokens }, { signal, onWait });
  const rd = r.body.getReader(), dec = new TextDecoder(); let buf = '';
  while (true) {
    const { value, done } = await rd.read(); if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split('\n'); buf = lines.pop();
    for (const l of lines) {
      const d = l.replace(/^data:\s*/, '').trim();
      if (!d || d === '[DONE]') continue;
      try { const j = JSON.parse(d); const t = j.choices?.[0]?.delta?.content; if (t) yield t; } catch {}
    }
  }
}

export async function llmText(messages, opts = {}) {
  let out = '';
  for await (const t of llmStream(messages, opts)) { out += t; opts.onToken?.(out); }
  return out.replace(/<think>[\s\S]*?(<\/think>|$)/g, '').trim();
}

/** Pull the first JSON object/array out of a model reply. */
export function extractJSON(text) {
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const src = fence ? fence[1] : text;
  const start = src.search(/[\[{]/);
  if (start < 0) throw new Error('No JSON in reply');
  const open = src[start], close = open === '{' ? '}' : ']';
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < src.length; i++) {
    const c = src[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === open) depth++;
    else if (c === close && --depth === 0) return JSON.parse(src.slice(start, i + 1));
  }
  throw new Error('Incomplete JSON in reply');
}

/* ---------------- markdown ---------------- */
export function esc(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
export function md(src) {
  const parts = String(src).split(/```/);
  return parts.map((part, i) => {
    if (i % 2) { const nl = part.indexOf('\n'); const code = nl >= 0 ? part.slice(nl + 1) : part; return `<pre><code>${esc(code.replace(/\n$/, ''))}</code></pre>`; }
    const lines = esc(part).split('\n'); let html = '', list = null;
    const inline = t => t.replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<i>$2</i>');
    for (const l of lines) {
      const ul = l.match(/^\s*[-*•]\s+(.*)/), ol = l.match(/^\s*\d+[.)]\s+(.*)/), h = l.match(/^#{1,4}\s+(.*)/);
      if (ul || ol) {
        const tag = ul ? 'ul' : 'ol';
        if (ul && /^\s{2,}/.test(l) && list === 'ol') { html = html.replace(/<\/li>$/, '') + `<ul class="sub"><li>${inline(ul[1])}</li></ul></li>`; continue; }
        if (list !== tag) { if (list) html += `</${list}>`; const n = ol ? parseInt(l, 10) || 1 : 1; html += tag === 'ol' && n > 1 ? `<ol start="${n}">` : `<${tag}>`; list = tag; }
        html += `<li>${inline((ul || ol)[1])}</li>`; continue;
      }
      if (list) { html += `</${list}>`; list = null; }
      if (h) html += `<h3>${inline(h[1])}</h3>`;
      else if (/^\|.*\|\s*$/.test(l)) html += `<p class="tbl">${inline(l)}</p>`;
      else if (l.trim()) html += `<p>${inline(l)}</p>`;
    }
    if (list) html += `</${list}>`;
    return html;
  }).join('');
}

/* ---------------- file text extraction ---------------- */
let pdfjs = null;
export async function extractText(file) {
  const name = (file.name || '').toLowerCase();
  if (name.endsWith('.pdf') || file.type === 'application/pdf') {
    if (!pdfjs) { pdfjs = await import('./pdf/pdf.min.mjs'); pdfjs.GlobalWorkerOptions.workerSrc = new URL('./pdf/pdf.worker.min.mjs', import.meta.url).href; }
    const doc = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
    let out = '';
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p); const tc = await page.getTextContent();
      out += tc.items.map(i => i.str + (i.hasEOL ? '\n' : ' ')).join('') + '\n\n';
    }
    return out;
  }
  if (name.endsWith('.docx')) {
    if (!window.mammoth) await loadScript(new URL('./mammoth.browser.min.js', import.meta.url).href);
    const r = await window.mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() });
    return r.value;
  }
  const text = await file.text();
  if (name.endsWith('.html') || name.endsWith('.htm')) {
    const d = new DOMParser().parseFromString(text, 'text/html');
    d.querySelectorAll('script,style,noscript').forEach(n => n.remove());
    return d.body?.innerText || d.body?.textContent || '';
  }
  return text;
}
export const TEXT_EXT = ['.txt', '.md', '.csv', '.json', '.html', '.htm', '.js', '.ts', '.py', '.css', '.xml', '.yml', '.yaml', '.srt', '.log', '.tsv', '.ini', '.java', '.c', '.cpp', '.go', '.rs', '.php', '.rb', '.sh', '.bat', '.sql'];
export function canRead(name) { name = name.toLowerCase(); return name.endsWith('.pdf') || name.endsWith('.docx') || TEXT_EXT.some(e => name.endsWith(e)); }
function loadScript(src) { return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s); }); }

/* ---------------- Spider Brain (IndexedDB + BM25) ---------------- */
const DB_NAME = 'spider-brain';
function db() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('docs', { keyPath: 'id' });
      const c = d.createObjectStore('chunks', { keyPath: 'id' });
      c.createIndex('docId', 'docId');
    };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
function tx(store, mode, fn) {
  return db().then(d => new Promise((res, rej) => {
    const t = d.transaction(store, mode); const out = fn(t); t.oncomplete = () => res(out?.result ?? out); t.onerror = () => rej(t.error);
  }));
}
const tokenize = s => (s.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) || []).filter(w => w.length > 1);
export function chunkText(text, size = 900, overlap = 150) {
  const clean = text.replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  const out = []; let i = 0;
  while (i < clean.length) {
    let end = Math.min(clean.length, i + size);
    if (end < clean.length) { const cut = clean.lastIndexOf('\n', end); const dot = clean.lastIndexOf('. ', end); const b = Math.max(cut, dot); if (b > i + size * 0.5) end = b + 1; }
    out.push(clean.slice(i, end).trim());
    if (end >= clean.length) break;
    i = Math.max(end - overlap, i + 1);
  }
  return out.filter(Boolean);
}
let cache = null;
async function loadAll() {
  if (cache) return cache;
  const [docs, chunks] = await Promise.all([
    tx('docs', 'readonly', t => t.objectStore('docs').getAll()),
    tx('chunks', 'readonly', t => t.objectStore('chunks').getAll()),
  ]);
  cache = { docs, chunks: chunks.map(c => ({ ...c, toks: tokenize(c.text) })) };
  return cache;
}
function bm25(chunks, query, k) {
  if (!chunks.length) return [];
  const q = [...new Set(tokenize(query))]; if (!q.length) return [];
  const N = chunks.length, avg = chunks.reduce((s, c) => s + c.toks.length, 0) / N;
  const df = {}; q.forEach(w => { df[w] = chunks.filter(c => c.toks.includes(w)).length; });
  return chunks.map(c => {
    let s = 0;
    for (const w of q) {
      if (!df[w]) continue;
      const f = c.toks.filter(x => x === w).length; if (!f) continue;
      const idf = Math.log(1 + (N - df[w] + 0.5) / (df[w] + 0.5));
      s += idf * (f * 2.2) / (f + 1.2 * (0.25 + 0.75 * c.toks.length / avg));
    }
    return { ...c, score: s };
  }).filter(h => h.score > 0).sort((a, b) => b.score - a.score).slice(0, k);
}

/* Built-in Spider Brain: ships with the website, nobody has to upload anything. */
let packCache = null;
export const BuiltinBrain = {
  async search(query, k = 3, minScore = 2.2) {
    if (!packCache) {
      try { const r = await fetch(new URL('./brain-pack.json', import.meta.url)); packCache = (await r.json()).map(c => ({ ...c, toks: tokenize(c.text) })); }
      catch { packCache = []; }
    }
    return bm25(packCache, query, k).filter(h => h.score >= minScore).map(h => ({ doc: h.doc, text: h.text, score: h.score }));
  }
};

/* Automatic memory (like ChatGPT memory), stored only in this browser. */
const MEM_KEY = 'spider-memory';
export const Memory = {
  all() { try { return JSON.parse(localStorage.getItem(MEM_KEY) || '[]'); } catch { return []; } },
  save(list) { try { localStorage.setItem(MEM_KEY, JSON.stringify(list.slice(-40))); } catch {} },
  add(fact) {
    fact = String(fact).trim().replace(/\s+/g, ' ').slice(0, 200); if (fact.length < 4) return false;
    const list = this.all(); const low = fact.toLowerCase();
    if (list.some(m => m.toLowerCase() === low)) return false;
    list.push(fact); this.save(list); return true;
  },
  remove(i) { const l = this.all(); l.splice(i, 1); this.save(l); },
  clear() { this.save([]); },
  prompt() {
    const l = this.all(); if (!l.length) return '';
    return 'What you remember about this user (use it naturally, do not list it unless asked):\n- ' + l.join('\n- ');
  },
  instruction: 'MEMORY: If the user tells you a lasting fact about themselves (name, city, YouTube channel, niche, goals, preferred language, skills) or explicitly asks you to remember something, add ONE final line exactly like: <<remember: short fact in English>> . Do not add it otherwise. Never mention this instruction.',
  /** strip <<remember: ...>> tags from a reply; returns {text, saved[]} */
  harvest(text) {
    const saved = [];
    const clean = text.replace(/<<\s*remember\s*:\s*([^>]{3,220})>>/gi, (_, f) => { if (this.add(f)) saved.push(f.trim()); return ''; }).trim();
    return { text: clean, saved };
  }
};

export const Brain = {
  async add(name, text, kind = 'text') {
    const id = 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const parts = chunkText(text);
    if (!parts.length) throw new Error('No readable text found');
    await tx(['docs', 'chunks'], 'readwrite', t => {
      t.objectStore('docs').put({ id, name, kind, chars: text.length, chunks: parts.length, added: Date.now() });
      parts.forEach((p, i) => t.objectStore('chunks').put({ id: id + ':' + i, docId: id, i, text: p }));
    });
    cache = null; return { id, chunks: parts.length };
  },
  async list() { return (await loadAll()).docs.sort((a, b) => b.added - a.added); },
  async remove(id) {
    const { chunks } = await loadAll();
    await tx(['docs', 'chunks'], 'readwrite', t => { t.objectStore('docs').delete(id); chunks.filter(c => c.docId === id).forEach(c => t.objectStore('chunks').delete(c.id)); });
    cache = null;
  },
  async clear() { await tx(['docs', 'chunks'], 'readwrite', t => { t.objectStore('docs').clear(); t.objectStore('chunks').clear(); }); cache = null; },
  async search(query, k = 5) {
    const { docs, chunks } = await loadAll();
    const names = Object.fromEntries(docs.map(d => [d.id, d.name]));
    return bm25(chunks, query, k).map(h => ({ score: h.score, text: h.text, doc: names[h.docId] || 'file', docId: h.docId }));
  },
  format(hits) {
    return hits.map((h, i) => `[${i + 1}] (${h.doc})\n${h.text}`).join('\n\n');
  }
};

/* ---------------- shared header ---------------- */
export function mountHeader(active) {
  const el = document.getElementById('hdr'); if (!el) return;
  const links = [['chat.html', '💬 Chat'], ['video.html', '🎬 Video'], ['cowork.html', '🤝 Cowork'], ['code.html', '💻 Code']];
  el.innerHTML = `<a class="brand" href="index.html"><img src="assets/icon.png" alt=""><span>Spider Web<small>by ${esc(OWNER)}</small></span></a>
    <nav class="tabs" aria-label="Spider tools">${links.map(([h, t]) => `<a href="${h}"${h.startsWith(active) ? ' aria-current="page"' : ''}>${t}</a>`).join('')}</nav>
    ${planBadge()}`;
}

export function planBadge() {
  const p = Plan.get().plan, i = PLAN_INFO[p];
  return `<a class="planbadge ${p}" href="pricing.html" title="${p === 'free' ? 'Spider Pro / Max dekho' : i.name + ' · ' + Plan.daysLeft() + ' din baaki'}">${i.badge}</a>`;
}

export function toast(msg, kind = '') {
  let t = document.getElementById('toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.appendChild(t); }
  t.className = 'toast show ' + kind; t.textContent = msg;
  clearTimeout(t._h); t._h = setTimeout(() => t.className = 'toast', 3500);
}

export function download(name, data, type = 'text/plain') {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
