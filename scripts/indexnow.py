#!/usr/bin/env python3
"""Submit all sitemap URLs to IndexNow (Bing/Yandex fast re-crawl).

Run from the repo root after a deploy:  python3 scripts/indexnow.py
Key file 6ed5f44ca4ddb3326124d95330f9d988.txt must be live at the site root;
its content is the key. Free service; no credentials beyond the key file.
"""
import json, re, sys, urllib.request

HOST = "rochesterheatingrepair.com"
KEY = "6ed5f44ca4ddb3326124d95330f9d988"
KEY_LOCATION = f"https://{HOST}/{KEY}.txt"
ENDPOINTS = ["https://api.indexnow.org/indexnow", "https://www.bing.com/indexnow"]


def sitemap_urls():
    with open("sitemap.xml", encoding="utf-8") as f:
        return re.findall(r"<loc>([^<]+)</loc>", f.read())


def submit(endpoint, urls):
    body = json.dumps({
        "host": HOST,
        "key": KEY,
        "keyLocation": KEY_LOCATION,
        "urlList": urls,
    }).encode()
    req = urllib.request.Request(endpoint, data=body, method="POST",
                                 headers={"Content-Type": "application/json; charset=utf-8"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status, r.read().decode(errors="replace")[:200]
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode(errors="replace")[:200]


def main():
    urls = sitemap_urls()
    print(f"{len(urls)} URLs from sitemap.xml")
    ok = True
    for ep in ENDPOINTS:
        status, text = submit(ep, urls)
        print(f"{ep} -> HTTP {status} {text}")
        if status not in (200, 202):
            ok = False
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
