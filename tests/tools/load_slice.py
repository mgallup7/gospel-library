"""Build a test library from a decrypted test slice (see .github/workflows/slice.yml).

    python3 tests/tools/load_slice.py slice.sqlite out_dir [--append]

The slice holds whole rows of the real library for a few shelves. This writes
out_dir/library.sqlite in the library's own schema, ready for
`python -m gospel_library bundle`. The slice and what is built from it stay off the repo.
"""
import sqlite3
import sys
from pathlib import Path

from gospel_library.db import Store

DOC = ["uri", "title", "subtitle", "author", "author_role", "kicker", "description", "date", "year", "month", "session", "section_path",
       "volume", "book_slug", "book_name", "chapter", "content_type", "sort_key", "word_count", "body_html", "content_hash", "fetched_at", "first_seen"]
BOOK = ["uri", "title", "content_type", "sort", "year", "month", "entry_count", "toc_json"]


def main(slice_path: str, out_dir: str, append: bool = False) -> None:
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    target = out / "library.sqlite"
    if target.exists() and not append:
        target.unlink()
    store = Store(target)
    c = store.conn
    src = sqlite3.connect(slice_path)
    src.row_factory = sqlite3.Row
    src.executescript("CREATE INDEX IF NOT EXISTS paras_uri ON paras(uri, seq); CREATE INDEX IF NOT EXISTS notes_uri ON notes(uri);")
    coll, book = {}, {}
    for r in src.execute("SELECT * FROM collections ORDER BY sort"):
        had = c.execute("SELECT id FROM collections WHERE slug = ?", (r["slug"],)).fetchone()
        coll[r["slug"]] = had[0] if had else c.execute("INSERT INTO collections(slug, title, kind, sort) VALUES (?,?,?,?)", tuple(r)).lastrowid
    for r in src.execute("SELECT * FROM books"):
        book[r["uri"]] = c.execute(
            "INSERT INTO books(collection_id, %s) VALUES (%s)" % (", ".join(BOOK), ",".join("?" * (len(BOOK) + 1))),
            (coll[r["collection"]], *[r[k] for k in BOOK])).lastrowid
    n = 0
    for r in src.execute("SELECT * FROM docs ORDER BY collection, book_uri, sort_key"):
        did = c.execute(
            "INSERT INTO documents(collection_id, book_id, %s) VALUES (%s)" % (", ".join(DOC), ",".join("?" * (len(DOC) + 2))),
            (coll[r["collection"]], book.get(r["book_uri"]), *[r[k] for k in DOC])).lastrowid
        first = last = None
        for p in src.execute("SELECT seq, pid, kind, verse, text FROM paras WHERE uri = ? ORDER BY seq", (r["uri"],)):
            row = c.execute("INSERT INTO paragraphs(text, document_id, seq, pid, kind, verse) VALUES (?,?,?,?,?,?)",
                            (p["text"], did, p["seq"], p["pid"], p["kind"], p["verse"])).lastrowid
            first = first or row
            last = row
        c.execute("UPDATE documents SET par_first = ?, par_last = ? WHERE id = ?", (first, last, did))
        for f in src.execute("SELECT note_id, marker, pid, html, text, refs FROM notes WHERE uri = ?", (r["uri"],)):
            c.execute("INSERT INTO footnotes(document_id, note_id, marker, pid, html, text, refs) VALUES (?,?,?,?,?,?,?)", (did, *f))
        n += 1
    c.commit()
    print("loaded", n, "pages;", dict(c.execute(
        "SELECT c.slug, COUNT(*) FROM documents d JOIN collections c ON c.id = d.collection_id GROUP BY c.slug").fetchall()))


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2], append="--append" in sys.argv[3:])
