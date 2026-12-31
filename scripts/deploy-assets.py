#!/usr/bin/env python3
"""Deploy rochester-heating-repair via the Cloudflare Workers Assets API.

Run inside mantis-vm:  source ~/.config/cloudflare/env && python3 scripts/deploy-assets.py
Replicates the existing Worker exactly (same worker.js module, compatibility date,
observability, assets config) and publishes a new version at 100%.
Prints the previous version id first so a rollback deploy is one call away.
"""
import base64, hashlib, json, os, sys, urllib.request, uuid

ACCT = os.environ["CLOUDFLARE_ACCOUNT_ID"]
TOK = os.environ["CLOUDFLARE_API_TOKEN"]
SCRIPT = "rochester-heating-repair"
BASE = f"https://api.cloudflare.com/client/v4/accounts/{ACCT}"
SITE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SKIP = {".git", ".github", "README.md", "AGENTS.md", "wrangler.jsonc",
        ".assetsignore", ".gitignore", "node_modules", ".wrangler", "docs", "scripts",
        # Held draft: /boiler-repair/ stays unpublished until Mike confirms the
        # partner services boilers (also listed in .assetsignore).
        "boiler-repair"}

def call(method, url, data=None, ctype="application/json", token=None, raw=False):
    headers = {"Authorization": f"Bearer {token or TOK}"}
    body = data
    if data is not None and ctype == "application/json" and not isinstance(data, (bytes,)):
        body = json.dumps(data).encode()
        headers["Content-Type"] = "application/json"
    elif ctype:
        headers["Content-Type"] = ctype
    req = urllib.request.Request(url, data=body, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            b = r.read()
            return b if raw else json.loads(b)
    except urllib.error.HTTPError as e:
        print("API ERROR", method, url, e.code, e.read().decode(errors="replace")[:1200])
        raise

def multipart(parts):
    """parts: list of (name, filename_or_None, content_bytes, content_type)"""
    boundary = "----deploy" + uuid.uuid4().hex
    out = []
    for name, filename, content, ctype in parts:
        disp = f'Content-Disposition: form-data; name="{name}"'
        if filename:
            disp += f'; filename="{filename}"'
        out.append(f"--{boundary}\r\n{disp}\r\nContent-Type: {ctype}\r\n\r\n".encode())
        out.append(content if isinstance(content, bytes) else content.encode())
        out.append(b"\r\n")
    out.append(f"--{boundary}--\r\n".encode())
    return b"".join(out), f"multipart/form-data; boundary={boundary}"

# 1) Current deployment (for rollback reference)
deps = call("GET", f"{BASE}/workers/scripts/{SCRIPT}/deployments")
cur = deps["result"]["deployments"][0]
print("CURRENT:", cur["id"], [(v["version_id"], v["percentage"]) for v in cur["versions"]])

# 2) Worker module: prefer the repo copy (scripts/worker.js) so code fixes
# ship with the site; fall back to reusing the currently deployed module.
wpath = os.path.join(SITE, "scripts", "worker.js")
if os.path.exists(wpath):
    worker_js = open(wpath, "rb").read()
    print("worker.js from repo:", len(worker_js), "bytes")
else:
    s = call("GET", f"{BASE}/workers/scripts/{SCRIPT}", ctype=None, raw=True)
    text = s.decode(errors="replace")
    start = text.find("export default")
    end = text.find("\n--", start)
    worker_js = text[start:end].strip().encode()
    print("worker.js reused from deployment:", len(worker_js), "bytes")
assert b"export default" in worker_js, "could not load worker.js"

# 3) Manifest of publishable files
# Each file's MIME type travels with its upload part: the Assets service
# stores it and serves it back. Uploading every part as
# application/octet-stream is what made browsers download the pages
# (with nosniff set, they will not sniff past a wrong type).
MIME = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".xml": "application/xml; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
    ".webp": "image/webp",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".webmanifest": "application/manifest+json",
    ".json": "application/json; charset=utf-8",
}
manifest, files, mimes = {}, {}, {}
for dirpath, dirnames, filenames in os.walk(SITE):
    dirnames[:] = [d for d in dirnames if d not in SKIP]
    for fn in filenames:
        if fn in SKIP:
            continue
        full = os.path.join(dirpath, fn)
        rel = "/" + os.path.relpath(full, SITE).replace(os.sep, "/")
        data = open(full, "rb").read()
        # Workers Assets manifest hash = first 32 hex chars of the SHA-256 digest
        manifest[rel] = {"hash": hashlib.sha256(data).hexdigest()[:32], "size": len(data)}
        files[rel] = data
        mimes[rel] = MIME.get(os.path.splitext(fn)[1].lower(), "application/octet-stream")
print("manifest files:", len(manifest))

# 4) Upload session
sess = call("POST", f"{BASE}/workers/scripts/{SCRIPT}/assets-upload-session", {"manifest": manifest})
res = sess["result"]
jwt = res["jwt"]
buckets = res.get("buckets") or []
by_hash = {manifest[p]["hash"]: (files[p], mimes[p]) for p in manifest}
need = [h for bucket in buckets for h in bucket]
print("files to upload:", len(need))
for bucket in buckets:
    parts = [(h, None, base64.b64encode(by_hash[h][0]), by_hash[h][1]) for h in bucket]
    body, ctype = multipart(parts)
    up = call("POST", f"{BASE}/workers/assets/upload?base64=true", body, ctype, token=jwt)
    # Intermediate buckets return an empty result; only the final bucket
    # response carries the completion JWT.
    if up["result"].get("jwt"):
        jwt = up["result"]["jwt"]
    print("bucket uploaded:", len(bucket), "files")

# 4b) Bindings. Start from ASSETS + AI, then carry over any other bindings that
# are already on the deployed version (for example the LEADS KV namespace and the
# lead-notification variables/secrets added for POST /api/lead), so a deploy from
# this script never silently removes them. Optionally add/replace the LEADS KV
# binding with LEADS_KV_NAMESPACE_ID=<namespace id>. See docs/SEO-GROUNDWORK.md.
base_bindings = [{"name": "ASSETS", "type": "assets"},
                 {"name": "AI", "type": "ai"}]
extra_bindings = []
try:
    cur_vid = cur["versions"][0]["version_id"]
    cur_ver = call("GET", f"{BASE}/workers/scripts/{SCRIPT}/versions/{cur_vid}")
    for b in (cur_ver["result"].get("resources") or {}).get("bindings") or []:
        if b.get("name") in ("ASSETS", "AI"):
            continue
        if b.get("type") == "secret_text":
            # Secret values are never returned by the API; inherit them instead.
            extra_bindings.append({"name": b["name"], "type": "inherit", "version_id": cur_vid})
        else:
            extra_bindings.append(b)
except Exception as e:  # keep deploying, but say so loudly
    print("WARNING: could not read current bindings; deploying with ASSETS + AI only:", e)
kv_id = os.environ.get("LEADS_KV_NAMESPACE_ID")
if kv_id:
    extra_bindings = [b for b in extra_bindings if b.get("name") != "LEADS"]
    extra_bindings.append({"name": "LEADS", "type": "kv_namespace", "namespace_id": kv_id})
print("BINDINGS:", [b["name"] for b in base_bindings + extra_bindings])

# 5) New version with the same script + assets config
metadata = {
    "main_module": "worker.js",
    "compatibility_date": "2026-10-19",
    "observability": {"enabled": True},
    # The versions endpoint does NOT auto-create the ASSETS binding from the
    # assets key — without this explicit binding, env.ASSETS is undefined and
    # the worker throws (error 1101) on any path the assets layer misses.
    # The AI binding powers POST /api/identify (troubleshooter photo reading).
    "bindings": base_bindings + extra_bindings,
    "assets": {"jwt": jwt, "config": {"html_handling": "auto-trailing-slash",
                                      "not_found_handling": "404-page"}},
}
body, ctype = multipart([
    ("metadata", None, json.dumps(metadata), "application/json"),
    ("worker.js", "worker.js", worker_js, "application/javascript+module"),
])
ver = call("POST", f"{BASE}/workers/scripts/{SCRIPT}/versions", body, ctype)
vid = ver["result"]["id"]
print("NEW VERSION:", vid)

# 6) Deploy at 100%
dep = call("POST", f"{BASE}/workers/scripts/{SCRIPT}/deployments?force=true",
           {"strategy": "percentage", "versions": [{"version_id": vid, "percentage": 100}],
            "annotations": {"workers/triggered_by": "deployment"}})
print("DEPLOYED:", dep["result"]["id"], "-> version", vid)
