#!/usr/bin/env python3
"""Count how often words appear in collections of the library.

For questions like "how many times does Preach My Gospel say help, and how many times
invite". Each word is counted three ways: the word itself; the word with its verb forms
(help, helps, helped, helping); and every word that starts the same way (helpful, helper;
invitation, invitations). Titles and headings count with the text; footnotes are counted
apart.

Prints numbers only (totals, the forms found, and counts per page by its address), never
page text, so it can run where the log is public. It reads the library at
GOSPEL_LIBRARY_DATA, which a sync of the same collections fills (see count.yml).

    python bin/count-words.py --collections preach-my-gospel --words help,invite
"""
from __future__ import annotations

import argparse
import re
import sqlite3
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from gospel_library import config  # noqa: E402

WORD = re.compile(r"[^\W\d_]+(?:['’][^\W\d_]+)*")


def words_in(text: str | None) -> list[str]:
    return WORD.findall((text or "").lower())


def forms(w: str) -> list[str]:
    """The word and its regular verb forms."""
    if w.endswith("e"):
        return [w, w + "s", w + "d", w[:-1] + "ing"]
    if w.endswith(("s", "sh", "ch", "x", "z")):
        return [w, w + "es", w + "ed", w + "ing"]
    if len(w) > 2 and w.endswith("y") and w[-2] not in "aeiou":
        return [w, w[:-1] + "ies", w[:-1] + "ied", w + "ing"]
    return [w, w + "s", w + "ed", w + "ing"]


def stem(w: str) -> str:
    """What every word of the family starts with: invite gives invit, help gives help."""
    return w[:-1] if w.endswith("e") and len(w) > 3 else w


def tally(counts: Counter, w: str) -> tuple[int, int, int]:
    s = stem(w)
    family = sum(n for t, n in counts.items() if t.startswith(s))
    return counts[w], sum(counts[f] for f in set(forms(w))), family


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Count words in collections of the library (numbers only).")
    ap.add_argument("--collections", required=True, help="comma-separated slugs, e.g. preach-my-gospel")
    ap.add_argument("--words", required=True, help="comma-separated words, e.g. help,invite")
    ap.add_argument("--db", default=str(config.DB_PATH), help="the library to read (default: the data folder's)")
    args = ap.parse_args(argv)

    slugs = [s.strip() for s in args.collections.split(",") if s.strip()]
    words = [w.strip().lower() for w in args.words.split(",") if w.strip()]
    if not slugs or not words:
        print("Give at least one collection and one word.")
        return 2

    conn = sqlite3.connect(f"file:{args.db}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    marks = ",".join("?" * len(slugs))
    found = {r["slug"]: r["title"] for r in conn.execute(
        f"SELECT slug, title FROM collections WHERE slug IN ({marks})", slugs)}
    missing = [s for s in slugs if s not in found]
    if missing:
        print(f"Not in the library: {', '.join(missing)}")
        return 1
    docs = conn.execute(
        f"""SELECT d.id, d.uri, d.par_first, d.par_last
              FROM documents d
              JOIN collections c ON c.id = d.collection_id
              LEFT JOIN books b ON b.id = d.book_id
             WHERE c.slug IN ({marks})
             ORDER BY c.sort, b.sort, d.sort_key, d.id""",
        slugs,
    ).fetchall()
    if not docs:
        print("No pages were stored for these collections.")
        return 1

    text_all, notes_all = Counter(), Counter()
    per_page = []
    for d in docs:
        text, notes = Counter(), Counter()
        if d["par_first"] is not None and d["par_last"] is not None:
            rows = conn.execute(
                "SELECT text FROM paragraphs WHERE rowid BETWEEN ? AND ? AND document_id = ?",
                (d["par_first"], d["par_last"], d["id"]),
            )
        else:
            rows = conn.execute("SELECT text FROM paragraphs WHERE document_id = ?", (d["id"],))
        for (t,) in rows:
            text.update(words_in(t))
        for (t,) in conn.execute("SELECT text FROM footnotes WHERE document_id = ?", (d["id"],)):
            notes.update(words_in(t))
        text_all.update(text)
        notes_all.update(notes)
        per_page.append((d["uri"], text))

    names = ", ".join(f"{found[s]} ({s})" for s in slugs)
    print(f"{names}: {len(docs)} pages, {sum(text_all.values()):,} words of text, "
          f"{sum(notes_all.values()):,} more in footnotes")
    print()
    width = max(8, *(len(w) for w in words))
    print(f"{'word':<{width}}  {'itself':>8}  {'verb forms':>10}  {'family':>8}")
    for w in words:
        a, b, c = tally(text_all, w)
        print(f"{w:<{width}}  {a:>8,}  {b:>10,}  {c:>8,}")
    print()
    print("Verb forms counted: " + "; ".join(f"{w}: {', '.join(dict.fromkeys(forms(w)))}" for w in words))
    print("Family: every word starting " + "; ".join(f"'{stem(w)}'" for w in words))
    print()
    print("Each word found in the family, most frequent first")
    for w in words:
        s = stem(w)
        fam = sorted(((t, n) for t, n in text_all.items() if t.startswith(s)), key=lambda kv: (-kv[1], kv[0]))
        print(f"  {w}: " + (", ".join(f"{t} {n:,}" for t, n in fam) or "none"))
    print()
    print("In footnotes (not in the totals above)")
    for w in words:
        a, b, c = tally(notes_all, w)
        print(f"  {w}: itself {a:,}, verb forms {b:,}, family {c:,}")
    print()
    print("Per page, verb forms (family in brackets)")
    for uri, text in per_page:
        cells = []
        for w in words:
            _, b, c = tally(text, w)
            cells.append(f"{w} {b:,} [{c:,}]")
        print(f"  {uri}: " + ", ".join(cells))
    return 0


if __name__ == "__main__":
    sys.exit(main())
