"""Walk the Church's Gospel Library listings and say what it offers that this library lacks.

Run from a machine that can reach the site (the probe job). It starts at the library's
home page, follows every listing (a page that lists books rather than holding a table of
contents), and for each book it meets prints one line:

    BOOK <have|NEW> <pages> <uri> | <title> | <listing path>

Titles and addresses only, never page text. A book is a page whose payload (the site's newer
frame keeps it in the page's React data) holds a table of contents; a listing is a page
without one, and its links are followed.
"""

from __future__ import annotations

import json
import sys
import time
import urllib.parse
from collections import deque
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from bs4 import BeautifulSoup  # noqa: E402

from gospel_library import config, toc  # noqa: E402
from gospel_library.fetch import Fetcher, NotFound, FetchError, normalize_uri, payload_from_page  # noqa: E402

# The listings where books and manuals live (the library's home lists these and more).
START = ["/books-and-lessons", "/church-history", "/come-follow-me", "/jesus-christ", "/adults",
         "/sharing-the-gospel", "/temple-and-family-history", "/handbooks-and-callings/seminaries-and-institutes",
         "/archived-content", "/youth", "/children", "/handbooks-and-callings"]
MAX_DEPTH = 3
MAX_REQUESTS = int(sys.argv[1]) if len(sys.argv) > 1 and sys.argv[1].isdigit() else 2500
# Already held, or not wanted as books (periodicals are issues, media is video).
SKIP_PREFIXES = ("/scriptures", "/general-conference", "/media", "/video", "/images", "/tools",
                 "/search", "/notes", "/gospel-library-app", "/liahona", "/friend", "/ensign", "/new-era",
                 "/for-the-strength-of-youth/", "/ya-weekly", "/magazines", "/music", "/life-help",
                 "/manual/music-from", "/children/coloring-books")


def have_roots() -> set[str]:
    roots = set()
    for c in config.COLLECTIONS:
        for r in c.get("roots") or []:
            roots.add(normalize_uri(r))
    return roots


def study_uri(href: str) -> str | None:
    if not href:
        return None
    p = urllib.parse.urlsplit(href)
    if p.netloc and "churchofjesuschrist.org" not in p.netloc:
        return None
    path = p.path
    if not path.startswith("/study"):
        return None
    u = normalize_uri(path)
    return u


def main() -> int:
    f = Fetcher()
    have = have_roots()
    seen: set[str] = set()
    q: deque[tuple[str, str, int]] = deque((s, "", 0) for s in START)
    books: dict[str, dict] = {}
    listings = 0
    t0 = time.time()
    while q and f.requests_made < MAX_REQUESTS:
        uri, path, depth = q.popleft()
        uri = normalize_uri(uri)
        if uri in seen or uri.startswith(SKIP_PREFIXES):
            continue
        seen.add(uri)
        try:
            html = f._last_html(uri)
        except NotFound:
            print(f"GONE {uri}")
            continue
        except FetchError as e:
            print(f"ERR {uri} {str(e)[:160]}")
            continue
        payload = payload_from_page(html, uri)
        if payload is not None:
            body = payload["content"]["body"]
            found = toc.from_manifest(body, uri, payload["meta"].get("title") or "") if "manifest" in body else None
            if found and found.content_nodes:
                books[uri] = {"title": found.title, "pages": len(found.content_nodes), "path": path}
            else:
                print(f"PAGE {uri} | {payload['meta'].get('title')} | {path}")
            continue
        soup = BeautifulSoup(html, "html.parser")
        title = (soup.title.get_text(" ", strip=True) if soup.title else "").split(" - ")[0].split(" – ")[0]
        h1 = soup.find("h1")
        if h1 is not None:
            title = h1.get_text(" ", strip=True) or title
        main_el = soup.select_one("main") or soup
        kids = []
        for a in main_el.find_all("a", href=True):
            u = study_uri(a["href"])
            if u and u != uri and u not in kids and u != "/":
                kids.append(u)
        listings += 1
        print(f"LIST {uri} | {title} | {len(kids)} links | {path}")
        if depth >= MAX_DEPTH:
            continue
        for k in kids:
            q.append((k, (path + " > " if path else "") + title, depth + 1))

    print(f"::notice title=survey::{len(books)} books, {listings} listings, {f.requests_made} requests, "
          f"{len(q)} left in queue, {time.time() - t0:.0f}s")
    new = 0
    for uri, b in sorted(books.items(), key=lambda kv: kv[1]["path"] + kv[0]):
        tag = "have" if uri in have else "NEW"
        new += tag == "NEW"
        print(f"BOOK {tag} {b['pages']} {uri} | {b['title']} | {b['path']}")
    missing = sorted(have - set(books))
    print(f"::notice title=survey::{new} books not held; {len(missing)} held roots not met in the walk")
    for m in missing:
        print(f"HELD-NOT-SEEN {m}")
    out = Path("survey-out")
    out.mkdir(exist_ok=True)
    (out / "books.json").write_text(json.dumps(books, indent=1), encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
