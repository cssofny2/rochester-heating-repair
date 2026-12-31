# AGENTS.md

Instructions for any agent working in this repository. Humans: see README.md.

## What this is

Static website for Rochester Heating Repair (rochesterheatingrepair.com), deployed by
Cloudflare Workers Static Assets from the repo root. No build step. Files not in
`.assetsignore` are published.

## Hard rules

- The ONLY phone number for this brand is **(585) 888-0014** (tel:+15858880014).
  Never publish any other number as this brand's contact number — in particular never
  publish the site operator's personal or other business numbers.
- Sister-service numbers allowed ONLY in the network strip, exactly as listed:
  Plumbing (585) 888-0015 · Electrical & Generators (585) 888-0016 · Roofing
  (585) 888-0017 · Tree & Snow (585) 888-0018 · Business IT (585) 888-0022 ·
  Phone & Tablet Repair (585) 888-0033.
- The brand is an independent marketing/referral service, NOT a heating contractor.
  The footer disclosure must remain on every page. Copy must never imply the brand
  itself performs repairs, employs technicians, or offers warranties.
- Never invent reviews, ratings, testimonials, years in business, license numbers,
  or a partner name. No partner is named until one has signed.
- Brand email: contact@rochesterheatingrepair.com only.
- Style: plain, direct, honest copy. No hype, no fake urgency, no stock claims.

## IndexNow (added Dec 31, 2026)

- IndexNow key: `6ed5f44ca4ddb3326124d95330f9d988` — the key file
  `6ed5f44ca4ddb3326124d95330f9d988.txt` sits at the site root and MUST stay published
  (its content is the key itself). Do not delete or rename it.
- After every deploy that changes pages, run `python3 scripts/indexnow.py` from the
  repo root. It reads all URLs from sitemap.xml and submits them to IndexNow
  (api.indexnow.org and Bing's endpoint) so Bing/Yandex re-crawl fast. Free, no key
  beyond the file above. Google does not use IndexNow; GSC sitemap stays the path there.
