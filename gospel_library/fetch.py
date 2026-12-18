"""Polite HTTP access to ChurchofJesusChrist.org.

Two kinds of request, both throttled through one clock:

* ``content(uri)``   the study content API, which returns ``{meta, content:
                     {head, body, footnotes}}`` for a single page. Light and
                     clean. Falls back to the HTML page when the API is
                     unavailable or disallowed by robots.txt.
* ``page_content(uri)`` the HTML page of the site's newer frame (December 2026 on),
                     which carries the same {meta, body, footnotes} payload in its
                     React data (``self.__next_f.push``). Used when the API answers
                     404, as it has for every page since the new frame went live.
* ``page_state(uri)`` the HTML page, from which the embedded application state
                     (``window.__INITIAL_STATE__``) is decoded. This is where a
                     book's full table of contents lives (``reader.bookStore``)
                     and where library listings live (``library``).

Every successful response is also written to a raw cache (``raw.sqlite``) so
the parser can be improved and re-run without touching the network.
"""

from __future__ import annotations

import base64
import gzip
import json
import logging
import re
import sqlite3
import threading
import time
import urllib.parse
import urllib.robotparser
from datetime import datetime, timezone
from pathlib import Path

import requests

from . import config

log = logging.getLogger("gospel.fetch")

_STATE_B64 = re.compile(r'window\.__INITIAL_STATE__\s*=\s*"([^"]+)"')
_STATE_RAW = re.compile(r"window\.__INITIAL_STATE__\s*=\s*(\{.*?\})\s*;?\s*</script>", re.S)


_FLIGHT = re.compile(r"self\.__next_f\.push\((\[1,.*?\])\)</script>", re.S)
_EMPTY_MARKER = re.compile(r"(<sup\b[^>]*\bclass=\"marker\"[^>]*>)(</sup>)")
_DATA_VALUE = re.compile(r'\bdata-value="([^"]*)"')
_IMG = re.compile(r"<img\b[^>]*>")
_IMG_ID = re.compile(r'\bdata-(?:img|asset)-id="([0-9a-f]{16,64})"')


class FetchError(Exception):
    pass


class NotFound(FetchError):
    pass


class NoState(FetchError):
    """The page has no window.__INITIAL_STATE__: the site's newer frame, not a failure."""


class RawCache:
    """Compressed copies of every page we have ever fetched, keyed by kind+uri."""

    def __init__(self, path: Path = config.RAW_DB_PATH):
        path.parent.mkdir(parents=True, exist_ok=True)
        self.conn = sqlite3.connect(path, check_same_thread=False)
        self.conn.execute("PRAGMA journal_mode=WAL")
        self.conn.execute(
            """CREATE TABLE IF NOT EXISTS raw_pages(
                 kind TEXT NOT NULL,
                 uri TEXT NOT NULL,
                 fetched_at TEXT NOT NULL,
                 payload BLOB NOT NULL,
                 PRIMARY KEY (kind, uri))"""
        )
        self.lock = threading.Lock()

    def put(self, kind: str, uri: str, payload: str) -> None:
        blob = gzip.compress(payload.encode("utf-8"))
        with self.lock, self.conn:
            self.conn.execute(
                "INSERT OR REPLACE INTO raw_pages(kind, uri, fetched_at, payload) VALUES (?,?,?,?)",
                (kind, uri, _now(), blob),
            )

    def get(self, kind: str, uri: str) -> str | None:
        with self.lock:
            row = self.conn.execute(
                "SELECT payload FROM raw_pages WHERE kind=? AND uri=?", (kind, uri)
            ).fetchone()
        return gzip.decompress(row[0]).decode("utf-8") if row else None

    def uris(self, kind: str) -> list[str]:
        with self.lock:
            return [r[0] for r in self.conn.execute("SELECT uri FROM raw_pages WHERE kind=? ORDER BY uri", (kind,))]


class Fetcher:
    def __init__(self, *, offline: bool = False, cache: RawCache | None = None):
        self.offline = offline
        self.cache = cache or RawCache()
        self.session = requests.Session()
        self.session.headers["User-Agent"] = config.USER_AGENT
        self.session.headers["Accept-Language"] = "en-US,en;q=0.9"
        self._clock = threading.Lock()
        self._last = 0.0
        self._robots: urllib.robotparser.RobotFileParser | None = None
        self._robots_loaded = False
        self.requests_made = 0
        self.api_disallowed = False
        self.api_gone = False  # the API answers 404 for pages the site still serves
        self._api_404s = 0
        self._html_memo: tuple[str, str] | None = None

    # -- throttle -----------------------------------------------------------
    def _wait_turn(self) -> None:
        with self._clock:
            gap = config.MIN_INTERVAL - (time.monotonic() - self._last)
            if gap > 0:
                time.sleep(gap)
            self._last = time.monotonic()

    # -- robots.txt ---------------------------------------------------------
    def _allowed(self, url: str) -> bool:
        if not self._robots_loaded:
            self._robots_loaded = True
            rp = urllib.robotparser.RobotFileParser()
            try:
                self._wait_turn()
                r = self.session.get(f"{config.HOST}/robots.txt", timeout=config.TIMEOUT)
                self.requests_made += 1
                if r.status_code == 200:
                    rp.parse(r.text.splitlines())
                    self._robots = rp
                    log.debug("robots.txt loaded (%d bytes)", len(r.text))
            except requests.RequestException as exc:  # pragma: no cover - network
                log.warning("Could not read robots.txt (%s); proceeding carefully", exc)
        if self._robots is None:
            return True
        return self._robots.can_fetch(config.USER_AGENT, url)

    # -- low level GET with retries -----------------------------------------
    def _get(self, url: str) -> requests.Response:
        if self.offline:
            raise FetchError(f"offline: {url}")
        if not self._allowed(url):
            raise FetchError(f"robots.txt disallows {url}")
        delay = 2.0
        for attempt in range(1, config.MAX_ATTEMPTS + 1):
            self._wait_turn()
            try:
                r = self.session.get(url, timeout=config.TIMEOUT)
            except requests.RequestException as exc:
                if attempt == config.MAX_ATTEMPTS:
                    raise FetchError(f"{url}: {exc}") from exc
                log.warning("network error on %s (%s); retry %d", url, exc, attempt)
                time.sleep(delay)
                delay *= 2
                continue
            self.requests_made += 1
            if r.status_code == 200:
                return r
            if r.status_code in (404, 410):
                raise NotFound(url)
            if r.status_code in (429, 500, 502, 503, 504) and attempt < config.MAX_ATTEMPTS:
                retry_after = r.headers.get("Retry-After")
                wait = float(retry_after) if retry_after and retry_after.isdigit() else delay
                log.warning("HTTP %s on %s; waiting %.0fs", r.status_code, url, wait)
                time.sleep(wait)
                delay *= 2
                continue
            raise FetchError(f"{url}: HTTP {r.status_code}")
        raise FetchError(f"{url}: gave up")  # pragma: no cover

    # -- public API ---------------------------------------------------------
    def content(self, uri: str, *, use_cache: bool = False) -> dict:
        """Return the content-API payload for ``uri`` (site path without /study).

        Raises NotFound for pages that do not exist. With ``use_cache`` the raw
        cache is consulted first (used by ``rebuild``).
        """
        uri = normalize_uri(uri)
        if use_cache or self.offline:
            cached = self.cache.get("content", uri)
            if cached is not None:
                return json.loads(cached)
            if self.offline:
                raise FetchError(f"offline and not cached: {uri}")

        api_missed = False
        if not self.api_disallowed and not self.api_gone:
            url = f"{config.CONTENT_API}?{urllib.parse.urlencode({'lang': config.LANG, 'uri': uri})}"
            try:
                r = self._get(url)
                payload = r.json()
                if isinstance(payload, dict) and "content" in payload:
                    self.cache.put("content", uri, r.text)
                    self._api_404s = 0
                    return payload
                log.warning("content API returned an unexpected shape for %s; using the page", uri)
            except NotFound:
                # Since the site's new frame (December 2026) the API answers 404 for every
                # page. Whether the page itself is gone is for the page to say.
                api_missed = True
            except FetchError as exc:
                if "robots.txt" in str(exc):
                    log.warning("content API disallowed by robots.txt; using HTML pages instead")
                    self.api_disallowed = True
                else:
                    log.warning("content API failed for %s (%s); trying the page", uri, exc)
            except ValueError:
                log.warning("content API returned non-JSON for %s; trying the page", uri)

        payload = self.page_content(uri)
        if payload is not None:
            if api_missed:
                self._api_404s += 1
                if self._api_404s >= 3 and not self.api_gone:
                    self.api_gone = True
                    log.warning("content API answers 404 for pages the site serves; reading the pages themselves from here on")
            return payload
        state = decode_state(self._last_html(uri))
        if not state:
            raise FetchError(f"no content found in the page for {uri}")
        store = (state.get("reader") or {}).get("contentStore") or {}
        for key, entry in store.items():
            if isinstance(entry, dict) and "content" in entry:
                payload = {"meta": entry.get("meta", {}), "content": entry["content"], "uri": entry.get("uri")}
                self.cache.put("content", uri, json.dumps(payload))
                return payload
        raise FetchError(f"no content found in page state for {uri}")

    def _last_html(self, uri: str) -> str:
        """The HTML page for ``uri``, fetched once per run of calls for the same page."""
        uri = normalize_uri(uri)
        if self._html_memo and self._html_memo[0] == uri:
            return self._html_memo[1]
        url = f"{config.HOST}/study{uri}?lang={config.LANG}"
        html = self._get(url).text
        self._html_memo = (uri, html)
        return html

    def page_content(self, uri: str) -> dict | None:
        """The content payload carried in the page of the site's newer frame, or None."""
        uri = normalize_uri(uri)
        html = self._last_html(uri)
        payload = payload_from_page(html, uri)
        if payload is not None:
            self.cache.put("content", uri, json.dumps(payload))
        return payload

    def page_state(self, uri: str, *, use_cache: bool = False) -> dict:
        """Decode window.__INITIAL_STATE__ from the HTML page for ``uri``."""
        uri = normalize_uri(uri)
        if use_cache or self.offline:
            cached = self.cache.get("page", uri)
            if cached is not None:
                return decode_state(cached)
            if self.offline:
                raise FetchError(f"offline and not cached: {uri}")
        url = f"{config.HOST}/study{uri}?lang={config.LANG}"
        html = self._last_html(uri)
        state = decode_state(html)
        if not state:
            raise NoState(f"no application state found in {url}")
        # The site answers 200 with a "not found" shell for pages that do not
        # exist; the real status is inside the state.
        status = (state.get("system") or {}).get("status")
        if status in (404, 410):
            raise NotFound(url)
        self.cache.put("page", uri, html)
        return state


def decode_state(html: str) -> dict:
    m = _STATE_B64.search(html)
    if m:
        try:
            return json.loads(base64.b64decode(m.group(1)))
        except (ValueError, json.JSONDecodeError):
            pass
    m = _STATE_RAW.search(html)
    if m:
        try:
            return json.loads(m.group(1))
        except json.JSONDecodeError:
            pass
    return {}


def flight_rows(html: str) -> dict:
    """The rows of a Next.js page's React data: id -> parsed JSON, or text for a T row."""
    parts = []
    for m in _FLIGHT.finditer(html):
        try:
            arr = json.loads(m.group(1))
        except json.JSONDecodeError:
            continue
        if len(arr) > 1 and isinstance(arr[1], str):
            parts.append(arr[1])
    data = "".join(parts).encode("utf-8")
    rows: dict = {}
    i = 0
    while i < len(data):
        j = data.find(b":", i)
        if j < 0:
            break
        rid = data[i:j].decode("utf-8", "replace").strip()
        if data[j + 1:j + 2] == b"T":  # a text row: T<hex byte length>,<text>
            k = data.find(b",", j)
            try:
                n = int(data[j + 2:k], 16)
            except ValueError:
                break
            rows[rid] = data[k + 1:k + 1 + n].decode("utf-8", "replace")
            i = k + 1 + n
            continue
        k = data.find(b"\n", j)
        if k < 0:
            k = len(data)
        raw = data[j + 1:k].decode("utf-8", "replace")
        try:
            rows[rid] = json.loads(raw)
        except json.JSONDecodeError:
            rows[rid] = raw
        i = k + 1
    return rows


def _find_page(obj, uri: str):
    if isinstance(obj, dict):
        if "body" in obj and isinstance(obj.get("meta"), dict) and normalize_uri(str(obj.get("uri") or uri)) == uri:
            return obj
        values = obj.values()
    elif isinstance(obj, list):
        values = obj
    else:
        return None
    for v in values:
        found = _find_page(v, uri)
        if found is not None:
            return found
    return None


def _img_src(m: re.Match) -> str:
    tag = m.group(0)
    if re.search(r"\ssrc=", tag):
        return tag
    found = _IMG_ID.search(tag)
    if not found:
        return ""  # a picture with no address at all would show as a broken one
    src = f"{config.HOST}/imgs/{found.group(1)}/full/!800,/0/default"
    return tag[:4] + f' src="{src}"' + tag[4:]


def payload_from_page(html: str, uri: str) -> dict | None:
    """The content-API shaped payload ({meta, content: {head, body, footnotes}}) in a page.

    The site's newer frame keeps each page's original payload in its React data. Two things
    differ from the API, and are put back: a footnote marker's letter sits in data-value with
    the <sup> left empty, a scripture note's marker carries its verse ("2a" for "a"), and a
    picture has no src, only its asset id (the site's page builds the address from it).
    """
    uri = normalize_uri(uri)
    rows = flight_rows(html)
    page = None
    for v in rows.values():
        page = _find_page(v, uri)
        if page is not None:
            break
    if page is None:
        return None
    body = page.get("body")
    if isinstance(body, str) and body.startswith("$") and body[1:] in rows:
        body = rows[body[1:]]
    if not isinstance(body, str):
        return None
    body = _EMPTY_MARKER.sub(lambda m: m.group(1) + ((_DATA_VALUE.search(m.group(1)) or [None, ""])[1]) + m.group(2), body)
    body = _IMG.sub(_img_src, body)
    notes = (page.get("associatedContent") or {}).get("footnotes") or {}
    if isinstance(notes, dict):
        letters = dict(re.findall(r'href="#([^"]+)"[^>]*>\s*<sup\b[^>]*\bdata-value="([^"]*)"', body))
        for note_id, note in notes.items():
            if isinstance(note, dict) and letters.get(note_id):
                note["marker"] = letters[note_id]
    meta = dict(page.get("meta") or {})
    meta.setdefault("title", meta.get("seoTitle") or "")
    head = page.get("head") if isinstance(page.get("head"), dict) else {}
    return {"meta": meta, "content": {"head": head, "body": body, "footnotes": notes}, "uri": uri}


def normalize_uri(uri: str) -> str:
    """Accept any of the site's spellings and return '/scriptures/bofm/alma/32'."""
    uri = uri.strip()
    if uri.startswith("http"):
        uri = urllib.parse.urlparse(uri).path
    uri = uri.split("?")[0].split("#")[0]
    if uri.startswith("/study/"):
        uri = uri[len("/study"):]
    if uri.startswith(f"/{config.LANG}/"):
        uri = uri[len(config.LANG) + 1:]
    if not uri.startswith("/"):
        uri = "/" + uri
    return uri.rstrip("/") or "/"


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
