// Concession Forecast server: static app, code lock, JSON storage, weather and AI proxies.
import http from "node:http";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const ACCESS_CODE = String(process.env.ACCESS_CODE || "1924");
const DATA_DIR = path.resolve(process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || path.join(here, "data"));
const DATA_FILE = path.join(DATA_DIR, "data.json");
const PUBLIC = path.join(here, "public");
const SESSION_DAYS = 30;
const MAX_BODY = 5 * 1024 * 1024;
const AI_MODEL = process.env.AI_MODEL || "claude-opus-5-5";

/* ---------------- storage ---------------- */
fs.mkdirSync(DATA_DIR, { recursive: true });

function loadSecret() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  const f = path.join(DATA_DIR, ".session-secret");
  try { return fs.readFileSync(f, "utf8").trim(); } catch {}
  const s = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(f, s, { mode: 0o600 });
  return s;
}
const SECRET = loadSecret();

function seed() {
  const items = JSON.parse(fs.readFileSync(path.join(here, "seed/items.json"), "utf8"));
  const games = JSON.parse(fs.readFileSync(path.join(here, "seed/games.json"), "utf8"));
  return { items, settings: null, games };
}
let db;
try { db = JSON.parse(fs.readFileSync(DATA_FILE, "utf8")); }
catch (e) {
  if (e.code !== "ENOENT") { console.error("Could not read", DATA_FILE, e); process.exit(1); }
  db = seed();
  fs.writeFileSync(DATA_FILE, JSON.stringify(db));
  console.log("Seeded new data file at", DATA_FILE);
}
db.items ??= []; db.games ??= {}; db.settings ??= null;
// Older ids had no boys/girls part, so a boys and a girls game in the same slot collided.
let migrated = 0;
for (const [id, g] of Object.entries(db.games)) {
  const m = /\((Boys|Girls)\b/i.exec(g.opponent || "");
  if (m && !/_(boys|girls)$/.test(id) && !db.games[id + "_" + m[1].toLowerCase()]) { db.games[id + "_" + m[1].toLowerCase()] = g; delete db.games[id]; migrated++; }
}
if (migrated) fs.writeFileSync(DATA_FILE, JSON.stringify(db));

let writing = Promise.resolve();
function persist() {
  const snapshot = JSON.stringify(db);
  const p = writing.then(async () => {
    const tmp = DATA_FILE + "." + process.pid + ".tmp";
    await fsp.writeFile(tmp, snapshot);
    await fsp.rename(tmp, DATA_FILE);
  });
  writing = p.catch(() => {});
  return p.catch(e => {
    console.error("Save failed", e);
    try { db = JSON.parse(fs.readFileSync(DATA_FILE, "utf8")); } catch {} // drop the unsaved change
    throw Object.assign(new Error("Could not save to disk. Check the Railway volume."), { status: 500 });
  });
}

/* ---------------- validation ---------------- */
const ID_RE = /^[A-Za-z0-9_-]{1,120}$/;
const isObj = v => v && typeof v === "object" && !Array.isArray(v);
const str = (v, n = 200) => typeof v === "string" ? v.slice(0, n) : "";
const num = v => (v === null || v === "" || v === undefined) ? null : (Number.isFinite(+v) ? +v : null);
function cleanGame(g) {
  if (!isObj(g) || !/^\d{4}-\d{2}-\d{2}$/.test(g.date || "")) return null;
  const sales = {};
  if (isObj(g.sales)) for (const [k, q] of Object.entries(g.sales)) if (ID_RE.test(k) && Number.isFinite(+q)) sales[k] = +q;
  const aiAdj = {};
  if (isObj(g.aiAdj)) for (const [k, f] of Object.entries(g.aiAdj)) if (ID_RE.test(k) && Number.isFinite(+f)) aiAdj[k] = Math.min(1.6, Math.max(0.4, +f));
  const out = {
    date: g.date, sport: str(g.sport, 40) || "Other", level: str(g.level, 40) || "Varsity",
    start: /^\d{2}:\d{2}$/.test(g.start || "") ? g.start : "18:00",
    end: /^\d{2}:\d{2}$/.test(g.end || "") ? g.end : "",
    opponent: str(g.opponent), venue: str(g.venue), note: str(g.note),
    tags: Array.isArray(g.tags) ? g.tags.filter(t => typeof t === "string").map(t => t.slice(0, 40)).slice(0, 20) : [],
    tempF: num(g.tempF), rain: ["none", "light", "heavy"].includes(g.rain) ? g.rain : "none",
    sales,
  };
  if (Object.keys(aiAdj).length) { out.aiAdj = aiAdj; out.aiNote = str(g.aiNote, 2000); }
  if (g.weatherSource) out.weatherSource = str(g.weatherSource, 40);
  return out;
}
function cleanItems(list) {
  if (!Array.isArray(list)) return null;
  const seen = new Set();
  return list.slice(0, 500).filter(isObj).map(it => ({
    id: ID_RE.test(it.id || "") ? it.id : "i" + crypto.randomBytes(5).toString("hex"),
    name: str(it.name, 120) || "Item", cat: str(it.cat, 30) || "snack",
    bulk: Math.max(0, num(it.bulk) ?? 0), cost: Math.max(0, num(it.cost) ?? 0), price: Math.max(0, num(it.price) ?? 0),
    onHand: Math.max(0, num(it.onHand) ?? 0), prior: Math.max(0, num(it.prior) ?? 0),
    aliases: Array.isArray(it.aliases) ? it.aliases.filter(a => typeof a === "string").map(a => a.slice(0, 120)).slice(0, 50) : [],
  })).filter(it => !seen.has(it.id) && seen.add(it.id));
}

const KEY_RE = /^[\w .&'\/()-]{1,40}$/;
function numMap(o, min, max) {
  const out = {};
  if (!isObj(o)) return null;
  for (const [k, v] of Object.entries(o)) if (KEY_RE.test(k) && k !== "__proto__" && Number.isFinite(+v)) out[k] = Math.min(max, Math.max(min, +v));
  return Object.keys(out).length ? out : null;
}
function cleanSettings(s) {
  if (!isObj(s)) return null;
  const sports = numMap(s.sports, 0.05, 5), levels = numMap(s.levels, 0.05, 5), tags = numMap(s.tags, 0.05, 5);
  const dur = numMap(s.dur, 10, 600), buffer = numMap(s.buffer, 0, 300);
  if (!sports || !levels || !tags || !dur || !buffer) return null;
  const out = {
    sports, levels, tags, dur, buffer,
    indoor: Array.isArray(s.indoor) ? s.indoor.filter(x => typeof x === "string" && KEY_RE.test(x)).slice(0, 50) : [],
    before: Math.min(600, Math.max(0, num(s.before) ?? 60)), after: Math.min(600, Math.max(0, num(s.after) ?? 60)),
  };
  if (isObj(s.location)) {
    const lat = num(s.location.lat), lon = num(s.location.lon);
    if (lat !== null && lon !== null && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) out.location = { lat, lon, name: str(s.location.name, 80) };
  }
  return out;
}

/* ---------------- auth ---------------- */
const sign = v => crypto.createHmac("sha256", SECRET).update(v).digest("base64url");
function makeToken() { const exp = String(Date.now() + SESSION_DAYS * 864e5); return exp + "." + sign(exp); }
function validToken(t) {
  if (typeof t !== "string") return false;
  const [exp, sig] = t.split(".");
  if (!exp || !sig || !(+exp > Date.now())) return false;
  const a = Buffer.from(sig), b = Buffer.from(sign(exp));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function cookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || "").split(";")) {
    const i = part.indexOf("="); if (i < 0) continue;
    const k = part.slice(0, i).trim(), v = part.slice(i + 1).trim();
    try { out[k] = decodeURIComponent(v); } catch { out[k] = v; }
  }
  return out;
}
const authed = req => validToken(cookies(req).cf_auth);
// Railway's edge appends the real client address to X-Forwarded-For, so trust only the last entry.
const clientIp = req => String(req.headers["x-forwarded-for"] || "").split(",").map(s => s.trim()).filter(Boolean).pop() || req.socket.remoteAddress || "?";
const isHttps = req => req.headers["x-forwarded-proto"] === "https";

// Guard: each address gets 5 tries per 15 minutes. A try is counted before the code is checked,
// so parallel requests cannot slip past, and a correct code clears that address's count.
// When many addresses fail at once, every check is slowed down instead of locking everyone out.
const fails = new Map(); let globalFails = [];
const WINDOW = 15 * 60e3;
function takeAttempt(ip) {
  const now = Date.now();
  globalFails = globalFails.filter(t => now - t < WINDOW);
  const mine = (fails.get(ip) || []).filter(t => now - t < WINDOW);
  if (mine.length >= 5) { fails.set(ip, mine); return false; }
  mine.push(now); fails.set(ip, mine); globalFails.push(now);
  return true;
}
const loginDelay = () => new Promise(r => setTimeout(r, Math.min(5000, 300 + globalFails.length * 50)));
setInterval(() => { const now = Date.now(); for (const [ip, l] of fails) if (!l.some(t => now - t < WINDOW)) fails.delete(ip); }, WINDOW).unref();
function codeMatches(input) {
  const a = crypto.createHash("sha256").update(String(input)).digest();
  const b = crypto.createHash("sha256").update(ACCESS_CODE).digest();
  return crypto.timingSafeEqual(a, b);
}

/* ---------------- http helpers ---------------- */
const SEC_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "same-origin",
  "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};
function send(res, status, body, type = "application/json; charset=utf-8", extra = {}) {
  const data = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", ...SEC_HEADERS, ...extra });
  res.end(data);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on("data", c => { size += c.length; if (size > MAX_BODY) { reject(Object.assign(new Error("Too large"), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}
async function readJson(req) {
  if (!/application\/json/.test(req.headers["content-type"] || "")) throw Object.assign(new Error("Expected JSON"), { status: 415 });
  try { return JSON.parse(await readBody(req)); } catch (e) { throw e.status ? e : Object.assign(new Error("Bad JSON"), { status: 400 }); }
}
// Same-origin check for state-changing requests (CSRF guard on top of SameSite cookies).
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".ico": "image/x-icon" };
async function serveFile(res, rel) {
  const file = path.join(PUBLIC, rel);
  if (!file.startsWith(PUBLIC + path.sep)) return send(res, 404, "Not found", "text/plain");
  try { const data = await fsp.readFile(file); send(res, 200, data, TYPES[path.extname(file)] || "application/octet-stream"); }
  catch { send(res, 404, "Not found", "text/plain"); }
}

/* ---------------- login page ---------------- */
function loginPage(msg = "") {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Concession Forecast</title><link rel="stylesheet" href="/login.css"></head><body>
<main><form method="post" action="/login" class="card"><h1>Concession Forecast</h1><p>Enter the access code to continue.</p>
<label for="code">Access code</label><input id="code" name="code" type="password" inputmode="numeric" autocomplete="current-password" autofocus required>
${msg ? `<p class="err" role="alert">${msg}</p>` : ""}<button>Continue</button></form></main></body></html>`;
}

/* ---------------- weather (Open-Meteo, no key) ---------------- */
const DEFAULT_LOC = { lat: 27.40, lon: -82.40, name: "Lakewood Ranch, FL" };
const wxCache = new Map();
async function weatherFor(date, start, end) {
  const loc = { ...DEFAULT_LOC, ...(db.settings?.location || {}) };
  const today = new Date(); today.setUTCHours(0, 0, 0, 0);
  const d = new Date(date + "T00:00:00Z");
  const days = Math.round((d - today) / 864e5);
  if (days > 15) return { error: "Forecast is only available up to 15 days ahead." };
  const base = days < -60 ? "https://archive-api.open-meteo.com/v1/archive" : "https://api.open-meteo.com/v1/forecast";
  const url = `${base}?latitude=${loc.lat}&longitude=${loc.lon}&start_date=${date}&end_date=${date}&hourly=temperature_2m,precipitation&temperature_unit=fahrenheit&precipitation_unit=inch&timezone=auto`;
  const key = url + (days < -2 ? "" : ":" + Math.floor(Date.now() / 36e5));
  let j = wxCache.get(key);
  if (!j) {
    const r = await fetch(url, { signal: AbortSignal.timeout(10000) });
    if (!r.ok) return { error: "Weather service returned " + r.status };
    j = await r.json();
    wxCache.set(key, j);
    if (wxCache.size > 500) wxCache.delete(wxCache.keys().next().value);
  }
  const times = j.hourly?.time || [], temps = j.hourly?.temperature_2m || [], rain = j.hourly?.precipitation || [];
  const sh = parseInt(start, 10), eh = end ? parseInt(end, 10) : sh + 2;
  const idx = times.map((t, i) => [parseInt(t.slice(11, 13), 10), i]).filter(([h]) => h >= sh - 1 && h <= eh + 1).map(([, i]) => i);
  const T = idx.map(i => temps[i]).filter(v => v != null), P = idx.map(i => rain[i]).filter(v => v != null);
  if (!T.length) return { error: "No weather data for that date yet." };
  const tempF = Math.round(Math.max(...T));
  const precipIn = Math.round(P.reduce((a, b) => a + b, 0) * 100) / 100;
  // Game end in UTC, from the location's own offset, decides observed vs forecast.
  const endUtc = Date.parse(`${date}T${String(Math.min(23, eh)).padStart(2, "0")}:00:00Z`) - (j.utc_offset_seconds || 0) * 1000;
  return { tempF, precipIn, rain: precipIn >= 0.25 ? "heavy" : precipIn >= 0.04 ? "light" : "none", source: endUtc < Date.now() ? "observed" : "forecast", location: loc.name };
}

/* ---------------- AI review ---------------- */
const anthropic = process.env.ANTHROPIC_API_KEY ? new Anthropic() : null;
const AI_SCHEMA = {
  type: "object", additionalProperties: false, required: ["summary", "adjustments"],
  properties: {
    summary: { type: "string" },
    adjustments: { type: "array", items: { type: "object", additionalProperties: false, required: ["item", "factor", "reason"],
      properties: { item: { type: "string" }, factor: { type: "number" }, reason: { type: "string" } } } },
  },
};
const AI_SYSTEM = `You review inventory forecasts for a high school concession stand in Florida. You get one upcoming game, the model's per-item forecast with confidence, and the most similar past games with actual units sold.
Suggest corrections only where there is a clear reason: weather, the kind of event, the likely crowd, an item that clearly over- or under-sells versus the forecast in similar past games. Leave items that look right alone. Factors must be between 0.6 and 1.5. Use item names exactly as given.
The summary is two or three plain sentences for the person running the stand: what drives demand at this game and the biggest risk.`;
async function aiReview(payload) {
  const msg = await anthropic.beta.messages.create({
    model: AI_MODEL,
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "medium", format: { type: "json_schema", schema: AI_SCHEMA } },
    system: AI_SYSTEM,
    messages: [{ role: "user", content: JSON.stringify(payload) }],
  });
  if (msg.stop_reason === "refusal") return { error: "The AI declined to review this forecast." };
  if (msg.stop_reason === "max_tokens") return { error: "The AI response was cut off. Try again." };
  const text = msg.content.filter(b => b.type === "text").map(b => b.text).join("");
  let out; try { out = JSON.parse(text); } catch { return { error: "The AI returned an unreadable answer. Try again." }; }
  const names = new Set((payload.forecast || []).map(r => r.item));
  return {
    summary: str(out.summary, 2000),
    adjustments: (Array.isArray(out.adjustments) ? out.adjustments : []).filter(a => names.has(a.item) && Number.isFinite(+a.factor))
      .map(a => ({ item: a.item, factor: Math.min(1.5, Math.max(0.6, +a.factor)), reason: str(a.reason, 300) })),
  };
}

/* ---------------- router ---------------- */
async function handle(req, res) {
  const url = new URL(req.url, "http://x");
  const p = url.pathname, m = req.method;

  if (p === "/healthz") return send(res, 200, { ok: true });
  if (p === "/login.css") return serveFile(res, "login.css");
  if (p === "/favicon.ico") return send(res, 204, "", "text/plain");

  if (p === "/login") {
    if (m === "GET") return authed(req) ? send(res, 302, "", "text/plain", { Location: "/" }) : send(res, 200, loginPage(), "text/html; charset=utf-8");
    if (m === "POST") {
      if (!sameOrigin(req)) return send(res, 403, "Forbidden", "text/plain");
      const ip = clientIp(req);
      const code = new URLSearchParams(await readBody(req)).get("code") || "";
      if (!takeAttempt(ip)) return send(res, 429, loginPage("Too many wrong codes. Wait 15 minutes and try again."), "text/html; charset=utf-8");
      await loginDelay();
      if (!codeMatches(code)) return send(res, 401, loginPage("That code is not right."), "text/html; charset=utf-8");
      fails.delete(ip);
      const cookie = `cf_auth=${makeToken()}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${isHttps(req) ? "; Secure" : ""}`;
      return send(res, 303, "", "text/plain", { Location: "/", "Set-Cookie": cookie });
    }
  }
  if (p === "/logout" && m === "POST") {
    return send(res, 303, "", "text/plain", { Location: "/login", "Set-Cookie": "cf_auth=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0" });
  }

  if (!authed(req)) {
    if (p.startsWith("/api/")) return send(res, 401, { error: "Not signed in" });
    return send(res, 302, "", "text/plain", { Location: "/login" });
  }

  if (!p.startsWith("/api/")) {
    if (m !== "GET") return send(res, 405, "Method not allowed", "text/plain");
    if (p === "/" || p === "/index.html") return serveFile(res, "index.html");
    if (/^\/[a-z0-9-]+\.(js|css)$/.test(p)) return serveFile(res, p.slice(1));
    return send(res, 404, "Not found", "text/plain");
  }

  if (m !== "GET" && !sameOrigin(req)) return send(res, 403, { error: "Forbidden" });

  if (p === "/api/state" && m === "GET") return send(res, 200, { items: db.items, settings: db.settings, games: Object.entries(db.games).map(([id, g]) => ({ id, ...g })) });
  if (p === "/api/config" && m === "GET") return send(res, 200, { ai: !!anthropic, location: { ...DEFAULT_LOC, ...(db.settings?.location || {}) } });

  if (p === "/api/items" && m === "PUT") {
    const list = cleanItems((await readJson(req)).list);
    if (!list) return send(res, 400, { error: "Expected a list of items" });
    db.items = list; await persist(); return send(res, 200, { items: list });
  }
  if (p === "/api/settings" && m === "PUT") {
    const s = cleanSettings((await readJson(req)).settings);
    if (!s) return send(res, 400, { error: "Those settings are not valid." });
    db.settings = s; await persist(); return send(res, 200, { settings: s });
  }
  if (p === "/api/games/batch" && m === "POST") {
    const body = await readJson(req);
    if (!Array.isArray(body.games) || body.games.length > 2000) return send(res, 400, { error: "Expected games" });
    const saved = [];
    for (const g of body.games) { const id = g?.id; const c = cleanGame(g); if (ID_RE.test(id || "") && c) { db.games[id] = c; saved.push({ id, ...c }); } }
    await persist(); return send(res, 200, { games: saved });
  }
  const gm = p.match(/^\/api\/games\/([A-Za-z0-9_-]{1,120})$/);
  if (gm && m === "PUT") {
    const c = cleanGame((await readJson(req)).game);
    if (!c) return send(res, 400, { error: "Bad game" });
    if (!db.games[gm[1]] && Object.keys(db.games).length >= 5000) return send(res, 400, { error: "Too many games" });
    db.games[gm[1]] = c; await persist(); return send(res, 200, { game: { id: gm[1], ...c } });
  }
  if (gm && m === "DELETE") { delete db.games[gm[1]]; await persist(); return send(res, 200, { ok: true }); }

  if (p === "/api/weather" && m === "GET") {
    const date = url.searchParams.get("date") || "", start = url.searchParams.get("start") || "18:00", end = url.searchParams.get("end") || "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(start) || (end && !/^\d{2}:\d{2}$/.test(end))) return send(res, 400, { error: "Bad date or time" });
    try { const w = await weatherFor(date, start, end); return send(res, w.error ? 422 : 200, w); }
    catch (e) { console.error("weather", e); return send(res, 502, { error: "Weather service could not be reached." }); }
  }

  if (p === "/api/ai" && m === "POST") {
    if (!anthropic) return send(res, 503, { error: "AI review is off. Add ANTHROPIC_API_KEY in Railway to turn it on." });
    const payload = await readJson(req);
    if (!isObj(payload) || JSON.stringify(payload).length > 200000) return send(res, 400, { error: "Bad request" });
    try { const r = await aiReview(payload); return send(res, r.error ? 502 : 200, r); }
    catch (e) {
      console.error("ai", e?.status, e?.message);
      if (e instanceof Anthropic.RateLimitError) return send(res, 429, { error: "Too many AI requests. Try again in a minute." });
      if (e instanceof Anthropic.AuthenticationError) return send(res, 502, { error: "The Anthropic API key was rejected. Check ANTHROPIC_API_KEY in Railway." });
      return send(res, 502, { error: "AI review failed. Try again." });
    }
  }

  return send(res, 404, { error: "Not found" });
}

const server = http.createServer((req, res) => {
  handle(req, res).catch(e => {
    if (!e.status) console.error(e);
    if (!res.headersSent) send(res, e.status || 500, { error: e.status ? e.message : "Server error" });
  });
});
server.listen(PORT, () => console.log(`Concession Forecast on :${PORT}, data in ${DATA_DIR}`));
for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => { server.close(); writing.finally(() => process.exit(0)); });
