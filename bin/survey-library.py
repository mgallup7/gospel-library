"""Walk the Church's Gospel Library listings and say what it offers that this library lacks.

Run from a machine that can reach the site (the probe job). It starts at the library's
home page, follows every listing (a page that lists books rather than holding a table of
contents), and for each book it meets prints one line:

    BOOK <have|NEW> <pages> <uri> | <title> | <listing path>

Titles and addresses only, never page text. Listings are read from the page's application
state (window.__INITIAL_STATE__), from __NEXT_DATA__ when the site has moved a page to its
newer frame, or failing both from the page's own links.
"""

from __future__ import annotations

import json
import re
import sys
import time
import urllib.parse
from collections import deque
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from bs4 import BeautifulSoup  # noqa: E402

from gospel_library import config, toc  # noqa: E402
from gospel_library.fetch import Fetcher, NotFound, FetchError, decode_state, normalize_uri  # noqa: E402

START = ["/", "/manuals", "/library", "/books", "/lib"]
MAX_REQUESTS = int(sys.argv[1]) if len(sys.argv) > 1 and sys.argv[1].isdigit() else 1500
# Already held, or not wanted as books (periodicals are issues, media is video).
SKIP_PREFIXES = ("/scriptures/", "/general-conference/", "/media", "/video", "/images", "/tools",
                 "/search", "/notes", "/gospel-library-app")


def have_roots() -> set[str]:
    roots = set()
    for c in config.COLLECTIONS:
        for r in c.get("roots") or []:
            roots.add(normalize_uri(r))
    return roots


def next_data(html: str) -> dict:
    m = re.search(r'<script id="__NEXT_DATA__"[^>]*>(.*?)</script>', html, re.S)
    if not m:
        return {}
    try:
        return json.loads(m.group(1))
    except json.JSONDecodeError:
        return {}


def uris_in_json(obj, out: list[tuple[str, str]]) -> None:
    """Every {uri|href, title} pair anywhere in a JSON tree."""
    if isinstance(obj, dict):
        u = obj.get("uri") or obj.get("href") or obj.get("url")
        t = obj.get("title") or obj.get("name") or obj.get("label")
        if isinstance(u, str) and isinstance(t, str) and ("/" in u):
            out.append((u, t))
        for v in obj.values():
            uris_in_json(v, out)
    elif isinstance(obj, list):
        for v in obj:
            uris_in_json(v, out)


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
    q: deque[tuple[str, str]] = deque((s, "") for s in START)
    books: dict[str, dict] = {}
    listings = 0
    t0 = time.time()
    while q and f.requests_made < MAX_REQUESTS:
        uri, path = q.popleft()
        uri = normalize_uri(uri)
        if uri in seen or uri.startswith(SKIP_PREFIXES) or uri in ("/scriptures", "/general-conference"):
            continue
        seen.add(uri)
        url = f"{config.HOST}/study{uri if uri != '/' else ''}?lang={config.LANG}"
        try:
            r = f._get(url)
        except NotFound:
            print(f"GONE {uri}")
            continue
        except FetchError as e:
            print(f"ERR {uri} {str(e)[:160]}")
            continue
        html = r.text
        state = decode_state(html)
        title = ""
        # A book: its table of contents is in the state.
        if state:
            found = toc.from_state(state, uri)
            if found and found.nodes and normalize_uri(found.uri) == uri:
                books[uri] = {"title": found.title, "pages": len(found.content_nodes), "path": path}
                continue
            entries = toc.library_entries(state)
            if entries:
                listings += 1
                lt = ""
                for k, v in (state.get("library") or {}).items():
                    if isinstance(v, dict) and v.get("title"):
                        lt = toc._clean(v["title"])
                print(f"LIST {uri} | {lt} | {len(entries)} entries | {path}")
                for n in entries:
                    q.append((n.uri, (path + " > " if path else "") + (lt or uri)))
                continue
        # Not in the old state: try the content API (a book's manifest) and then the links.
        nd = next_data(html)
        pairs: list[tuple[str, str]] = []
        if nd:
            uris_in_json(nd, pairs)
        soup = BeautifulSoup(html, "html.parser")
        title = soup.title.get_text(" ", strip=True) if soup.title else ""
        for a in soup.find_all("a", href=True):
            pairs.append((a["href"], a.get_text(" ", strip=True)))
        kids = []
        for h, t in pairs:
            u = study_uri(h) if h.startswith(("/", "http")) else None
            if u and u != uri and u not in kids:
                kids.append(u)
        inside = [k for k in kids if k.startswith(uri.rstrip("/") + "/")] if uri != "/" else []
        if uri != "/" and len(inside) >= 3 and uri.startswith(("/manual/", "/history/", "/music/")):
            books[uri] = {"title": title, "pages": len(inside), "path": path, "how": "links"}
            continue
        listings += 1
        print(f"LIST? {uri} | {title} | {len(kids)} links (state {'yes' if state else 'no'}, next {'yes' if nd else 'no'}) | {path}")
        for k in kids:
            q.append((k, (path + " > " if path else "") + (title or uri)))

    print(f"::notice title=survey::{len(books)} books, {listings} listings, {f.requests_made} requests, "
          f"{len(q)} left in queue, {time.time() - t0:.0f}s")
    new = 0
    for uri, b in sorted(books.items(), key=lambda kv: kv[1]["path"] + kv[0]):
        tag = "have" if uri in have else "NEW"
        new += tag == "NEW"
        print(f"BOOK {tag} {b['pages']} {uri} | {b['title']} | {b['path']}{' (from links)' if b.get('how') else ''}")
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
