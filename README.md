# Rochester Heating Repair — website

Public website for **Rochester Heating Repair** (https://rochesterheatingrepair.com),
an independent heating marketing/referral brand serving Rochester, NY. The brand is
**not** a heating contractor: the site connects homeowners with one independent local
heating partner company. That disclosure appears in the footer of every page — keep it there.

Served from the repository root by Cloudflare Workers Static Assets (`wrangler.jsonc`),
same stack as `cssofny2/michaelpgoodman-site`. Every file not listed in `.assetsignore`
is published.

## Brand rules (non-negotiable)

- **The only phone number for this brand is (585) 888-0014.** It is the only number that
  may appear in site copy for Rochester Heating Repair. (Sister-service numbers in the
  network strip are listed in `AGENTS.md`.)
- **Never invent** reviews, ratings, testimonials, years in business, licenses,
  certifications, or a partner company name. No partner is named on the site until one
  has actually signed.
- Footer fine print (independent referral service; not a contractor; work performed by
  an independent local partner) must stay on every page.

## Pages

- `/` — Home
- `/furnace-repair/` — Furnace Repair
- `/no-heat-emergency/` — No-Heat Emergency
- `/furnace-replacement/` — Furnace Replacement
- `/maintenance/` — Maintenance / Tune-Ups
- `/about/` — About / How It Works (the disclosure page)
- `/contact/` — Contact (mailto form → contact@rochesterheatingrepair.com)

Brand email: contact@rochesterheatingrepair.com (Cloudflare Email Routing →
michael@michaelpgoodman.com).

## Assets

- `assets/logo.webp` — primary logo (big flame on black, with name)
- `assets/logo-icon.webp` — flame icon only (header, favicon, profile use)
- `assets/site.css` — all styles (dark theme, flame-orange accent)

## Deploy checklist

1. Commit and push (deploy remote).
2. Run the Workers Assets deploy: `source ~/.config/cloudflare/env && python3 scripts/deploy-assets.py`
3. Run `python3 scripts/indexnow.py` to ping IndexNow with the sitemap URLs.
4. Spot-check the changed pages live.
