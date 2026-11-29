// Spider Cloud v3 (web search + deep think) - Cloudflare Worker for Spider Web (by Mohammed Kalim)
// Keeps the Groq API key secret (encrypted variable GROQ_API_KEY).
// Only answers requests coming from the Spider Web website.
const ALLOWED_ORIGINS = ["https://kalimkarimasgar1989-hub.github.io", "http://localhost:8765"];
const ALLOWED_MODELS = ["openai/gpt-oss-120b", "openai/gpt-oss-20b"];
const DEFAULT_MODEL = "openai/gpt-oss-120b";
const STT_MODELS = ["whisper-large-v3-turbo", "whisper-large-v3"];
const GROQ = "https://api.groq.com/openai/v1";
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
async function fail(upstream, origin) {
const status = upstream.status === 429 ? 429 : 502;
const detail = (await upstream.text()).slice(0, 300);
return json(status, { error: status === 429 ? "Spider is busy right now, try again in a minute." : "Upstream error " + upstream.status, detail }, origin);
}
export default {
async fetch(request, env) {
const origin = request.headers.get("Origin") || "";
const url = new URL(request.url);
if (request.method === "OPTIONS") return new Response(null, { headers: cors(origin) });
if (request.method === "GET" && url.pathname === "/") return json(200, { ok: true, name: "Spider Cloud", version: 3, by: "Mohammed Kalim", key: !!env.GROQ_API_KEY }, origin);
if (request.method !== "POST") return json(404, { error: "Not found" }, origin);
if (!ALLOWED_ORIGINS.includes(origin)) return json(403, { error: "Forbidden" }, origin);
if (!env.GROQ_API_KEY) return json(500, { error: "GROQ_API_KEY is not set" }, origin);
const auth = { "Authorization": `Bearer ${env.GROQ_API_KEY}` };

if (url.pathname === "/v1/audio/transcriptions") {
const form = await request.formData();
const file = form.get("file");
if (!file || typeof file === "string") return json(400, { error: "No audio file" }, origin);
if (file.size > 20 * 1024 * 1024) return json(413, { error: "Audio too large (max 20 MB)" }, origin);
const out = new FormData();
out.append("file", file, file.name || "audio.mp3");
const m = form.get("model");
out.append("model", STT_MODELS.includes(m) ? m : STT_MODELS[0]);
out.append("response_format", "verbose_json");
out.append("timestamp_granularities[]", "word");
out.append("timestamp_granularities[]", "segment");
const lang = form.get("language"); if (typeof lang === "string" && /^[a-z]{2}$/.test(lang)) out.append("language", lang);
const up = await fetch(GROQ + "/audio/transcriptions", { method: "POST", headers: auth, body: out });
if (!up.ok) return fail(up, origin);
return new Response(up.body, { headers: { "Content-Type": "application/json", ...cors(origin) } });
}

if (url.pathname !== "/v1/chat/completions") return json(404, { error: "Not found" }, origin);
let body;
try { body = await request.json(); } catch { return json(400, { error: "Bad JSON" }, origin); }
const messages = (Array.isArray(body.messages) ? body.messages : []).slice(-30)
.filter(m => m && ["system", "user", "assistant"].includes(m.role) && typeof m.content === "string")
.map(m => ({ role: m.role, content: m.content.slice(0, 40000) }));
if (!messages.length || JSON.stringify(messages).length > 160000) return json(400, { error: "Message too long or empty" }, origin);
const maxTokens = Math.min(Math.max(parseInt(body.max_tokens, 10) || 1024, 64), 8192);
const payload = {
model: ALLOWED_MODELS.includes(body.model) ? body.model : DEFAULT_MODEL,
messages,
stream: true,
temperature: typeof body.temperature === "number" ? Math.min(Math.max(body.temperature, 0), 1.2) : 0.6,
max_tokens: maxTokens,
};
if (["low", "medium", "high"].includes(body.think)) payload.reasoning_effort = body.think;
const SSE = { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", ...cors(origin) };
const call = p => fetch(GROQ + "/chat/completions", { method: "POST", headers: { "Content-Type": "application/json", ...auth }, body: JSON.stringify(p) });

// Web search (Groq built-in browser_search): answer is sent back as one SSE chunk, with source links.
if (body.search === true) {
const sp = { ...payload, stream: false, tools: [{ type: "browser_search" }], reasoning_effort: payload.reasoning_effort || "low", max_tokens: Math.max(maxTokens, 4096) };
const up = await call(sp);
if (up.ok) {
const j = await up.json();
const text = j.choices?.[0]?.message?.content || "";
const tools = JSON.stringify(j.choices?.[0]?.message?.executed_tools || []);
const sources = [...new Set((tools.match(/https?:\/\/[^\s"'\\)\]<>]+/g) || []).map(u => u.replace(/[.,;]+$/, "")))].slice(0, 6);
if (text) return new Response("data: " + JSON.stringify({ choices: [{ delta: { content: text } }], sources, search: true }) + "\n\ndata: [DONE]\n\n", { headers: SSE });
} else if (up.status === 429) return fail(up, origin);
// search failed: fall through to a normal answer
}
const up = await call(payload);
if (!up.ok) return fail(up, origin);
return new Response(up.body, { headers: SSE });
},
};
