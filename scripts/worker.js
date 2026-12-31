// Rochester Heating Repair — Worker entry.
// www -> apex 301, everything else served from Workers Static Assets.
// SEO groundwork (Dec 31, 2026): HTTP -> HTTPS 301, slashless -> slash 301,
// and POST /api/lead (lead form storage + notification). See docs/SEO-GROUNDWORK.md.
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
  "content-security-policy": "default-src 'self'; script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com https://www.googletagmanager.com; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: https://*.google-analytics.com https://*.googletagmanager.com; connect-src 'self' https://cloudflareinsights.com https://*.google-analytics.com https://*.analytics.google.com https://*.googletagmanager.com; object-src 'none'; base-uri 'self'; form-action 'self' mailto:; frame-ancestors 'self'"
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

/* ---------------- /api/lead ---------------- */
// Lead form endpoint for /contact/ and the short forms on the service pages.
// Accepts POST (JSON, urlencoded, or multipart), validates, drops honeypot hits,
// stores the lead in the LEADS KV namespace, and emails a notification through
// Resend when RESEND_API_KEY is configured. See docs/SEO-GROUNDWORK.md.
//
// Bindings / variables (wrangler.jsonc + Worker secrets):
//   LEADS             KV namespace binding (required to store leads)
//   RESEND_API_KEY    secret (optional; without it leads are stored but not emailed)
//   LEAD_NOTIFY_TO    plain var or secret, comma-separated recipients (optional)
//   LEAD_FROM_EMAIL   plain var, e.g. "Rochester Heating Repair <leads@rochesterheatingrepair.com>"
//                     (the domain must be verified in Resend)
//   LEAD_RETENTION_DAYS  optional, default 730 (KV expirationTtl)

const LEAD_MAX_BODY = 20000;
const LEAD_RL_LIMIT = 6;                  // submissions per IP per window, per isolate
const LEAD_RL_WINDOW_MS = 10 * 60 * 1000;
const leadHits = new Map();
const UTM_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "gclid"];

function leadRateLimited(ip) {
  const now = Date.now();
  const arr = (leadHits.get(ip) || []).filter(function (t) { return now - t < LEAD_RL_WINDOW_MS; });
  if (arr.length >= LEAD_RL_LIMIT) { leadHits.set(ip, arr); return true; }
  arr.push(now);
  leadHits.set(ip, arr);
  if (leadHits.size > 500) {
    for (const k of leadHits.keys()) { if (k !== ip) leadHits.delete(k); if (leadHits.size <= 250) break; }
  }
  return false;
}

function leadClean(v, max) {
  if (typeof v !== "string") return "";
  return v.replace(/[<>\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, max);
}

function leadEscape(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

async function readLeadBody(request) {
  const type = (request.headers.get("content-type") || "").toLowerCase();
  const len = parseInt(request.headers.get("content-length") || "0", 10);
  if (len > LEAD_MAX_BODY) return null;
  if (type.includes("application/json")) {
    const text = await request.text();
    if (text.length > LEAD_MAX_BODY) return null;
    try { const o = JSON.parse(text); return (o && typeof o === "object") ? o : null; } catch (e) { return null; }
  }
  if (type.includes("application/x-www-form-urlencoded") || type.includes("multipart/form-data")) {
    const fd = await request.formData();
    const o = {};
    for (const [k, v] of fd.entries()) { if (typeof v === "string") o[k] = v; }
    return o;
  }
  return null;
}

async function notifyLead(env, lead) {
  if (!env.RESEND_API_KEY || !env.LEAD_NOTIFY_TO || !env.LEAD_FROM_EMAIL) return "not_configured";
  const rows = [
    ["Name", lead.name], ["Phone", lead.phone], ["Town", lead.town], ["Service", lead.service],
    ["Details", lead.message], ["Page", lead.page], ["Referrer", lead.referrer],
    ["Source", UTM_KEYS.map(function (k) { return lead[k] ? k + "=" + lead[k] : ""; }).filter(Boolean).join(", ")],
    ["Received", lead.received_at + " (UTC)"], ["Lead ID", lead.id]
  ];
  const text = rows.map(function (r) { return r[0] + ": " + (r[1] || "-"); }).join("\n");
  const html = "<h2>New heating request</h2><table>" + rows.map(function (r) {
    return "<tr><td><strong>" + r[0] + "</strong></td><td>" + leadEscape(r[1] || "-").replace(/\n/g, "<br>") + "</td></tr>";
  }).join("") + "</table>";
  const to = String(env.LEAD_NOTIFY_TO).split(",").map(function (s) { return s.trim(); }).filter(Boolean);
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "authorization": "Bearer " + env.RESEND_API_KEY, "content-type": "application/json" },
      body: JSON.stringify({
        from: env.LEAD_FROM_EMAIL,
        to: to,
        subject: "New lead: " + (lead.service || "Heating request") + " - " + (lead.town || "town not given") + " - " + lead.name,
        text: text,
        html: html
      })
    });
    return res.ok ? "sent" : "failed_" + res.status;
  } catch (e) {
    return "failed";
  }
}

async function handleLead(request, env) {
  if (request.method === "GET" || request.method === "HEAD") {
    return jsonResponse({ ok: true, endpoint: "/api/lead", storage: env.LEADS ? "kv" : "unbound" }, 200);
  }
  if (request.method !== "POST") return jsonResponse({ ok: false, error: "method_not_allowed" }, 405);

  // Same-origin only: browsers send Origin on POST.
  const origin = request.headers.get("origin");
  if (origin) {
    let host = "";
    try { host = new URL(origin).hostname; } catch (e) { host = ""; }
    const self = new URL(request.url).hostname;
    const local = host === "localhost" || host === "127.0.0.1";
    if (host !== self && host !== "rochesterheatingrepair.com" && host !== "www.rochesterheatingrepair.com" && !local) {
      return jsonResponse({ ok: false, error: "forbidden" }, 403);
    }
  }

  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  if (leadRateLimited(ip)) return jsonResponse({ ok: false, error: "rate_limited" }, 429);

  const body = await readLeadBody(request);
  if (!body) return jsonResponse({ ok: false, error: "bad_request" }, 400);

  // Honeypot: real visitors never see or fill "company_website". Pretend success.
  if (leadClean(body.company_website, 200)) return jsonResponse({ ok: true }, 200);

  const name = leadClean(body.name, 80);
  const phoneRaw = leadClean(body.phone, 30);
  const digits = phoneRaw.replace(/\D/g, "");
  const town = leadClean(body.town, 60);
  const service = leadClean(body.service || body.need, 80);
  const message = leadClean(body.message, 2000);
  const errors = {};
  if (name.length < 2) errors.name = "Please enter your name.";
  const validPhone = digits.length === 10 || (digits.length === 11 && digits.charAt(0) === "1");
  if (!validPhone) errors.phone = "Please enter a 10-digit phone number.";
  if (Object.keys(errors).length) return jsonResponse({ ok: false, error: "validation", fields: errors }, 400);

  const now = new Date();
  const lead = {
    id: now.toISOString().replace(/[-:.TZ]/g, "") + "-" + crypto.randomUUID().slice(0, 8),
    received_at: now.toISOString(),
    name: name,
    phone: phoneRaw,
    phone_digits: digits.length === 11 ? digits.slice(1) : digits,
    town: town,
    service: service,
    message: message,
    page: leadClean(body.page, 300),
    referrer: leadClean(body.referrer, 300),
    form: leadClean(body.form, 40),
    user_agent: leadClean(request.headers.get("user-agent") || "", 200),
    country: leadClean(request.headers.get("cf-ipcountry") || "", 4)
  };
  for (const k of UTM_KEYS) lead[k] = leadClean(body[k], 150);

  if (!env.LEADS) {
    console.log("lead rejected: LEADS KV binding missing");
    return jsonResponse({ ok: false, error: "storage_unavailable" }, 503);
  }
  const days = parseInt(env.LEAD_RETENTION_DAYS || "730", 10);
  const ttl = (days > 0 ? days : 730) * 86400;
  try {
    await env.LEADS.put("lead:" + lead.id, JSON.stringify(lead), {
      expirationTtl: ttl,
      metadata: { received_at: lead.received_at, town: lead.town, service: lead.service, page: lead.page, utm_source: lead.utm_source }
    });
  } catch (e) {
    console.log("lead store failed", String(e));
    return jsonResponse({ ok: false, error: "storage_failed" }, 500);
  }

  const notified = await notifyLead(env, lead);
  if (notified !== "sent") console.log("lead " + lead.id + " stored; notification: " + notified);
  return jsonResponse({ ok: true, id: lead.id }, 200);
}

/* ---------------- main fetch ---------------- */

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // HTTP -> HTTPS, permanent. (Belt and braces with Cloudflare "Always Use HTTPS".)
    if (url.protocol === "http:" && url.hostname !== "localhost" && url.hostname !== "127.0.0.1") {
      url.protocol = "https:";
      return Response.redirect(url.toString(), 301);
    }
    if (url.hostname.startsWith("www.")) {
      url.hostname = url.hostname.slice(4);
      return Response.redirect(url.toString(), 301);
    }
    if (url.pathname === "/api/lead" || url.pathname === "/api/lead/") {
      const out = await handleLead(request, env);
      for (const [k, v] of Object.entries(SECURITY)) {
        if (!out.headers.has(k)) out.headers.set(k, v);
      }
      return out;
    }
    if (url.pathname === "/api/identify") {
      const out = await handleIdentify(request, env);
      for (const [k, v] of Object.entries(SECURITY)) {
        if (!out.headers.has(k)) out.headers.set(k, v);
      }
      return out;
    }
    const res = await env.ASSETS.fetch(request);
    // Static assets answer slashless directory URLs (/furnace-repair) with a
    // temporary 307 to the trailing-slash URL. Make that permanent (301).
    if ((res.status === 307 || res.status === 302) && (request.method === "GET" || request.method === "HEAD")) {
      const loc = res.headers.get("location");
      if (loc) {
        const target = new URL(loc, url);
        if (target.hostname === url.hostname && target.pathname === url.pathname + "/" && target.search === url.search) {
          const h = new Headers(res.headers);
          h.set("location", target.pathname + target.search);
          return new Response(null, { status: 301, headers: h });
        }
      }
    }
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
