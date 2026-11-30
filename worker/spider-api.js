// Spider Cloud v8 - smart routing: Groq model rotation + optional Google Gemini backup (by Mohammed Kalim)
// Secrets: GROQ_API_KEY (required), GEMINI_API_KEY (optional, free from aistudio.google.com), GEMINI_MODEL (optional).
const ALLOWED_ORIGINS = ["https://kalimkarimasgar1989-hub.github.io", "http://localhost:8765"];
const GROQ = "https://api.groq.com/openai/v1";
const GEMINI = "https://generativelanguage.googleapis.com/v1beta/openai";
const GROQ_MODELS = ["openai/gpt-oss-120b", "qwen/qwen3.8-27b", "openai/gpt-oss-20b"];
const SEARCH_MODELS = ["openai/gpt-oss-120b", "openai/gpt-oss-20b"];
const GROQ_TPM = 7600;
const STT_MODELS = ["whisper-large-v3-turbo", "whisper-large-v3"];
const cool = new Map();
const dead = new Map();
let gemModel = null, gemAt = 0, gemGood = null;
const sleep = ms => new Promise(r => setTimeout(r, ms));
function cors(origin) {
return {
"Access-Control-Allow-Origin": ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
"Access-Control-Allow-Methods": "GET, POST, OPTIONS",
"Access-Control-Allow-Headers": "Content-Type",
"Access-Control-Max-Age": "86400",
"Vary": "Origin",
};
}
function json(status, body, origin) {
return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...cors(origin) } });
}
function est(messages) { return Math.ceil(JSON.stringify(messages).length / 3.2) + 60; }
function retryAfter(up) { const h = parseFloat(up.headers.get("retry-after")); return isFinite(h) && h > 0 ? Math.min(h, 60) : 15; }
function ver(id) { const m = id.match(/gemini-(\d+(?:\.\d+)?)/); return (m ? parseFloat(m[1]) : 0) - (/preview/.test(id) ? 0.01 : 0); }
async function geminiModels(env) {
if (env.GEMINI_MODEL) return [env.GEMINI_MODEL, "gemini-flash-latest"];
if (gemModel && Date.now() - gemAt < 6 * 3600e3) return gemModel;
let list = [];
try {
const r = await fetch(GEMINI + "/models", { headers: { Authorization: "Bearer " + env.GEMINI_API_KEY } });
const j = await r.json();
const ids = (j.data || []).map(m => String(m.id).replace(/^models\//, "")).filter(id => /^gemini-.*flash/.test(id) && !/(image|tts|live|audio|embed|exp|thinking|computer|robot|native)/.test(id));
const full = ids.filter(id => !/lite/.test(id)).sort((a, b) => ver(b) - ver(a));
const lite = ids.filter(id => /lite/.test(id)).sort((a, b) => ver(b) - ver(a));
list = [...full.slice(0, 3), ...lite.slice(0, 2)];
} catch (e) {}
gemModel = [...new Set([...list, "gemini-flash-latest", "gemini-flash-lite-latest"])].slice(0, 6);
gemAt = Date.now();
return gemModel;
}
async function route(payload, env, prefer) {
const need = est(payload.messages), want = payload.max_tokens;
const groq = env.GROQ_API_KEY ? (prefer && GROQ_MODELS.includes(prefer) ? [prefer, ...GROQ_MODELS.filter(m => m !== prefer)] : GROQ_MODELS).map(m => ({ p: "groq", m })) : [];
const gl = env.GEMINI_API_KEY ? await geminiModels(env) : [];
const gem = (gemGood && gl.includes(gemGood) ? [gemGood, ...gl.filter(m => m !== gemGood)] : gl).map(m => ({ p: "gemini", m }));
const heavy = need + Math.min(want, 4000) > 5000;
const order = heavy ? [...gem, ...groq] : [...groq, ...gem];
let minWait = 60, last = { status: 503, detail: "no provider" }, tooBig = false;
const deadline = Date.now() + 90000;
for (let round = 0; round < 3; round++) {
for (const c of order) {
if (Date.now() > deadline) break;
const id = c.p + ":" + c.m;
if ((dead.get(id) || 0) > Date.now()) continue;
const left = ((cool.get(id) || 0) - Date.now()) / 1000;
if (left > 0) { minWait = Math.min(minWait, left); continue; }
const body = { ...payload };
let base, key;
if (c.p === "groq") {
const room = GROQ_TPM - need;
if (room < 700) { tooBig = true; continue; }
body.model = c.m; body.max_tokens = Math.min(want, room);
if (!/gpt-oss/.test(c.m)) { delete body.reasoning_effort; body.reasoning_format = "hidden"; } else if (!body.reasoning_effort) body.reasoning_effort = "low";
base = GROQ; key = env.GROQ_API_KEY;
} else {
body.model = c.m; body.max_tokens = Math.max(want, 2048);
body.reasoning_effort = payload.reasoning_effort === "high" ? "high" : "low";
base = GEMINI; key = env.GEMINI_API_KEY;
}
let up;
const ac = new AbortController(), timer = setTimeout(() => ac.abort(), c.p === "gemini" ? 20000 : 30000);
try { up = await fetch(base + "/chat/completions", { method: "POST", signal: ac.signal, headers: { "Content-Type": "application/json", Authorization: "Bearer " + key }, body: JSON.stringify(body) }); }
catch (e) { clearTimeout(timer); last = { status: 504, detail: c.m + " timeout" }; cool.set(id, Date.now() + (c.p === "gemini" ? 600000 : 30000)); if (gemGood === c.m) gemGood = null; continue; }
if (up.ok && c.p === "gemini") {
const rd = up.body.getReader();
let first = null;
try { first = await Promise.race([rd.read(), sleep(15000).then(() => null)]); } catch (e) {}
clearTimeout(timer);
if (!first || first.done) { try { ac.abort(); rd.cancel().catch(() => {}); } catch (e) {}
last = { status: 504, detail: c.m + " no answer" }; cool.set(id, Date.now() + 600000); if (gemGood === c.m) gemGood = null; continue; }
gemGood = c.m;
const stream = new ReadableStream({ start(ctl) { ctl.enqueue(first.value); }, async pull(ctl) { try { const x = await rd.read(); if (x.done) ctl.close(); else ctl.enqueue(x.value); } catch (e) { ctl.close(); } }, cancel() { rd.cancel(); } });
return { up: { body: stream }, id };
}
clearTimeout(timer);
if (up.ok) return { up, id };
const detail = (await up.text()).slice(0, 300);
last = { status: up.status, detail };
if (up.status === 429 || up.status === 503 || /high demand|overloaded|UNAVAILABLE|RESOURCE_EXHAUSTED/i.test(detail)) { const ra = up.status === 503 ? (c.p === "gemini" ? 180 : 20) : retryAfter(up); if (gemGood === c.m) gemGood = null; cool.set(id, Date.now() + ra * 1000); minWait = Math.min(minWait, ra); continue; }
if (up.status === 413) { tooBig = true; continue; }
if (up.status === 404 || /model_not_found|decommission|does not exist|not found|not supported/i.test(detail)) { dead.set(id, Date.now() + 3600e3); continue; }
if (up.status === 401 || up.status === 403) { dead.set(id, Date.now() + 600e3); continue; }
}
if (minWait <= 12) { await sleep(minWait * 1000 + 250); minWait = 60; continue; }
break;
}
if (tooBig && !gem.length) return { fail: 413, detail: last.detail };
return { fail: last.status === 429 || minWait < 60 ? 429 : 502, retry: Math.ceil(Math.min(minWait, 60)), detail: last.detail };
}
export default {
async fetch(request, env) {
const origin = request.headers.get("Origin") || "";
const url = new URL(request.url);
if (request.method === "OPTIONS") return new Response(null, { headers: cors(origin) });
if (request.method === "GET" && url.pathname === "/") return json(200, { ok: true, name: "Spider Cloud", version: 8, by: "Mohammed Kalim", key: !!env.GROQ_API_KEY, gemini: !!env.GEMINI_API_KEY }, origin);
if (request.method === "GET" && url.pathname === "/models") return json(200, { groq: GROQ_MODELS, gemini: env.GEMINI_API_KEY ? await geminiModels(env) : [], cooling: [...cool].filter(([k, t]) => t > Date.now()).map(([k, t]) => k + " " + Math.ceil((t - Date.now()) / 1000) + "s"), off: [...dead].filter(([k, t]) => t > Date.now()).map(([k]) => k) }, origin);
if (request.method === "GET" && url.pathname === "/diag" && env.GEMINI_API_KEY) {
const out = [];
for (const m of (await geminiModels(env)).slice(0, 4)) {
const t0 = Date.now(), ac = new AbortController(), tm = setTimeout(() => ac.abort(), 12000);
try { const r = await fetch(GEMINI + "/chat/completions", { method: "POST", signal: ac.signal, headers: { "Content-Type": "application/json", Authorization: "Bearer " + env.GEMINI_API_KEY }, body: JSON.stringify({ model: m, messages: [{ role: "user", content: "Say OK" }], max_tokens: 200, reasoning_effort: "low" }) }); const t = await r.text(); out.push(m + " " + r.status + " " + (Date.now() - t0) + "ms " + t.slice(0, 140)); }
catch (e) { out.push(m + " ERR " + (Date.now() - t0) + "ms " + String(e).slice(0, 80)); }
clearTimeout(tm);
}
return json(200, { diag: out }, origin);
}
if (request.method !== "POST") return json(404, { error: "Not found" }, origin);
if (!ALLOWED_ORIGINS.includes(origin)) return json(403, { error: "Forbidden" }, origin);
if (!env.GROQ_API_KEY && !env.GEMINI_API_KEY) return json(500, { error: "No AI key is set" }, origin);

if (url.pathname === "/v1/audio/transcriptions") {
const form = await request.formData();
const file = form.get("file");
if (!file || typeof file === "string") return json(400, { error: "No audio file" }, origin);
if (file.size > 20 * 1024 * 1024) return json(413, { error: "Audio too large (max 20 MB)" }, origin);
const lang = form.get("language");
let up;
for (const model of STT_MODELS) {
const out = new FormData();
out.append("file", file, file.name || "audio.mp3");
out.append("model", model);
out.append("response_format", "verbose_json");
out.append("timestamp_granularities[]", "word");
out.append("timestamp_granularities[]", "segment");
if (typeof lang === "string" && /^[a-z]{2}$/.test(lang)) out.append("language", lang);
up = await fetch(GROQ + "/audio/transcriptions", { method: "POST", headers: { Authorization: "Bearer " + env.GROQ_API_KEY }, body: out });
if (up.ok || up.status !== 429) break;
}
if (!up.ok) return json(up.status === 429 ? 429 : 502, { error: up.status === 429 ? "Spider thoda busy hai" : "Upstream error " + up.status, retry_after: up.status === 429 ? retryAfter(up) : undefined, detail: (await up.text()).slice(0, 200) }, origin);
return new Response(up.body, { headers: { "Content-Type": "application/json", ...cors(origin) } });
}

if (url.pathname !== "/v1/chat/completions") return json(404, { error: "Not found" }, origin);
let body;
try { body = await request.json(); } catch { return json(400, { error: "Bad JSON" }, origin); }
const messages = (Array.isArray(body.messages) ? body.messages : []).slice(-30)
.filter(m => m && ["system", "user", "assistant"].includes(m.role) && typeof m.content === "string")
.map(m => ({ role: m.role, content: m.content.slice(0, 40000) }));
if (!messages.length || JSON.stringify(messages).length > 200000) return json(400, { error: "Message too long or empty" }, origin);
const payload = {
messages,
stream: true,
temperature: typeof body.temperature === "number" ? Math.min(Math.max(body.temperature, 0), 1.2) : 0.6,
max_tokens: Math.min(Math.max(parseInt(body.max_tokens, 10) || 1024, 64), 8192),
};
if (["low", "medium", "high"].includes(body.think)) payload.reasoning_effort = body.think;
const SSE = { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", ...cors(origin) };

if (body.search === true && env.GROQ_API_KEY) {
for (const model of SEARCH_MODELS) {
if (((cool.get("groq:" + model) || 0) > Date.now())) continue;
const sp = { ...payload, model, stream: false, tools: [{ type: "browser_search" }], reasoning_effort: payload.reasoning_effort || "low", max_tokens: Math.max(1024, Math.min(4096, GROQ_TPM - est(messages))) };
const up = await fetch(GROQ + "/chat/completions", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + env.GROQ_API_KEY }, body: JSON.stringify(sp) });
if (up.ok) {
const j = await up.json();
const text = j.choices?.[0]?.message?.content || "";
const tools = JSON.stringify(j.choices?.[0]?.message?.executed_tools || []);
const sources = [...new Set((tools.match(/https?:\/\/[^\s"'\\)\]<>]+/g) || []).map(u => u.replace(/[.,;]+$/, "")))].filter(u => !/exa\.ai/.test(u)).slice(0, 6);
if (text) return new Response("data: " + JSON.stringify({ choices: [{ delta: { content: text } }], sources, search: true }) + "\n\ndata: [DONE]\n\n", { headers: SSE });
break;
}
if (up.status === 429) { cool.set("groq:" + model, Date.now() + retryAfter(up) * 1000); continue; }
break;
}
}
const r = await route(payload, env, body.model);
if (r.up) return new Response(r.up.body, { headers: { ...SSE, "X-Spider-Model": r.id } });
if (r.fail === 413) return json(413, { error: "Ye kaam Spider Cloud ke free hisse ke liye bahut bada hai. Chhota karke bhejo.", detail: r.detail }, origin);
return json(r.fail, { error: r.fail === 429 ? "Spider thoda busy hai" : "Spider Cloud error", retry_after: r.retry, detail: r.detail }, origin);
},
};
