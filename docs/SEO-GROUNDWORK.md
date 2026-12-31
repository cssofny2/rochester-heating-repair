# SEO groundwork — rochesterheatingrepair.com

Prepared Dec 31, 2026 on branch `seo-groundwork`. Nothing here is deployed until this branch is merged and the site is redeployed.

The site is **not** a Cloudflare Pages project. It is a Cloudflare **Worker with Static Assets** (script `rochester-heating-repair`), deployed by `scripts/deploy-assets.py` with `scripts/worker.js` as the Worker code. So there is no `functions/` directory and `_redirects` is not used; the server-side work lives in `scripts/worker.js`.

## What changed

| Area | Files |
| --- | --- |
| Lead form endpoint | `scripts/worker.js` (new `POST /api/lead`), `assets/lead-form.js` |
| Contact form | `contact/index.html` (mailto form replaced; posts to `/api/lead`, thank-you state) |
| Short forms | `furnace-repair/`, `no-heat-emergency/`, `furnace-replacement/`, `maintenance/`, and the 4 town pages |
| GA4 | `assets/analytics.js` on every page; CSP updated in `_headers` and `scripts/worker.js` |
| Redirects | `scripts/worker.js` (HTTP to HTTPS 301, slashless to slash 301) |
| Privacy | `privacy/index.html`; footer "Privacy Policy" link on every page |
| New pages | `resources/furnace-repair-cost-rochester/`, `service-area/greece-ny/`, `service-area/irondequoit-ny/`, `service-area/henrietta-ny/`, `service-area/webster-ny/`; linked from `/service-area/` and `/resources/`; added to `sitemap.xml` with `/privacy/` |
| Held draft | `boiler-repair/index.html` — noindex, not linked, not in sitemap, excluded from publishing by `.assetsignore` and `scripts/deploy-assets.py` |
| Titles | Trimmed on the troubleshooter, guides, FAQ, service area, brand pages and others |
| Schema | Product/ItemList JSON-LD removed from brand pages; model lists stay as plain text |
| Images | Responsive image variants and smaller logos were prepared, but they are binary files and could not be pushed through the available GitHub connection. They are only in the local branch/bundle `/workspace/rochesterheatingrepair-site/seo-groundwork.bundle` (commit 5a155e0). This branch keeps the original image tags. |
| Deploy script | `scripts/deploy-assets.py` keeps existing extra bindings (KV, variables, secrets) on deploy and skips `boiler-repair/` |

## 1. Lead form: `POST /api/lead`

Fields accepted (JSON, urlencoded or multipart): `name`, `phone`, `town`, `service` (or `need`), `message`, `page`, `referrer`, `form`, `company_website` (honeypot), and `utm_source`, `utm_medium`, `utm_campaign`, `utm_term`, `utm_content`, `gclid`.

Behaviour:
- `name` (2+ chars) and a 10-digit US phone (optionally with leading 1) are required. Other fields are trimmed and length-limited.
- Honeypot filled: responds `{"ok": true}` and stores nothing.
- Same-origin check on the `Origin` header; best-effort limit of 6 submissions per IP per 10 minutes per isolate.
- Stores `lead:<timestamp>-<id>` in the `LEADS` KV namespace, with metadata (time, town, service, page, utm_source) for quick listing. Records expire after `LEAD_RETENTION_DAYS` (default 730).
- If `LEADS` is not bound, returns 503 and the form tells the visitor to call.
- Sends an email through Resend when `RESEND_API_KEY`, `LEAD_NOTIFY_TO` and `LEAD_FROM_EMAIL` are all set. If email fails, the lead is still stored.
- `GET /api/lead` returns a small status JSON including whether storage is bound.

### Bindings and variables to set (Cloudflare dashboard, Worker `rochester-heating-repair` > Settings > Bindings / Variables)

| Name | Type | Required | Purpose |
| --- | --- | --- | --- |
| `LEADS` | KV namespace binding | Yes, for forms to work | Create a KV namespace (e.g. `rhr-leads`) and bind it as `LEADS`. |
| `RESEND_API_KEY` | Secret | Optional | Resend API key for notification emails. |
| `LEAD_NOTIFY_TO` | Variable | Optional | Comma-separated notification recipients, e.g. the referral desk inbox. |
| `LEAD_FROM_EMAIL` | Variable | Optional | Sender, e.g. `Rochester Heating Repair <leads@rochesterheatingrepair.com>`. The domain must be verified in Resend. |
| `LEAD_RETENTION_DAYS` | Variable | Optional | Days before a stored lead expires (default 730). |

With Wrangler instead:
```
npx wrangler kv namespace create rhr-leads
# add to wrangler.jsonc: "kv_namespaces": [{ "binding": "LEADS", "id": "<id from previous command>" }]
npx wrangler secret put RESEND_API_KEY
```
Note: `wrangler.jsonc` in the repo is not used by `scripts/deploy-assets.py`, which builds the bindings list itself. That script now carries over bindings already on the deployed version, so adding `LEADS` in the dashboard survives later deploys. You can also run it with `LEADS_KV_NAMESPACE_ID=<id>` to add the binding.

Why Resend: it has a free tier and a simple HTTPS API that works from Workers. MailChannels ended free sending for Workers in 2024. Cloudflare's own email sending needs a separate setup. Any of these can be swapped in `notifyLead()`.

### Reading leads
```
npx wrangler kv key list --binding LEADS --remote
npx wrangler kv key get "lead:<id>" --binding LEADS --remote
```
Or in the dashboard: Storage & databases > KV > the namespace. Export to a sheet for the monthly lead report.

## 2. GA4

`assets/analytics.js` contains `var GA_MEASUREMENT_ID = "G-XXXXXXX";`. Replace `G-XXXXXXX` with the real Measurement ID. Until then GA4 is not loaded and nothing is sent to Google.

Events:
- `phone_click` on any `tel:` link, with `link_location` (header, body, callbar, footer, network_strip)
- `generate_lead` and `form_submit` after the server confirms a lead was stored
- `troubleshooter_email_send` when "Send summary by email" is clicked on `/troubleshooter/`

In GA4, mark `phone_click` and `generate_lead` as key events. The CSP now allows `https://www.googletagmanager.com` and Google Analytics collection endpoints.

## 3. Redirects

Done in code (`scripts/worker.js`):
- `http://` requests get a 301 to the same URL on `https://`.
- Slashless directory URLs (`/furnace-repair`) that the assets layer answered with a temporary 307 now get a 301 to `/furnace-repair/`. Query strings are kept.
- `www` already 301s to the apex.

Recommended dashboard settings as well (zone `rochesterheatingrepair.com`):
1. SSL/TLS > Edge Certificates > turn on **Always Use HTTPS**.
2. Optional: Rules > Redirect Rules, a rule for `http://*` to `https://${host}${uri}` with 301, if you prefer the redirect at the edge.
3. Leave the trailing-slash behaviour as is; the Worker now makes it permanent.

Check after deploy:
```
curl -sI http://rochesterheatingrepair.com/ | grep -i "^HTTP\|^location"
curl -sI https://rochesterheatingrepair.com/furnace-repair | grep -i "^HTTP\|^location"
```

## 4. Boiler page (held)

`/boiler-repair/` is a draft. It is not linked, not in the sitemap, marked `noindex, nofollow`, and excluded from publishing (`.assetsignore` and the `SKIP` list in `scripts/deploy-assets.py`), so it returns 404 if deployed as is. When Mike confirms the partner services boilers: remove the `boiler-repair` lines from both ignore lists, remove the robots meta and the draft note, fill the "[confirm with partner]" FAQ, link it from the nav/footer and service pages, and add it to `sitemap.xml`.

## 5. Privacy policy

`/privacy/` is a draft marked for Mike's legal review. Items marked [confirm] depend on open decisions: effective date, whether call tracking/recording is added (and the announcement), GA4 installation, and retention period.

## 6. Deploy checklist

1. Review and merge the pull request (or upload the branch contents).
2. Create the KV namespace and bind it as `LEADS`; optionally set the Resend secret and variables.
3. Put the GA4 Measurement ID in `assets/analytics.js`.
4. Turn on Always Use HTTPS.
5. Deploy (`scripts/deploy-assets.py`), then test a form submission, `curl` the redirects, and check GA4 Realtime.
6. Submit the updated sitemap in Search Console and Bing Webmaster Tools.
