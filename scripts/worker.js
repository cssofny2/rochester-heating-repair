// Rochester Heating Repair — Worker entry.
// www -> apex 301, everything else served from Workers Static Assets.
// Two defensive jobs:
//  1. Content-Type repair: assets stored without a proper MIME type come
//     back as application/octet-stream (or with no type), which — combined
//     with X-Content-Type-Options: nosniff — makes browsers download pages
//     instead of rendering them. Deploys upload each file with its correct
//     type; this is the safety net if a bad type ever slips through.
//  2. Security headers: the same set the site's _headers file declares,
//     applied here so they are present on every response.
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

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.hostname.startsWith("www.")) {
      url.hostname = url.hostname.slice(4);
      return Response.redirect(url.toString(), 301);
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
