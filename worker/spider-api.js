// Spider Cloud v9 - plans (Free/Pro/Max) + Razorpay + smart routing (Groq rotation, Gemini backup) - by Mohammed Kalim
// Secrets: GROQ_API_KEY, GEMINI_API_KEY, RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET. Optional paid-capacity keys for Pro/Max: GROQ_PRO_KEY, GEMINI_PRO_KEY.
const ALLOWED_ORIGINS = ["https://kalimkarimasgar1989-hub.github.io", "http://localhost:8765"];
const GROQ = "https://api.groq.com/openai/v1";
const GEMINI = "https://generativelanguage.googleapis.com/v1beta/openai";
const RZP = "https://api.razorpay.com/v1";
const GROQ_MODELS = ["openai/gpt-oss-120b", "qwen/qwen3.8-27b", "openai/gpt-oss-20b"];
const SEARCH_MODELS = ["openai/gpt-oss-120b", "openai/gpt-oss-20b"];
const GROQ_TPM = 7600;
const STT_MODELS = ["whisper-large-v3-turbo", "whisper-large-v3"];
const PLANS = { pro: { amount: 149900, name: "Spider Pro" }, max: { amount: 599900, name: "Spider Max" } };
const PASS_DAYS = 30;
const FREE = { req: 60, heavy: 12, search: 8, stt: 6 };
const cool = new Map();
const dead = new Map();
const usage = new Map();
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
function b64u(bytes) { let s = ""; for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); }
function fromB64u(s) { s = s.replace(/-/g, "+").replace(/_/g, "/"); while (s.length % 4) s += "="; return atob(s); }
async function hmacRaw(key, msg) { const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]); return crypto.subtle.sign("HMAC", k, new TextEncoder().encode(msg)); }
async function hmacHex(key, msg) { return [...new Uint8Array(await hmacRaw(key, msg))].map(b => b.toString(16).padStart(2, "0")).join(""); }
function payOn(env) { return !!(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET); }
function licKey(env) { return "spider-licence|" + env.RAZORPAY_KEY_SECRET; }
async function makeToken(env, plan, exp, pid) { const p = b64u(new TextEncoder().encode(JSON.stringify({ p: plan, e: exp, i: pid }))); return p + "." + b64u(await hmacRaw(licKey(env), p)); }
async function readToken(env, tok) {
if (!tok || typeof tok !== "string" || !payOn(env)) return null;
const [p, sig] = tok.split(".");
if (!p || !sig) return null;
if (b64u(await hmacRaw(licKey(env), p)) !== sig) return null;
try { const d = JSON.parse(fromB64u(p)); if (!PLANS[d.p] || !(d.e > Date.now())) return null; return { plan: d.p, exp: d.e, pid: d.i }; } catch (e) { return null; }
}
function rzp(env, path, init = {}) { return fetch(RZP + path, { ...init, headers: { "Content-Type": "application/json", Authorization: "Basic " + btoa(env.RAZORPAY_KEY_ID + ":" + env.RAZORPAY_KEY_SECRET), ...(init.headers || {}) } }); }
function countFree(ip, kind) {
const day = new Date().toISOString().slice(0, 10);
let u = usage.get(ip);
if (!u || u.d !== day) { u = { d: day, req: 0, heavy: 0, search: 0, stt: 0 }; usage.set(ip, u); if (usage.size > 5000) usage.clear(); }
u[kind] = (u[kind] || 0) + 1;
return u[kind] <= FREE[kind];
}
async function geminiModels(env, key) {
if (env.GEMINI_MODEL) return [env.GEMINI_MODEL, "gemini-flash-latest"];
if (gemModel && Date.now() - gemAt < 6 * 3600e3) return gemModel;
let list = [];
try {
const r = await fetch(GEMINI + "/models", { headers: { Authorization: "Bearer " + key } });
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
async function route(payload, env, prefer, tier) {
const paid = tier !== "free";
const groqKey = (paid && env.GROQ_PRO_KEY) || env.GROQ_API_KEY, gemKey = (paid && env.GEMINI_PRO_KEY) || env.GEMINI_API_KEY;
const gTag = groqKey === env.GROQ_PRO_KEY ? "groq+" : "groq", mTag = gemKey === env.GEMINI_PRO_KEY ? "gemini+" : "gemini";
const need = est(payload.messages), want = payload.max_tokens;
const groq = groqKey ? (prefer && GROQ_MODELS.includes(prefer) ? [prefer, ...GROQ_MODELS.filter(m => m !== prefer)] : GROQ_MODELS).map(m => ({ p: "groq", m })) : [];
const gl = gemKey ? await geminiModels(env, gemKey) : [];
const gem = (gemGood && gl.includes(gemGood) ? [gemGood, ...gl.filter(m => m !== gemGood)] : gl).map(m => ({ p: "gemini", m }));
const heavy = need + Math.min(want, 4000) > (paid ? 3500 : 5000);
const order = heavy ? [...gem, ...groq] : [...groq, ...gem];
let minWait = 60, last = { status: 503, detail: "no provider" }, tooBig = false;
const deadline = Date.now() + (paid ? 90000 : 60000), maxSleep = paid ? 12 : 6;
for (let round = 0; round < 3; round++) {
for (const c of order) {
if (Date.now() > deadline) break;
const id = (c.p === "groq" ? gTag : mTag) + ":" + c.m;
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
base = GROQ; key = groqKey;
} else {
body.model = c.m; body.max_tokens = Math.max(want, 2048);
body.reasoning_effort = payload.reasoning_effort === "high" ? "high" : payload.reasoning_effort === "medium" ? "medium" : "low";
base = GEMINI; key = gemKey;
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
if (minWait <= maxSleep) { await sleep(minWait * 1000 + 250); minWait = 60; continue; }
break;
}
if (tooBig && !gem.length) return { fail: 413, detail: last.detail };
return { fail: last.status === 429 || minWait < 60 ? 429 : 502, retry: Math.ceil(Math.min(minWait, 60)), detail: last.detail };
}
const UPGRADE = { error: "Aaj ki Free limit poori ho gayi. Kal phir free milega — ya Spider Pro lo, bina ruke chalta hai.", upgrade: true };
export default {
async fetch(request, env) {
const origin = request.headers.get("Origin") || "";
const url = new URL(request.url);
const ip = request.headers.get("CF-Connecting-IP") || "x";
if (request.method === "OPTIONS") return new Response(null, { headers: cors(origin) });
if (request.method === "GET" && url.pathname === "/") return json(200, { ok: true, name: "Spider Cloud", version: 9, by: "Mohammed Kalim", key: !!env.GROQ_API_KEY, gemini: !!env.GEMINI_API_KEY, payments: payOn(env) }, origin);
if (request.method === "GET" && url.pathname === "/models") return json(200, { groq: GROQ_MODELS, gemini: env.GEMINI_API_KEY ? await geminiModels(env, env.GEMINI_API_KEY) : [], cooling: [...cool].filter(([k, t]) => t > Date.now()).map(([k, t]) => k + " " + Math.ceil((t - Date.now()) / 1000) + "s"), off: [...dead].filter(([k, t]) => t > Date.now()).map(([k]) => k) }, origin);
if (request.method === "GET" && url.pathname === "/pay/config") return json(200, { enabled: payOn(env), key_id: payOn(env) ? env.RAZORPAY_KEY_ID : null, test: payOn(env) && /^rzp_test_/.test(env.RAZORPAY_KEY_ID), plans: { pro: { amount: PLANS.pro.amount, days: PASS_DAYS }, max: { amount: PLANS.max.amount, days: PASS_DAYS } } }, origin);
if (request.method !== "POST") return json(404, { error: "Not found" }, origin);
if (!ALLOWED_ORIGINS.includes(origin)) return json(403, { error: "Forbidden" }, origin);

if (url.pathname.startsWith("/pay/")) {
if (!payOn(env)) return json(503, { error: "Payment abhi shuru nahi hua" }, origin);
let b = {};
try { b = await request.json(); } catch (e) {}
if (url.pathname === "/pay/order") {
const plan = PLANS[b.plan] ? b.plan : null;
if (!plan) return json(400, { error: "Galat plan" }, origin);
const r = await rzp(env, "/orders", { method: "POST", body: JSON.stringify({ amount: PLANS[plan].amount, currency: "INR", receipt: "spider_" + plan + "_" + Date.now(), notes: { plan, product: PLANS[plan].name } }) });
const j = await r.json();
if (!r.ok) return json(502, { error: "Order nahi bana", detail: JSON.stringify(j).slice(0, 200) }, origin);
return json(200, { order_id: j.id, amount: j.amount, currency: j.currency, key_id: env.RAZORPAY_KEY_ID, plan, name: PLANS[plan].name }, origin);
}
if (url.pathname === "/pay/verify" || url.pathname === "/pay/restore") {
let pid = String(b.payment_id || "").trim(), oid = String(b.order_id || "").trim();
if (!/^pay_[A-Za-z0-9]+$/.test(pid)) return json(400, { error: "Payment ID galat hai (pay_ se shuru hota hai)" }, origin);
if (url.pathname === "/pay/verify") {
const good = await hmacHex(env.RAZORPAY_KEY_SECRET, oid + "|" + pid);
if (good !== String(b.signature || "")) return json(400, { error: "Payment verify nahi hua" }, origin);
}
const pr = await rzp(env, "/payments/" + pid);
const p = await pr.json();
if (!pr.ok) return json(404, { error: "Ye payment nahi mila" }, origin);
if (p.status === "authorized") { await rzp(env, "/payments/" + pid + "/capture", { method: "POST", body: JSON.stringify({ amount: p.amount, currency: p.currency }) }); p.status = "captured"; }
if (p.status !== "captured") return json(402, { error: "Payment poora nahi hua (status: " + p.status + ")" }, origin);
if (oid && p.order_id !== oid) return json(400, { error: "Order match nahi hua" }, origin);
const or = await rzp(env, "/orders/" + p.order_id);
const o = await or.json();
const plan = o.notes && PLANS[o.notes.plan] ? o.notes.plan : null;
if (!plan || p.amount < PLANS[plan].amount) return json(400, { error: "Ye Spider plan ka payment nahi hai" }, origin);
const exp = p.created_at * 1000 + PASS_DAYS * 86400000;
if (exp < Date.now()) return json(410, { error: "Ye pass khatam ho chuka hai (" + PASS_DAYS + " din)" }, origin);
return json(200, { licence: await makeToken(env, plan, exp, pid), plan, exp, name: PLANS[plan].name }, origin);
}
return json(404, { error: "Not found" }, origin);
}

if (url.pathname === "/plan") {
let b = {};
try { b = await request.json(); } catch (e) {}
const t = await readToken(env, b.licence);
return json(200, t ? { plan: t.plan, exp: t.exp } : { plan: "free" }, origin);
}

if (!env.GROQ_API_KEY && !env.GEMINI_API_KEY) return json(500, { error: "No AI key is set" }, origin);

if (url.pathname === "/v1/audio/transcriptions") {
const form = await request.formData();
const tier = (await readToken(env, form.get("licence")))?.plan || "free";
if (tier === "free" && !countFree(ip, "stt")) return json(402, UPGRADE, origin);
const file = form.get("file");
if (!file || typeof file === "string") return json(400, { error: "No audio file" }, origin);
if (file.size > 20 * 1024 * 1024) return json(413, { error: "Audio too large (max 20 MB)" }, origin);
const lang = form.get("language");
const key = (tier !== "free" && env.GROQ_PRO_KEY) || env.GROQ_API_KEY;
let up;
for (const model of STT_MODELS) {
const out = new FormData();
out.append("file", file, file.name || "audio.mp3");
out.append("model", model);
out.append("response_format", "verbose_json");
out.append("timestamp_granularities[]", "word");
out.append("timestamp_granularities[]", "segment");
if (typeof lang === "string" && /^[a-z]{2}$/.test(lang)) out.append("language", lang);
up = await fetch(GROQ + "/audio/transcriptions", { method: "POST", headers: { Authorization: "Bearer " + key }, body: out });
if (up.ok || up.status !== 429) break;
}
if (!up.ok) return json(up.status === 429 ? 429 : 502, { error: up.status === 429 ? "Spider thoda busy hai" : "Upstream error " + up.status, retry_after: up.status === 429 ? retryAfter(up) : undefined, detail: (await up.text()).slice(0, 200) }, origin);
return new Response(up.body, { headers: { "Content-Type": "application/json", ...cors(origin) } });
}

if (url.pathname !== "/v1/chat/completions") return json(404, { error: "Not found" }, origin);
let body;
try { body = await request.json(); } catch { return json(400, { error: "Bad JSON" }, origin); }
const tier = (await readToken(env, body.licence))?.plan || "free";
const messages = (Array.isArray(body.messages) ? body.messages : []).slice(-30)
.filter(m => m && ["system", "user", "assistant"].includes(m.role) && typeof m.content === "string")
.map(m => ({ role: m.role, content: m.content.slice(0, tier === "free" ? 40000 : 80000) }));
if (!messages.length || JSON.stringify(messages).length > (tier === "free" ? 200000 : 400000)) return json(400, { error: "Message too long or empty" }, origin);
if (tier === "free") {
if (!countFree(ip, "req")) return json(402, UPGRADE, origin);
if (est(messages) > 5000 && !countFree(ip, "heavy")) return json(402, UPGRADE, origin);
}
const payload = {
messages,
stream: true,
temperature: typeof body.temperature === "number" ? Math.min(Math.max(body.temperature, 0), 1.2) : 0.6,
max_tokens: Math.min(Math.max(parseInt(body.max_tokens, 10) || 1024, 64), 8192),
};
if (["low", "medium", "high"].includes(body.think)) payload.reasoning_effort = tier === "free" ? "low" : tier === "max" ? "high" : body.think === "high" ? "medium" : body.think;
const SSE = { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", "X-Spider-Plan": tier, ...cors(origin) };

if (body.search === true && env.GROQ_API_KEY && (tier !== "free" || countFree(ip, "search"))) {
const skey = (tier !== "free" && env.GROQ_PRO_KEY) || env.GROQ_API_KEY, stag = skey === env.GROQ_PRO_KEY ? "groq+:" : "groq:";
for (const model of SEARCH_MODELS) {
if (((cool.get(stag + model) || 0) > Date.now())) continue;
const sp = { ...payload, model, stream: false, tools: [{ type: "browser_search" }], reasoning_effort: payload.reasoning_effort || "low", max_tokens: Math.max(1024, Math.min(4096, GROQ_TPM - est(messages))) };
const up = await fetch(GROQ + "/chat/completions", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + skey }, body: JSON.stringify(sp) });
if (up.ok) {
const j = await up.json();
const text = j.choices?.[0]?.message?.content || "";
const tools = JSON.stringify(j.choices?.[0]?.message?.executed_tools || []);
const sources = [...new Set((tools.match(/https?:\/\/[^\s"'\\)\]<>]+/g) || []).map(u => u.replace(/[.,;]+$/, "")))].filter(u => !/exa\.ai/.test(u)).slice(0, 6);
if (text) return new Response("data: " + JSON.stringify({ choices: [{ delta: { content: text } }], sources, search: true }) + "\n\ndata: [DONE]\n\n", { headers: SSE });
break;
}
if (up.status === 429) { cool.set(stag + model, Date.now() + retryAfter(up) * 1000); continue; }
break;
}
}
const r = await route(payload, env, body.model, tier);
if (r.up) return new Response(r.up.body, { headers: { ...SSE, "X-Spider-Model": r.id } });
if (r.fail === 413) return json(413, { error: tier === "free" ? "Ye kaam Free plan ke liye bahut bada hai. Chhota karke bhejo ya Spider Pro lo." : "Ye kaam bahut bada hai — chhote hisson mein bhejo.", upgrade: tier === "free", detail: r.detail }, origin);
return json(r.fail, { error: r.fail === 429 ? "Spider thoda busy hai" : "Spider Cloud error", retry_after: r.retry, detail: r.detail }, origin);
},
};
