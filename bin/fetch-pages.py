#!/usr/bin/env python3
"""Fetch pages by address into the library, the way the sync fetches a page.

For when a book's table of contents cannot be read (count.yml's `pages` input). Each page
comes from the content API when it serves it, and otherwise from the page itself: the
part of the page that holds the text (the first of div.body, article, main) goes through
the same parser. Prints numbers only: for each page, where it came from, and the words
(and the given words' families) in each candidate part, so a wrong choice shows.

    python bin/fetch-pages.py --collection preach-my-gospel --words help,invite \
        /manual/preach-my-gospel-2023/02-intro,/manual/preach-my-gospel-2023/03-chapter-1
"""
from __future__ import annotations

import argparse
import importlib.util
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from bs4 import BeautifulSoup  # noqa: E402

from gospel_library import config  # noqa: E402
from gospel_library.db import Store  # noqa: E402
from gospel_library.fetch import FetchError, Fetcher, NotFound, normalize_uri  # noqa: E402
from gospel_library.parse import parse_content  # noqa: E402

_spec = importlib.util.spec_from_file_location("count_words", ROOT / "bin" / "count-words.py")
cw = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(cw)

PARTS = ("div.body", "article", "main", "body")


def from_page(fetcher: Fetcher, uri: str, words: list[str]) -> tuple[dict, str, list[str]]:
    """A content-API-shaped payload made from the page itself, with notes on its parts."""
    html = fetcher._get(f"{config.HOST}/study{uri}?lang={config.LANG}").text
    notes = [f"page state {'yes' if '__INITIAL_STATE__' in html else 'no'}",
             f"next data {'yes' if '__NEXT_DATA__' in html else 'no'}"]
    soup = BeautifulSoup(html, "lxml")
    for t in soup(["script", "style", "noscript", "template"]):
        t.decompose()
    chosen = None
    for sel in PARTS:
        el = soup.select_one(sel)
        if el is None:
            notes.append(f"{sel} none")
            continue
        found = cw.words_in(el.get_text(" "))
        fam = ", ".join(f"{cw.stem(w)}* {sum(1 for t in found if t.startswith(cw.stem(w)))}" for w in words)
        notes.append(f"{sel} {len(found):,} words" + (f" ({fam})" if fam else ""))
        if chosen is None and sel != "body":
            chosen = (sel, el)
    if chosen is None:
        chosen = ("body", soup.body or soup)
    title = soup.title.get_text(" ", strip=True) if soup.title else ""
    return {"meta": {"title": title}, "content": {"body": str(chosen[1])}}, f"the page ({chosen[0]})", notes


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Fetch pages by address into the library (numbers only).")
    ap.add_argument("--collection", required=True, help="the slug the pages belong to, e.g. preach-my-gospel")
    ap.add_argument("--words", default="", help="comma-separated words whose families to count in each part")
    ap.add_argument("pages", help="comma-separated page addresses, e.g. /manual/preach-my-gospel-2023/02-intro")
    args = ap.parse_args(argv)

    coll = next((c for c in config.COLLECTIONS if c["slug"] == args.collection), None)
    if coll is None:
        print(f"No collection {args.collection!r} in config.py")
        return 2
    words = [w.strip().lower() for w in args.words.split(",") if w.strip()]
    store = Store()
    fetcher = Fetcher()
    cid = store.collection_id(coll["slug"], coll["title"], coll["kind"], 0)
    failed = 0
    for order, raw in enumerate((p for p in args.pages.split(",") if p.strip()), start=1):
        uri = normalize_uri(raw)
        try:
            notes: list[str] = []
            try:
                payload, source = fetcher.content(uri), "the content API"
            except (NotFound, FetchError) as exc:
                payload, source, notes = from_page(fetcher, uri, words)
                source += f", the API gave {type(exc).__name__}"
            doc = parse_content(payload, uri)
            _, outcome = store.save_document(collection_id=cid, book_id=None, doc=doc, node=None,
                                             extra={"sort_key": order})
            print(f"{uri}: {outcome} from {source}; {len(doc.paragraphs)} blocks, {doc.word_count:,} words")
            for note in notes:
                print(f"    {note}")
        except Exception as exc:  # noqa: BLE001 - name the page, then fail the run below
            failed += 1
            print(f"{uri}: failed ({type(exc).__name__})")
    store.close()
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
