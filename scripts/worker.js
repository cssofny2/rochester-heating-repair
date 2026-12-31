// Rochester Heating Repair — Worker entry.
// www -> apex 301, everything else served from Workers Static Assets.
// Three jobs:
//  1. Content-Type repair: assets stored without a proper MIME type come
//     back as application/octet-stream (or with no type), which — combined
//     with X-Content-Type-Options: nosniff — makes browsers download pages
//     instead of rendering them. Deploys upload each file with its correct
//     type; this is the safety net if a bad type ever slips through.
//  2. Security headers: the same set the site's _headers file declares,
//     applied here so they are present on every response.
//  3. POST /api/identify: one Workers AI vision pass over a troubleshooter
//     photo to read the furnace / rating plate (brand, model, serial, fuel,
//     configuration, venting, age cues, filter). Returns strict, sanitized
//     JSON only — raw model text never reaches the client. Photos are
//     processed in memory and never stored.
const MIME = {
  html: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "application/javascript; charset=utf-8",
  xml: "application/xml; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  webp: "image/webp",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  svg: "image/svg+xml",
  ico: "image/x-icon",
  webmanifest: "application/manifest+json",
  json: "application/json; charset=utf-8"
};

const SECURITY = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-frame-options": "SAMEORIGIN",
  "strict-transport-security": "max-age=31536000; includeSubDomains",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
  "content-security-policy": "default-src 'self'; script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data:; connect-src 'self' https://cloudflareinsights.com; object-src 'none'; base-uri 'self'; form-action 'self' mailto:; frame-ancestors 'self'"
};

/* ---------------- /api/identify ---------------- */

const AI_MODEL = "@cf/meta/llama-3.2-11b-vision-instruct";
const MAX_IMAGE_BYTES = 1500000;      // client downscales to <=1280px JPEG (~<600 KB)
const MAX_B64_CHARS = 2200000;         // base64 ceiling for the same cap
const RL_LIMIT = 12;                   // soft per-IP allowance per window, per isolate
const RL_WINDOW_MS = 10 * 60 * 1000;
const rlHits = new Map();              // ip -> [timestamps] (best-effort, in-isolate only)

const IDENTIFY_PROMPT = [
  "You are reading a homeowner's photo of a residential furnace or its rating plate (nameplate).",
  "Extract ONLY what is actually visible in the photo. If a value is not visible or not legible, use null for it — never guess a model or serial number.",
  "Respond with ONLY a JSON object, no other text, in exactly this shape:",
  '{"brand": string|null, "model": string|null, "serial": string|null,',
  ' "fuel": "Natural gas"|"Propane"|"Oil"|"Electric"|null,',
  ' "configuration": "Upflow"|"Downflow"|"Horizontal"|null,',
  ' "venting": "Metal flue"|"PVC condensing"|null,',
  ' "age_cues": string|null, "filter": string|null,',
  ' "confidence": {"brand": "high"|"medium"|"low", "model": "high"|"medium"|"low", "serial": "high"|"medium"|"low", "fuel": "high"|"medium"|"low", "configuration": "high"|"medium"|"low", "venting": "high"|"medium"|"low"},',
  ' "summary": string}',
  "Field notes: brand = manufacturer name printed on the unit or plate (e.g. Carrier, Trane, Lennox, Goodman).",
  "model / serial = copy the characters exactly as printed on the rating plate.",
  "fuel = fuel type if printed on the plate or clearly identifiable.",
  "configuration = which way the unit sits and blows: Upflow (vertical, air out the top), Downflow (vertical, air out the bottom), Horizontal (lying on its side, usually attic/crawlspace).",
  "venting = \"Metal flue\" for a round metal exhaust pipe, \"PVC condensing\" for white PVC plastic exhaust/intake pipes.",
  "age_cues = anything visible that hints at age — a manufacture date printed on the plate counts (report it, e.g. \"Manufactured 09/2019\"), as do an inspection sticker year or obvious wear — short phrase, or null.",
  "filter = filter slot location and filter size if printed or visible (e.g. \"16x25x1, bottom slot\"), or null.",
  "confidence = per-field: high if printed/legible, medium if partly legible or inferred from clear visual cues, low if weak.",
  "summary = ONE plain-English sentence describing what the photo shows, written for a homeowner."
].join("\n");

function jsonResponse(obj, status) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
}

function rateLimited(ip) {
  const now = Date.now();
  const arr = (rlHits.get(ip) || []).filter(function (t) { return now - t < RL_WINDOW_MS; });
  if (arr.length >= RL_LIMIT) { rlHits.set(ip, arr); return true; }
  arr.push(now);
  rlHits.set(ip, arr);
  if (rlHits.size > 500) { // keep the map from growing without bound
    for (const k of rlHits.keys()) { if (k !== ip) rlHits.delete(k); if (rlHits.size <= 250) break; }
  }
  return false;
}

function cleanStr(v, max) {
  if (typeof v !== "string") return null;
  v = v.replace(/[<>\u0000-\u001f\u007f]/g, "").trim().slice(0, max);
  return v ? v : null;
}
function cleanEnum(v, allowed) {
  return (typeof v === "string" && allowed.indexOf(v) !== -1) ? v : null;
}
function cleanConf(v) {
  return (v === "high" || v === "medium" || v === "low") ? v : "low";
}

function sanitizeReading(raw) {
  const conf = (raw && typeof raw.confidence === "object" && raw.confidence) || {};
  return {
    brand: cleanStr(raw.brand, 60),
    model: cleanStr(raw.model, 80),
    serial: cleanStr(raw.serial, 80),
    fuel: cleanEnum(raw.fuel, ["Natural gas", "Propane", "Oil", "Electric"]),
    configuration: cleanEnum(raw.configuration, ["Upflow", "Downflow", "Horizontal"]),
    venting: cleanEnum(raw.venting, ["Metal flue", "PVC condensing"]),
    age_cues: cleanStr(raw.age_cues, 160),
    filter: cleanStr(raw.filter, 120),
    confidence: {
      brand: cleanConf(conf.brand), model: cleanConf(conf.model),
      serial: cleanConf(conf.serial), fuel: cleanConf(conf.fuel),
      configuration: cleanConf(conf.configuration), venting: cleanConf(conf.venting)
    },
    summary: cleanStr(raw.summary, 300) || "We could not read this photo clearly."
  };
}

async function handleIdentify(request, env) {
  if (request.method !== "POST") return jsonResponse({ ok: false, error: "method_not_allowed" }, 405);
  if (!env.AI || typeof env.AI.run !== "function") {
    return jsonResponse({ ok: false, error: "ai_unavailable" }, 503);
  }
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  if (rateLimited(ip)) return jsonResponse({ ok: false, error: "rate_limited" }, 429);

  // Body: JSON {"image": "<data URL or base64>"} or raw image bytes.
  let bytes = null;
  const ct = (request.headers.get("content-type") || "").toLowerCase();
  try {
    if (ct.indexOf("application/json") !== -1) {
      const body = await request.json();
      if (!body || typeof body.image !== "string") return jsonResponse({ ok: false, error: "bad_request" }, 400);
      let b64 = body.image.trim();
      const comma = b64.indexOf(",");
      if (b64.slice(0, 5) === "data:" && comma !== -1) b64 = b64.slice(comma + 1);
      if (!b64 || b64.length > MAX_B64_CHARS) return jsonResponse({ ok: false, error: "too_large" }, 413);
      const bin = atob(b64);
      bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    } else if (ct.indexOf("image/") === 0) {
      const buf = await request.arrayBuffer();
      if (buf.byteLength > MAX_IMAGE_BYTES) return jsonResponse({ ok: false, error: "too_large" }, 413);
      bytes = new Uint8Array(buf);
    } else {
      return jsonResponse({ ok: false, error: "unsupported_media_type" }, 415);
    }
  } catch (e) {
    return jsonResponse({ ok: false, error: "bad_image" }, 400);
  }
  if (!bytes || bytes.length < 100) return jsonResponse({ ok: false, error: "bad_image" }, 400);
  if (bytes.length > MAX_IMAGE_BYTES) return jsonResponse({ ok: false, error: "too_large" }, 413);
  // Magic bytes: JPEG (FFD8FF) or PNG (89504E47) only.
  const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const isPng = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  if (!isJpeg && !isPng) return jsonResponse({ ok: false, error: "bad_image" }, 400);

  let result;
  const runArgs = { image: Array.from(bytes), prompt: IDENTIFY_PROMPT, max_tokens: 600 };
  try {
    result = await env.AI.run(AI_MODEL, runArgs);
  } catch (e) {
    // One-time gate: Llama models require the account to accept the model
    // license once (error 5016) by submitting the prompt "agree". The
    // acceptance for this account was performed during setup under the site
    // owner's approval; this branch only re-runs that acceptance if the
    // account state is ever reset, then retries the real request once.
    if (String((e && e.message) || e).indexOf("5016") === -1) {
      return jsonResponse({ ok: false, error: "ai_error" }, 502);
    }
    try { await env.AI.run(AI_MODEL, { prompt: "agree" }); } catch (agreeErr) { /* the agree call itself answers 5016 with a thank-you once recorded */ }
    try { result = await env.AI.run(AI_MODEL, runArgs); }
    catch (e2) { return jsonResponse({ ok: false, error: "ai_error" }, 502); }
  }
  // The binding returns { response: "..." } for most models; this vision
  // model returns an OpenAI-style chat completion — accept both shapes.
  let text = "";
  if (result && typeof result.response === "string") text = result.response;
  else if (result && result.choices && result.choices[0] && result.choices[0].message &&
           typeof result.choices[0].message.content === "string") text = result.choices[0].message.content;
  const start = text.indexOf("{"), end = text.lastIndexOf("}");
  if (start === -1 || end <= start) return jsonResponse({ ok: false, error: "unreadable" }, 502);
  let parsed;
  try { parsed = JSON.parse(text.slice(start, end + 1)); }
  catch (e) { return jsonResponse({ ok: false, error: "unreadable" }, 502); }
  return jsonResponse({ ok: true, model: AI_MODEL, reading: sanitizeReading(parsed) });
}

/* ---------------- main fetch ---------------- */

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.hostname.startsWith("www.")) {
      url.hostname = url.hostname.slice(4);
      return Response.redirect(url.toString(), 301);
    }
    if (url.pathname === "/api/identify") {
      const out = await handleIdentify(request, env);
      for (const [k, v] of Object.entries(SECURITY)) {
        if (!out.headers.has(k)) out.headers.set(k, v);
      }
      return out;
    }
    const res = await env.ASSETS.fetch(request);
    const out = new Response(res.body, res);
    const type = res.headers.get("content-type") || "";
    if (!type || type.includes("application/octet-stream")) {
      const path = url.pathname;
      const ext = path.includes(".") ? path.split(".").pop().toLowerCase() : "";
      const fixed = MIME[ext] || (ext ? null : MIME.html);
      if (fixed) out.headers.set("content-type", fixed);
    }
    for (const [k, v] of Object.entries(SECURITY)) {
      if (!out.headers.has(k)) out.headers.set(k, v);
    }
    return out;
  }
};
