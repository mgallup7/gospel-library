// The library engine: runs in a Web Worker, keeps the SQLite file in the
// browser's private storage (OPFS), and answers the same questions the Python
// server does: search, document, resolve, browse. Mirrors gospel_library/search.py.
import sqlite3InitModule from "./vendor/sqlite3.mjs";
import * as S from "./lib/scriptures.js";
import { compileQuery, ftsPhrase, isNatural, naturalQuery, scopeCollections, quoteWords, quoteScore, sharedRun, alsoSpelled, spellOut, foldWord, TINY, QUESTION_WORDS, BOOK_WORDS } from "./lib/query.js";
import { passageNamed, parallelsOf } from "./lib/names.js";
import { findReferences } from "./lib/refs.js";
import { esc } from "./lib/format.js";
// Search by meaning lives in its own module; if it fails to load (a broken
// download, an old browser), search by words carries on without it. The
// message handler waits for this to settle, so the first call sees the outcome.
let Sem = null;
const semLoaded = import("./semantic.js").then((m) => { Sem = m; }).catch((err) => { console.warn("search by meaning is unavailable:", err?.message); });
// The model itself runs in a worker of its own when the app has handed one over
// (model-worker.js, attachModel), so loading it never stalls a search here; without
// one it runs in this worker, as it used to.
let modelPort = null, modelReady = false, modelFailed = null, modelLoading = null, modelSeq = 0, modelBase = null;
const modelPending = new Map();
const MODEL_WAIT = { load: 180000, embed: 8000, status: 5000 };
// A call to the model worker, with a wait it may not exceed: a worker iOS has killed, or one that
// never answers, must not hang every search behind it. On a timeout the channel is dropped and
// the model runs in this worker from then on.
function modelCall(method, params, onProgress) {
  return new Promise((resolve, reject) => {
    const id = ++modelSeq;
    const timer = setTimeout(() => {
      if (!modelPending.has(id)) return;
      modelPending.delete(id);
      reject(new Error(`the search model did not answer (${method})`));
      detachModel("no answer");
    }, MODEL_WAIT[method] || 10000);
    modelPending.set(id, { resolve, reject, onProgress, timer });
    try { modelPort.postMessage({ id, method, params }); } catch (err) { clearTimeout(timer); modelPending.delete(id); reject(err); detachModel(err.message); }
  });
}
// The model worker is gone or silent: the model runs here instead, loading in the background
function detachModel(why) {
  if (!modelPort) return;
  console.warn("search model worker dropped:", why);
  try { modelPort.onmessage = null; } catch (_) {}
  modelPort = null; modelReady = false; modelLoading = null;
  for (const [id, p] of modelPending) { clearTimeout(p.timer); p.reject(new Error("the search model worker stopped")); modelPending.delete(id); }
  if (Sem && modelBase && !Sem.ready()) Sem.load({ base: modelBase }).catch((err) => { modelFailed = err; });
}
function attachModel(port) {
  modelPort = port;
  port.onmessage = (e) => {
    const { id, result, error, progress } = e.data || {};
    const p = modelPending.get(id);
    if (!p) return;
    if (progress) { p.onProgress && p.onProgress(progress); return; }
    clearTimeout(p.timer);
    modelPending.delete(id);
    if (error) p.reject(new Error(error.message)); else p.resolve(result);
  };
}
const semReady = () => modelPort ? modelReady : !!(Sem && Sem.ready());
const semFailed = () => modelPort ? modelFailed : (Sem && Sem.failed()) || null;
function loadModel(base, onProgress) {
  modelBase = base;
  if (!modelPort) return Sem.load({ base, onProgress });
  if (modelReady) return Promise.resolve(true);
  if (modelLoading) return modelLoading;
  modelLoading = modelCall("load", { base }, onProgress).then(() => { modelReady = true; return true; }, (err) => { modelFailed = err; modelLoading = null; throw err; });
  return modelLoading;
}
async function embedText(text) {
  if (!modelPort) return Sem.embed(text, { query: true });
  return new Float32Array(await modelCall("embed", { text }));
}

const HL_OPEN = "\u0001", HL_CLOSE = "\u0002";
const LABELS = { handbook: "General Handbook", "come-follow-me": "Come, Follow Me", "preach-my-gospel": "Preach My Gospel", "missionary-standards": "Missionary Standards", manuals: "Manual", "study-helps": "Study Helps", hymns: "Hymns", scriptures: "Scriptures" };

let sqlite3 = null;
let pool = null;      // OPFS SAH pool util, when available
let db = null;
let mode = "none";    // "opfs" | "memory"
let current = null;   // { slot, version, builtAt }

// ------------------------------------------------------------------ rpc ----
self.onmessage = async (e) => {
  const { id, method, params } = e.data;
  const progress = (p) => self.postMessage({ id, progress: p });
  try {
    await semLoaded;
    if (exclusive) await exclusive.catch(() => {}); // an update being applied finishes first
    const fn = methods[method];
    if (!fn) throw new Error(`unknown method ${method}`);
    const result = await fn(params || {}, progress);
    self.postMessage({ id, result });
  } catch (err) {
    self.postMessage({ id, error: { message: err?.message || String(err), name: err?.name } });
  }
};

// One boot, shared: with the retries below it can take a few seconds, and a
// second call meanwhile must wait for it rather than find sqlite3 half set up.
let booting = null;
function boot() { return booting || (booting = bootOnce().catch((err) => { booting = null; throw err; })); }
async function bootOnce() {
  sqlite3 = await sqlite3InitModule({ print: () => {}, printErr: (m) => console.warn("[sqlite]", m) });
  if (typeof sqlite3.installOpfsSAHPoolVfs === "function") {
    // A reload starts this worker before the old one has let go of the access
    // handles, so a lock is first taken as a moment's wait: try again every
    // 400 ms for about 2.5 s, and only then call it another tab. A failed try
    // must keep the files (by default sqlite would try to delete the pool) and
    // the next must not be handed the cached failure.
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          pool = await installPool();
          break;
        } catch (err) {
          if (!isLock(err) || attempt >= 6) throw err;
          await new Promise((r) => setTimeout(r, 400));
        }
      }
      mode = "opfs";
    } catch (err) {
      // Another tab or window has the storage open: say so, rather than offering the download again
      locked = isLock(err);
      console.warn(locked ? "the library's storage is open in another tab" : "OPFS not available, library will live in memory for this session:", err?.message);
      pool = null;
      mode = "memory";
    }
  } else {
    mode = "memory";
  }
}
const isLock = (err) => /NoModificationAllowedError|createSyncAccessHandle|access handle/i.test(String(err?.name || "") + " " + String(err?.message || ""));
const installPool = () => sqlite3.installOpfsSAHPoolVfs({ name: "gospel-library", initialCapacity: 6, preserveOnInitFailure: true, forceReinitIfPreviouslyFailed: true });
// A file of its own name, so another tab's probe or the library's pool is never in the way
async function probeSyncHandle() {
  const name = `.probe-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  let root = null;
  try {
    root = await navigator.storage.getDirectory();
    const handle = await (await root.getFileHandle(name, { create: true })).createSyncAccessHandle();
    try {
      const size = handle.getSize();
      if (size && typeof size.then === "function") { await size.catch(() => {}); return false; }
      return typeof size === "number";
    } finally {
      try { const closed = handle.close(); if (closed && typeof closed.then === "function") await closed; } catch (_) {}
    }
  } catch (_) {
    return null;
  } finally {
    if (root) root.removeEntry(name).catch(() => {});
  }
}
let locked = false;
let exclusive = null; // a promise while a delta is being applied: other calls wait for it

// Closes the open library and forgets everything derived from it (search
// caches, the speaker index, the meaning index), so a newer library starts clean.
function closeDb() {
  if (db) { try { db.close(); } catch (_) {} db = null; }
  forgetDerived();
}
// Everything computed from the library's contents, dropped when those contents change
function forgetDerived() {
  speakerIndex = null; vocab = null; vocabBuild = null; vocabMade = null; stemReady = false; typoCache = new Map(); markCache = { key: "", re: null };
  lastRanked = null; originalsKnown = null; translitMap = null; lexiconAscii = null; concCache = new Map(); concDocsCache = new Map();
  bitIndex = null; bitIndexTried = false; docOfIndex = null; docOfRow = null; indexMade = null; scopeMasks = new Map(); building = null; libraryGen++;
  try { db && db.exec("DROP TABLE IF EXISTS temp.vocab"); } catch (_) {}
}

// Files of things worked out from the library (the meaning index, the vocabulary), kept in the browser's private
// storage beside it so the next launch reads them instead of working them out again. Each is
// named for the library's version; none is ever needed: a missing or unreadable one is rebuilt.
const KEPT = "gl-kept-";
const keptName = (kind) => (mode === "opfs" && current && current.version ? `${KEPT}${kind}-${String(current.version).replace(/[^\w.-]/g, "_")}.bin` : null);
async function readKept(name) {
  try {
    const root = await navigator.storage.getDirectory();
    return await (await (await root.getFileHandle(name)).getFile()).arrayBuffer();
  } catch (_) { return null; }
}
// parts[0] is the file's head and goes in last, so a write that is cut off leaves a file that
// does not read as one. Written a few megabytes at a time with a breath between, and given up
// (the file removed) when alive() says the library has changed meanwhile.
async function writeKept(name, parts, alive) {
  const root = await navigator.storage.getDirectory();
  const handle = await (await root.getFileHandle(name, { create: true })).createSyncAccessHandle();
  let ok = false;
  try {
    await handle.truncate(0);
    let at = parts[0].byteLength;
    for (const part of parts.slice(1)) {
      for (let o = 0; o < part.byteLength; o += 4 << 20) {
        const piece = part.subarray(o, o + (4 << 20));
        if ((await handle.write(piece, { at: at + o })) !== piece.byteLength) throw new Error("the storage is full");
        await new Promise((r) => setTimeout(r, 0));
        if (!alive()) throw new Error("the library changed");
      }
      at += part.byteLength;
    }
    await handle.write(parts[0], { at: 0 });
    await handle.flush();
    ok = true;
  } finally {
    try { await handle.close(); } catch (_) {}
    if (!ok) await root.removeEntry(name).catch(() => {});
  }
}
// Removes the kept files of one kind (or of every kind) except `keep`: those of older libraries
async function sweepKept(kind, keep) {
  try {
    const root = await navigator.storage.getDirectory();
    const stale = [];
    for await (const name of root.keys()) if (name.startsWith(KEPT + (kind ? kind + "-" : "")) && name !== keep) stale.push(name);
    for (const name of stale) await root.removeEntry(name).catch(() => {});
  } catch (_) {}
}

const methods = {
  // What this browser can do, reported before the storage is opened. The library needs sync
  // access handles, which exist only inside a worker, so the page cannot look for itself. An
  // earlier WebKit had the class with methods that returned promises, which sqlite cannot use:
  // one throwaway handle tells the two apart (null when that cannot be tried).
  async features() {
    const syncAccess = typeof FileSystemSyncAccessHandle === "function";
    const syncMethods = syncAccess ? await Promise.race([probeSyncHandle(), new Promise((r) => setTimeout(() => r(null), 2000))]) : false;
    return { syncAccess, syncMethods };
  },
  // Asked for by another window through the one that holds the library (app.js): the library is
  // open already, and is answered for as it stands, not closed and opened again under everyone.
  async openShared({ slot }) {
    await boot();
    if (db && current && (!slot || slot === current.slot)) return { hasLibrary: true, mode, ...current };
    return methods.open({ slot });
  },
  async open({ slot }) {
    await boot();
    // the page asks again every few seconds while another tab holds the storage: once that tab
    // has closed, the pool can be had, and this tab opens the library without a reload of the worker
    if (locked && pool === null) {
      try { pool = await installPool(); mode = "opfs"; locked = false; }
      catch (err) { if (!isLock(err)) locked = false; }
    }
    closeDb();
    if (mode === "opfs" && slot && pool.getFileNames().includes(slot)) {
      db = new pool.OpfsSAHPoolDb(slot);
      tune(db);
      const bundle = metaValue("bundle") || {};
      current = { slot, version: bundle.version || null, builtAt: bundle.built_at || null };
      setTimeout(buildVocabulary, 2500);
      return { hasLibrary: true, mode, ...current };
    }
    current = null;
    return { hasLibrary: false, mode, locked, files: mode === "opfs" ? pool.getFileNames() : [] };
  },

  async install({ passphrase, manifestUrl, slot }, progress) {
    await boot();
    const manifest = await (await fetch(manifestUrl, { cache: "no-store" })).json();
    const fileUrl = new URL(manifest.file + "?v=" + encodeURIComponent(manifest.version), manifestUrl).href;
    const sealed = await openSealed(fileUrl, passphrase, manifest.bundle_size, progress, { kind: "library" });
    const { header, next } = sealed;

    // The library in use stays open until the new one is downloaded, unpacked and
    // checked; a dropped connection halfway leaves the old library exactly as it was.
    const discard = (target) => { try { pool.unlink(target); } catch (_) {} };
    if (mode === "opfs") {
      const target = slot || "/library-a.sqlite";
      if (current && current.slot === target) closeDb();  // writing over the one in use: it has to be closed first
      if (pool.getFileNames().includes(target)) pool.unlink(target);
      try {
        await pool.importDb(target, next);
      } catch (err) {
        await sealed.done();
        discard(target);
        throw sealed.error() || err;
      }
      await sealed.done();
      if (sealed.error()) { discard(target); throw sealed.error(); }
      const fresh = new pool.OpfsSAHPoolDb(target);
      let count = 0;
      try { count = fresh.selectValue("SELECT COUNT(*) FROM documents"); }
      catch (_) { try { fresh.close(); } catch (__) {} discard(target); throw new Error("the downloaded library could not be read"); }
      if (!count) { try { fresh.close(); } catch (_) {} discard(target); throw new Error("the downloaded library is empty"); }
      closeDb();
      db = fresh;
      tune(db);
      current = { slot: target, version: manifest.version, builtAt: manifest.built_at };
      setTimeout(buildVocabulary, 2500);
    } else {
      const bytes = await sealed.all();
      const fresh = new sqlite3.oo1.DB();
      const p = sqlite3.wasm.allocFromTypedArray(bytes);
      const rc = sqlite3.capi.sqlite3_deserialize(fresh.pointer, "main", p, bytes.length, bytes.length,
        sqlite3.capi.SQLITE_DESERIALIZE_FREEONCLOSE | sqlite3.capi.SQLITE_DESERIALIZE_RESIZEABLE);
      if (rc) { try { fresh.close(); } catch (_) {} throw new Error("could not load the library into memory"); }
      let count = 0;
      try { count = fresh.selectValue("SELECT COUNT(*) FROM documents"); } catch (_) { try { fresh.close(); } catch (__) {} throw new Error("the downloaded library could not be read"); }
      if (!count) { try { fresh.close(); } catch (_) {} throw new Error("the downloaded library is empty"); }
      closeDb();
      db = fresh;
      tune(db);
      current = { slot: null, version: manifest.version, builtAt: manifest.built_at };
      setTimeout(buildVocabulary, 2500);
    }
    void header;
    return { hasLibrary: true, mode, ...current, manifest };
  },

  // A newer build, applied as a delta: only the documents changed since this device's build
  // are downloaded (a few megabytes rather than the whole library) and swapped in place, in
  // one transaction, which is kept only if the result is exactly the published library.
  // Mirrors gospel_library/delta.py apply_delta.
  async applyDelta({ passphrase, manifestUrl }, progress) {
    need();
    if (exclusive) await exclusive.catch(() => {});
    const work = (async () => {
      const manifest = await (await fetch(manifestUrl, { cache: "no-store" })).json();
      const have = current?.version || (metaValue("bundle") || {}).version || null;
      const entry = (manifest.deltas || []).find((d) => d.from === have);
      if (!entry) throw new Error("no delta from this build");
      const url = new URL(entry.file + "?v=" + encodeURIComponent(manifest.version), manifestUrl).href;
      const sealed = await openSealed(url, passphrase, entry.size, progress, { kind: "delta", from: have, version: manifest.version });
      let bytes = await sealed.all();
      const size = bytes.length;
      progress({ phase: "install", loaded: 0, total: 1 });
      db.exec("ATTACH DATABASE ':memory:' AS d");
      let attached = true;
      try {
        const p = sqlite3.wasm.allocFromTypedArray(bytes);
        bytes = null; // the copy in the wasm heap is the one used: one copy of the delta, not two, through the transaction
        const rc = sqlite3.capi.sqlite3_deserialize(db.pointer, "d", p, size, size,
          sqlite3.capi.SQLITE_DESERIALIZE_FREEONCLOSE | sqlite3.capi.SQLITE_DESERIALIZE_RESIZEABLE);
        if (rc) throw new Error("the update could not be read");
        const info = Object.fromEntries(rows("SELECT key, value FROM d.delta_meta").map((r) => [r.key, JSON.parse(r.value)]));
        if (info.from !== have) throw new Error("the update is for another build of the library");
        const cols = (t) => rows(`PRAGMA ${t.includes(".") ? t.split(".")[0] + "." : ""}table_info(${t.split(".").pop()})`).map((r) => r.name);
        const shared = (t) => { const a = new Set(cols(t)); return cols("d." + t).filter((c) => a.has(c)); };
        forgetDerived();
        db.exec("BEGIN");
        try {
          const gone = rows("SELECT id, par_first, par_last FROM documents WHERE uri IN (SELECT uri FROM d.documents UNION SELECT uri FROM d.removed)");
          const haveVec = !!value("SELECT COUNT(*) FROM sqlite_master WHERE name='vecbits'");
          for (const g of gone) {
            if (g.par_first !== null) {
              db.exec({ sql: "DELETE FROM paragraphs WHERE rowid BETWEEN ? AND ?", bind: [g.par_first, g.par_last] });
              if (haveVec) db.exec({ sql: "DELETE FROM vecbits WHERE paragraph_id BETWEEN ? AND ?", bind: [g.par_first, g.par_last] });
            }
            db.exec({ sql: "DELETE FROM footnotes WHERE document_id=?", bind: [g.id] });
            db.exec({ sql: "DELETE FROM documents WHERE id=?", bind: [g.id] });
          }
          const dc = shared("documents").join(",");
          db.exec(`INSERT INTO documents(${dc}) SELECT ${dc} FROM d.documents`);
          db.exec("INSERT INTO paragraphs(rowid, text, document_id, seq, pid, kind, verse) SELECT rowid, text, document_id, seq, pid, kind, verse FROM d.paragraphs");
          db.exec("INSERT INTO footnotes(id, document_id, note_id, marker, pid, html, text, refs) SELECT id, document_id, note_id, marker, pid, html, text, refs FROM d.footnotes");
          if (haveVec) db.exec("INSERT OR REPLACE INTO vecbits(paragraph_id, bits) SELECT paragraph_id, bits FROM d.vecbits");
          else if (value("SELECT COUNT(*) FROM d.vecbits")) {
            db.exec("CREATE TABLE vecbits(paragraph_id INTEGER PRIMARY KEY, bits BLOB NOT NULL)");
            db.exec("INSERT INTO vecbits(paragraph_id, bits) SELECT paragraph_id, bits FROM d.vecbits");
          }
          const cc = shared("collections").join(","), bc = shared("books").join(",");
          db.exec("DELETE FROM collections");
          db.exec(`INSERT INTO collections(${cc}) SELECT ${cc} FROM d.collections`);
          db.exec("DELETE FROM books");
          db.exec(`INSERT INTO books(${bc}) SELECT ${bc} FROM d.books`);
          db.exec("INSERT OR REPLACE INTO meta(key, value) SELECT key, value FROM d.meta");
          const got = await libraryVersion();
          // the FTS index's size table has one row per paragraph: the same count as the index
          // itself without reading all of its text (delta.py paragraph_count counts the same way)
          const pars = value("SELECT COUNT(*) FROM paragraphs_docsize");
          if (got !== info.to || pars !== info.paragraphs_total) throw new Error(`the update did not reproduce the library (${got} vs ${info.to}, ${pars} vs ${info.paragraphs_total} paragraphs)`);
          db.exec("COMMIT");
        } catch (err) {
          try { db.exec("ROLLBACK"); } catch (_) {}
          throw err;
        } finally {
          forgetDerived();
        }
        try { db.exec("DETACH DATABASE d"); } catch (_) {} attached = false;
        progress({ phase: "install", loaded: 1, total: 1 });
        current = { ...(current || {}), version: info.to, builtAt: manifest.built_at };
        setTimeout(buildVocabulary, 1500);
        return { hasLibrary: true, mode, ...current, manifest, applied: { changed: info.documents_changed, removed: info.documents_removed, vectors: info.vecbits, bytes: size } };
      } finally {
        if (attached) { try { db.exec("DETACH DATABASE d"); } catch (_) {} }
      }
    })();
    exclusive = work;
    try { return await work; } finally { if (exclusive === work) exclusive = null; }
  },

  // The shelves' small tables, mended. Deltas built before November 10, 2026 carried the books
  // table without its contents lists (toc_json) or a conference's year and month, so a device
  // that took one found Preach My Gospel, the Handbook and the conferences empty. Every build
  // now publishes those tables whole as books.bin; a device whose books have no contents at all
  // fetches it (small) and is whole again, with nothing else touched.
  async healBooks({ passphrase, manifestUrl, force = false }) {
    need();
    const damaged = () => value("SELECT COUNT(*) FROM books") > 0 && value("SELECT COUNT(*) FROM books WHERE toc_json IS NOT NULL") === 0;
    if (!force && !damaged()) return { healed: false };
    if (exclusive) await exclusive.catch(() => {});
    const work = (async () => {
      const manifest = await (await fetch(manifestUrl, { cache: "no-store" })).json();
      if (!manifest.books || !manifest.books.file) return { healed: false, reason: "the published library has no books file yet" };
      const url = new URL(manifest.books.file + "?v=" + encodeURIComponent(manifest.version), manifestUrl).href;
      const sealed = await openSealed(url, passphrase, manifest.books.size, () => {}, { kind: "books" });
      let bytes = await sealed.all();
      const size = bytes.length;
      db.exec("ATTACH DATABASE ':memory:' AS d");
      try {
        const p = sqlite3.wasm.allocFromTypedArray(bytes);
        bytes = null;
        const rc = sqlite3.capi.sqlite3_deserialize(db.pointer, "d", p, size, size,
          sqlite3.capi.SQLITE_DESERIALIZE_FREEONCLOSE | sqlite3.capi.SQLITE_DESERIALIZE_RESIZEABLE);
        if (rc) throw new Error("the books file could not be read");
        if (!value("SELECT COUNT(*) FROM d.books WHERE toc_json IS NOT NULL")) throw new Error("the books file holds no contents lists");
        const cols = (t) => rows(`PRAGMA ${t.includes(".") ? t.split(".")[0] + "." : ""}table_info(${t.split(".").pop()})`).map((r) => r.name);
        const shared = (t) => { const a = new Set(cols(t)); return cols("d." + t).filter((c) => a.has(c)); };
        db.exec("BEGIN");
        try {
          const cc = shared("collections").join(","), bc = shared("books").join(",");
          db.exec("DELETE FROM collections");
          db.exec(`INSERT INTO collections(${cc}) SELECT ${cc} FROM d.collections`);
          db.exec("DELETE FROM books");
          db.exec(`INSERT INTO books(${bc}) SELECT ${bc} FROM d.books`);
          // every document must still have its shelf and its book
          if (value("SELECT COUNT(*) FROM documents d WHERE NOT EXISTS (SELECT 1 FROM collections c WHERE c.id = d.collection_id)")) throw new Error("the books file does not fit this library");
          db.exec("COMMIT");
        } catch (err) { try { db.exec("ROLLBACK"); } catch (_) {} throw err; }
        forgetDerived();
        return { healed: true, books: value("SELECT COUNT(*) FROM books WHERE toc_json IS NOT NULL") };
      } finally { try { db.exec("DETACH DATABASE d"); } catch (_) {} }
    })();
    exclusive = work;
    try { return await work; } finally { if (exclusive === work) exclusive = null; }
  },

  async manifest({ manifestUrl }) {
    const r = await fetch(manifestUrl, { cache: "no-store" });
    if (!r.ok) throw new Error(`manifest ${r.status}`);
    return r.json();
  },

  async forget({ slot }) {
    if (!slot || (current && current.slot === slot)) {
      closeDb();
      current = null;
      await sweepKept(null, null); // what was worked out from it goes with it
    }
    if (mode === "opfs" && slot && pool.getFileNames().includes(slot)) pool.unlink(slot);
    return { ok: true };
  },

  async stats() { need(); return stats(); },
  // The app hands over one end of a channel to the model worker (see model-worker.js).
  async attachModel({ port }) { if (port) attachModel(port); return { ok: !!port }; },
  async detachModel({ why = "the app said so" } = {}) { detachModel(why); return { ok: true }; },
  // A small sealed file published beside the library (the owner's private
  // writing skills), unlocked with the same passphrase and returned as text.
  async unseal({ url, passphrase }) {
    const resp = await fetch(url, { cache: "no-store" });
    if (!resp.ok) throw new Error(`could not download (${resp.status})`);
    const buf = new Uint8Array(await resp.arrayBuffer());
    const dv = new DataView(buf.buffer);
    if (new TextDecoder().decode(buf.subarray(0, 6)) !== "GLIB1\n") throw new Error("not a sealed file");
    const hlen = dv.getUint32(6);
    const header = JSON.parse(new TextDecoder().decode(buf.subarray(10, 10 + hlen)));
    const key = await deriveKey(passphrase, header);
    const prefix = b64(header.nonce_prefix);
    let pos = 10 + hlen;
    const parts = [];
    for (let i = 0; i < header.chunks; i++) {
      const clen = dv.getUint32(pos); pos += 4;
      const ct = buf.subarray(pos, pos + clen); pos += clen;
      const iv = new Uint8Array(12); iv.set(prefix, 0); new DataView(iv.buffer).setUint32(8, i);
      try { parts.push(new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: u32(i) }, key, ct))); }
      catch (_) { throw new Error("That passphrase does not unlock this file."); }
    }
    let plain = new Blob(parts);
    if (header.compressed) plain = new Blob([await new Response(plain.stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer()]);
    return await plain.text();
  },
  async search(params) { need(); return search(params); },
  // Search by meaning: the model's state, and loading it (35 MB once).
  async semanticStatus() { return semanticStatus(); },
  async loadSemantic({ base }, progress) { need(); return loadSemantic(base, progress); },
  async semanticEmbed({ text }) { return Array.from(await embedQuery(String(text || ""))); },
  // How this session came by what it works out from the library (built, or read from its kept file), for the tests
  async keptStatus() { return { meaning: indexMade ? { ...indexMade } : null, vocabulary: vocabMade ? { ...vocabMade } : null }; },
  // The paragraphs nearest a text by meaning alone, with their scores: the index's own ranking, for the tests
  async semanticNearest({ text, k = 50 }) { need(); const idx = semanticIndex(); return idx ? idx.topK(await embedQuery(String(text || "")), k) : null; },
  async doc({ id, uri }) { need(); return document(id, uri); },
  async resolve({ href }) { need(); return resolve(href); },
  async speakers({ q }) { need(); return speakers(q); },
  async browse({ collection }) { need(); return browse(collection); },
  async book({ uri, id }) { need(); return bookToc(uri, id); },
  // What the library holds, by its own structure, for Claude's browse tool (ask.js): a question
  // about "the latest conference" or "the apostles' talks" is answered by listing that
  // conference's talks with each speaker's calling and reading them, not by searching for words.
  async outline(params) { need(); return outline(params || {}); },
  // Every hymn by its number, for the number pad: the two hymnbooks never share a number
  // (1 to 341, and 1001 on), so the number alone names the hymn. Seven hymns are held without
  // their words (licensing); the pad says so before one is opened.
  async hymns() {
    need();
    let found;
    try {
      found = rows(`SELECT d.id, d.title, d.subtitle, b.uri AS book_uri, b.title AS book FROM documents d
                    JOIN collections c ON c.id = d.collection_id LEFT JOIN books b ON b.id = d.book_id
                    WHERE c.slug = 'hymns' AND d.subtitle GLOB '[0-9]*'`);
    } catch (_) { return { hymns: [], books: [] }; } // a library from before subtitles were kept
    let bare = new Set();
    try { bare = new Set(rows(`SELECT DISTINCT document_id AS id FROM paragraphs WHERE paragraphs MATCH '"due to licensing limitations"'`).map((r) => Number(r.id))); } catch (_) {}
    const hymns = [];
    for (const d of found) {
      if (!/^\d{1,4}$/.test(d.subtitle)) continue;
      hymns.push({ n: Number(d.subtitle), id: d.id, title: d.title, book_uri: d.book_uri, words: !bare.has(Number(d.id)) });
    }
    hymns.sort((x, y) => x.n - y.n);
    const books = [];
    for (const h of hymns) {
      let b = books.find((x) => x.uri === h.book_uri);
      if (!b) { b = { uri: h.book_uri, title: found.find((d) => d.book_uri === h.book_uri).book, first: h.n, last: h.n, count: 0 }; books.push(b); }
      b.last = Math.max(b.last, h.n); b.first = Math.min(b.first, h.n); b.count++;
    }
    return { hymns, books };
  },
  async recent() { need(); return recent(); },
  // The Come, Follow Me lesson for this week (and the next), from the lesson titles' dates.
  async thisWeek({ today = null } = {}) { need(); return thisWeek(today ? new Date(today) : new Date()); },
  async scriptures() { need(); return shelf(); },
  async context({ doc_id, pid, before = 1, after = 1 }) { need(); return context(Number(doc_id), pid, before, after); },
  async verses({ words, volume = "all", limit = 400 }) { need(); return allVerses(words, volume, limit); },
  async matches(params) { need(); return allMatches(params || {}); },
  // Every passage a search's words matched, in reading order, counted the way the search counted them
  async concordance(params) { need(); return concordance(params || {}); },
  // The Hebrew Bible and Greek New Testament, word by word.
  async originalsInfo() { need(); return haveOriginals() ? metaValue("originals") : null; },
  async original(params) { need(); return originalWords(params || {}); },
  async lexicon({ strongs, limit = 80 }) { need(); return lexiconEntry(strongs, limit); },
  async morph({ code }) { need(); return morphCodes(code); },
  async originalsFor({ word }) { need(); return originalsFor(word); },
  async originalSearch(params) { need(); return originalSearch(params || {}); },
  async locate(params) { need(); return locate(params || {}); },
  // Topical Guide, Bible Dictionary and Guide to the Scriptures entries for some English words
  async studyHelps({ words = [] }) { need(); return studyHelps(words); },
};

function need() { if (!db) throw new Error("no library is loaded yet"); }
function tune(d) { d.exec("PRAGMA temp_store=MEMORY; PRAGMA cache_size=-48000;"); } // 48 MB of page cache: the FTS index of a 150 MB library

// --------------------------------------------------------------- helpers ----
class ByteReader {
  constructor(stream, total, onProgress) {
    this.reader = stream.getReader();
    this.buf = new Uint8Array(0);
    this.loaded = 0;
    this.total = total;
    this.onProgress = onProgress;
    this.lastReport = 0;
  }
  async exact(n) {
    while (this.buf.length < n) {
      const { value, done } = await this.reader.read();
      if (done) throw new Error("the download ended early");
      this.loaded += value.byteLength;
      if (this.loaded - this.lastReport > 262144) { this.lastReport = this.loaded; this.onProgress(this.loaded); }
      const merged = new Uint8Array(this.buf.length + value.byteLength);
      merged.set(this.buf, 0); merged.set(value, this.buf.length);
      this.buf = merged;
    }
    const out = this.buf.slice(0, n);
    this.buf = this.buf.slice(n);
    return out;
  }
}

// A sealed file (the library, a delta): the header is read and checked, then the chunks are
// decrypted one by one into a gzip inflater; next() hands out the plain bytes as they come,
// all() collects them, done() waits for the decrypting to finish (error() says how it went).
async function openSealed(url, passphrase, total, progress, expect = {}) {
  const resp = await fetch(url, { cache: "no-store" });
  if (!resp.ok) throw new Error(`could not download the library (${resp.status})`);
  total = total || Number(resp.headers.get("Content-Length")) || 0;
  const reader = new ByteReader(resp.body, total, (loaded) => progress({ phase: "download", loaded, total }));
  const magic = new TextDecoder().decode(await reader.exact(6));
  if (magic !== "GLIB1\n") throw new Error("that file is not a library bundle");
  const hlen = new DataView((await reader.exact(4)).buffer).getUint32(0);
  const header = JSON.parse(new TextDecoder().decode(await reader.exact(hlen)));
  for (const [k, v] of Object.entries(expect)) {
    if (header[k] !== undefined && header[k] !== v) throw new Error(`that file is not the ${expect.kind || "library"} that was expected`);
  }
  const key = await deriveKey(passphrase, header);
  const prefix = b64(header.nonce_prefix);
  const inflater = new DecompressionStream("gzip");
  const writer = inflater.writable.getWriter();
  const out = inflater.readable.getReader();
  let producerError = null;
  const producer = (async () => {
    try {
      for (let i = 0; i < header.chunks; i++) {
        const clen = new DataView((await reader.exact(4)).buffer).getUint32(0);
        const ct = await reader.exact(clen);
        const iv = new Uint8Array(12);
        iv.set(prefix, 0);
        new DataView(iv.buffer).setUint32(8, i);
        let plain;
        try {
          plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: u32(i) }, key, ct);
        } catch (_) {
          throw new Error(i === 0 ? "That passphrase does not unlock this library." : "The download was damaged; try again.");
        }
        await writer.write(new Uint8Array(plain));
      }
      await writer.close();
    } catch (err) {
      producerError = err;
      try { await writer.abort(err); } catch (_) {}
    }
  })();
  let written = 0;
  const next = async () => {
    const { value, done } = await out.read();
    if (producerError) throw producerError;
    if (done) return undefined;
    written += value.byteLength;
    progress({ phase: "install", loaded: written, total: header.plain_size || 0 });
    return value;
  };
  const done = () => producer;
  const all = async () => {
    const chunks = [];
    let chunk;
    while ((chunk = await next()) !== undefined) chunks.push(chunk);
    await producer;
    if (producerError) throw producerError;
    return concat(chunks);
  };
  return { header, next, all, done, error: () => producerError };
}

// The library's version, computed the way the nightly build computes it (delta.py library_version):
// the text, then everything else a device holds that can change on its own.
async function libraryVersion() {
  versionIndexes();
  const lines = rows("SELECT uri, content_hash AS h FROM documents ORDER BY uri").map((r) => `${r.uri}:${r.h === null || r.h === undefined ? "None" : r.h}\n`).join("");
  const content = (await sha256hex(lines)).slice(0, 16);
  const table = ["vecbits", "vectors"].find((t) => value("SELECT COUNT(*) FROM sqlite_master WHERE name=?", [t]));
  const v = table ? row(`SELECT COUNT(*) AS c, COALESCE(MAX(paragraph_id), 0) AS m FROM ${table}`) : { c: 0, m: 0 };
  const model = (metaValue("embeddings") || {}).model || "";
  const originals = (metaValue("originals") || {}).format || "";
  return (await sha256hex(`${content}|vectors:${v.c}:${v.m}|model:${model}|originals:${originals}`)).slice(0, 16);
}
// The covering indexes behind libraryVersion and stats (db.py SCHEMA, delta.py VERSION_INDEXES).
// content_hash and fetched_at sit after body_html, so without them both read every document's
// overflow pages. A library built before they shipped gets them here, once; a library that
// cannot be written to just goes on without. When the library carries planner statistics, a
// new index needs its own, or the planner guesses it is huge and keeps the old plan.
const VERSION_INDEXES = [["documents_version", "documents(uri, content_hash)"], ["documents_stats", "documents(collection_id, word_count, fetched_at)"]];
function versionIndexes() {
  if (value("SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name IN ('documents_version', 'documents_stats')") === VERSION_INDEXES.length) return;
  const analyzed = !!value("SELECT COUNT(*) FROM sqlite_master WHERE name='sqlite_stat1'");
  for (const [name, on] of VERSION_INDEXES) {
    try { db.exec(`CREATE INDEX IF NOT EXISTS ${name} ON ${on}`); if (analyzed) db.exec(`ANALYZE ${name}`); } catch (_) {}
  }
}
async function sha256hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function deriveKey(passphrase, header) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(passphrase), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: b64(header.salt), iterations: header.iterations || 310000, hash: "SHA-256" },
    base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
}
function b64(s) { return Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); }
function u32(n) { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n); return b; }
function concat(chunks) {
  const total = chunks.reduce((n, c) => n + c.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.byteLength; }
  return out;
}
async function inflate(blob) {
  if (!blob) return "";
  if (typeof blob === "string") return blob;
  const ds = new DecompressionStream("deflate");
  return new Response(new Blob([blob]).stream().pipeThrough(ds)).text();
}
function rows(sql, bind = []) { return bind.length ? db.selectObjects(sql, bind) : db.selectObjects(sql); }
function row(sql, bind = []) { return (bind.length ? db.selectObject(sql, bind) : db.selectObject(sql)) || null; }
function value(sql, bind = []) { return bind.length ? db.selectValue(sql, bind) : db.selectValue(sql); }
function metaValue(key) { const r = row("SELECT value FROM meta WHERE key=?", [key]); return r ? JSON.parse(r.value) : null; }

// ------------------------------------------------------------- labelling ----
function docLabel(r) {
  const coll = r.collection;
  if (coll === "general-conference" && r.year) return `${r.month === 4 ? "April" : "October"} ${r.year} General Conference`;
  if (coll && coll.startsWith("jsp-")) return `Joseph Smith Papers${r.book_title ? `, ${r.book_title}` : ""}`;
  if (r.volume) return r.volume;
  // A manual's own title names the edition or volume (the service missionary
  // edition of the Missionary Standards, this year's Come, Follow Me, the
  // Topical Guide), which the collection name alone would hide.
  if (r.book_title && coll !== "scriptures") return r.book_title;
  return LABELS[coll] || coll || "";
}
function citation(r, verse = null) {
  if (r.book_slug) {
    const b = S.book(r.book_slug);
    if (b) {
      let chapter = r.chapter;
      if (chapter !== null && chapter !== undefined && /^\d+$/.test(String(chapter))) chapter = parseInt(chapter, 10);
      return chapter !== null && chapter !== undefined ? S.citation(b, chapter, verse) : S.citation(b);
    }
  }
  if (r.collection === "general-conference") {
    const when = r.year ? `${r.month === 4 ? "Apr" : "Oct"} ${r.year}` : "";
    return [r.author || "", `“${r.title}”`, when].filter(Boolean).join(", ");
  }
  return r.title;
}
function summary(r) {
  return {
    doc_id: r.id ?? r.document_id, uri: r.uri, title: r.title, author: r.author, year: r.year, month: r.month,
    session: r.session, collection: r.collection, book_slug: r.book_slug, book_name: r.book_name,
    chapter: r.chapter, volume: r.volume, book_title: r.book_title || null, label: docLabel(r),
  };
}
function highlight(snip) { return esc(snip).replaceAll(HL_OPEN, "<mark>").replaceAll(HL_CLOSE, "</mark>"); }
let markCache = { key: "", re: null };
function markTerms(text, terms) {
  const escaped = esc(text); // (?<!&) below: the amp of an &amp; or the quot of a &quot; is not a word to mark
  const key = terms.join("\u0001");
  if (markCache.key !== key) {
    const stems = [...new Set(terms.map((t) => t.toLowerCase()).filter((t) => t.length >= 2))].sort((a, b) => b.length - a.length);
    markCache = { key, re: stems.length ? new RegExp("\\b(?<!&)(" + stems.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\w*").join("|") + ")", "gi") : null };
  }
  return markCache.re ? escaped.replace(markCache.re, "<mark>$1</mark>") : escaped;
}

// ----------------------------------------------------------------- search ----
// Surnames of conference speakers, for recognising "what did Nelson say".
let speakerIndex = null;
function speakersBySurname() {
  if (speakerIndex) return speakerIndex;
  const rows_ = rows("SELECT author AS name, COUNT(*) AS n FROM documents WHERE author IS NOT NULL AND author != '' GROUP BY author HAVING n >= 2");
  const bySurname = new Map();
  for (const r of rows_) {
    const surname = r.name.replace(/^(President|Elder|Sister|Brother|Bishop)\s+/, "").trim().split(/\s+/).pop().toLowerCase().replace(/[^a-z]/g, "");
    if (surname.length < 3) continue;
    const prev = bySurname.get(surname);
    if (!prev || r.n > prev.n) bySurname.set(surname, { name: r.name, n: r.n });
  }
  // Use the surname alone as the filter so every form of the name matches ("Russell M. Nelson", "President Russell M. Nelson").
  speakerIndex = [...bySurname.entries()].map(([surname, v]) => ({ surname, name: surname.charAt(0).toUpperCase() + surname.slice(1), full: v.name }));
  return speakerIndex;
}

async function search(params) {
  const { q, scope = null, typeahead = false, light = false, asTyped = false, limit = 40, offset = 0, speaker = null, from = null, to = null, book = null, edition = null, exclude_edition = null, group = "passages", within = null } = params;
  const t0 = performance.now();
  // Hebrew or Greek letters, or a Strong's number, search the original texts.
  const bibleScope = !scope || ["all", "scriptures", "ot", "nt", "bible"].includes(scope);
  if (group === "passages" && bibleScope && originalKind(q) && haveOriginals()) {
    const r = originalSearch({ q, limit, offset, scope, within });
    r.ms = Math.round((performance.now() - t0) * 10) / 10;
    return r;
  }
  const filters = { scope, speaker, from, to, book, edition, exclude_edition, within };
  if (group === "documents") return searchDocuments(q, { ...filters, typeahead, limit, offset, t0 });
  // Pressing return on a question or a few words: the words and the meaning
  // together, the exact phrase first, hits folded by chapter or talk. The
  // list is kept so "show more" needs no second embedding.
  // (a "light" search, the kind Claude's widening pass runs, goes by words alone and is not kept)
  const key = JSON.stringify([q, scope, speaker, from, to, book, edition, exclude_edition, within, asTyped, semReady()]);
  if (!typeahead && !light && lastRanked && lastRanked.key === key) return page(lastRanked.out, offset, limit, t0);
  // Kept only if the library is the one the search began on: a search that waited on the model
  // while an update was applied may have read rows the update then rolled back.
  const gen = libraryGen;
  const out = await rankedSearch(q, { ...filters, typeahead, light, asTyped });
  if (!typeahead && !light && gen === libraryGen) lastRanked = { key, out };
  return page(out, offset, limit, t0);
}
let lastRanked = null;
function page(out, offset, limit, t0) {
  return { ...out, hits: out.hits.slice(offset, offset + limit), ms: Math.round((performance.now() - t0) * 10) / 10 };
}

// Which paragraphs a search may return, and how much each shelf and kind of
// paragraph counts. A chosen shelf is searched as an equal; otherwise the
// scriptures and the prophets rank above lists and study helps.
const SHELF_PRIOR = { scriptures: 1, "general-conference": 1, "preach-my-gospel": 0.95, "missionary-standards": 0.95, handbook: 0.9, "come-follow-me": 0.9, manuals: 0.85, hymns: 0.85, "study-helps": 0.4 };
function prior(hit, scoped) {
  let p = scoped ? 1 : (SHELF_PRIOR[hit.collection] ?? (hit.collection && hit.collection.startsWith("jsp-") ? 0.85 : 0.9));
  const words = hit.text ? hit.text.split(/\s+/).length : 0;
  if (words < 6) p *= 0.6; else if (words < 12) p *= 0.85;
  if (hit.kind === "summary" || hit.kind === "heading") p *= 0.8;
  return p;
}

// A short prefix typed ("fai", "the lo") would make the index walk every term that starts
// with it; instead the vocabulary (already in memory for the spell-corrector) names the
// most common words that do, and the query asks for those, so a keystroke costs the same
// as a word. Longer prefixes are left to the index, which handles them well.
const PREFIX_WORDS = 12;
function expandPrefix(match) {
  const m = /"([^"]*)"\*$/.exec(match);
  if (!m) return match;
  const parts = m[1].split(/\s+/).filter(Boolean);
  const last = parts[parts.length - 1];
  if (!last || last.length > 4 || last.length < 2) return match;
  if (!vocab) { buildVocabulary(); return match; } // not built yet: the plain prefix, and the build starts
  let candidates = [];
  try { candidates = vocab.filter(([t]) => t.startsWith(last)).sort((a, b) => b[1] - a[1]).slice(0, PREFIX_WORDS).map(([t]) => t); } catch (_) { return match; }
  if (!candidates.length) return match;
  if (!candidates.includes(last) && candidates.length >= PREFIX_WORDS) candidates[candidates.length - 1] = last; // the word itself, if it is one
  const head = parts.slice(0, -1).join(" ");
  const alts = candidates.map((t) => `"${head ? head + " " : ""}${t}"`);
  // FTS5 takes two phrases side by side as AND, but not a phrase beside a group: say AND
  const before = match.slice(0, m.index).trimEnd();
  const glue = !before ? "" : /\b(OR|AND|NOT)$|\($/.test(before) ? " " : " AND ";
  return before + glue + `(${alts.join(" OR ")})`;
}

// The place in the shelves a search is kept to (the reader is inside a book of scripture, a year of
// conference, a manual, or one series of the Papers): it narrows every part of the search.
function keepWithin(cq, within) {
  if (!within) return cq;
  if (within.book && S.book(within.book)) { cq.bookSlug = within.book; cq.within = true; }
  else if (within.bookUri) { cq.bookUri = String(within.bookUri); cq.within = true; }
  else if (Number(within.year)) { cq.yearFrom = cq.yearTo = Number(within.year); cq.within = true; }
  else if (within.series && /^[\w-]+$/.test(within.series)) { cq.collections = [`jsp-${within.series}`]; cq.within = true; }
  return cq;
}
function baseQuery(q, { scope, speaker, from, to, book, edition, exclude_edition, typeahead, within }) {
  // the compiled query also carries any explicit syntax (quotes, -word, speaker:, year:, in:)
  const cq = compileQuery(q, { typeahead, scope: VOLUMES[scope] ? "scriptures" : scope });
  if (VOLUMES[scope]) cq.volume = VOLUMES[scope];
  if (speaker) cq.speaker = speaker;
  if (from) cq.yearFrom = Number(from);
  if (to) cq.yearTo = Number(to);
  if (book) { const ref = S.parseReference(book); if (ref) cq.bookSlug = ref.book.slug; }
  if (edition) cq.edition = edition;
  if (exclude_edition) cq.excludeEdition = exclude_edition;
  return keepWithin(cq, within);
}

async function rankedSearch(q, opts) {
  const { scope, typeahead, light = false, asTyped = false } = opts;
  const out = { query: q, hits: [], total: 0, documents: [], jump: null, titles: [], smart: null };
  const raw = String(q || "").trim();
  const explicit = /"|(^|\s)-\w|\b(OR|AND|NOT)\b|\w+:\S/.test(raw);
  const natural = !explicit && isNatural(raw);
  // A transliterated Hebrew or Greek word ("hesed", "logos") is looked up before the typo
  // corrector can turn it into an English word it is not; the hint leads the results.
  // (a hint is an extra: whatever goes wrong in finding one must not stop the search itself)
  let hint = null;
  if (!typeahead && !light) { try { hint = transliterationHint(raw); } catch (err) { hint = null; console.warn("no original-language hint:", err && err.message); } }
  const fixed = !explicit && !asTyped && !hint ? correctTypos(spellOut(raw), { typeahead }) : { text: raw, changes: [] };
  const n = natural ? naturalQuery(fixed.text, speakersBySurname()) : null;
  // cqUser: only what he set himself (the scope, the Filters sheet, typed syntax). cq: that, and what
  // the words of a question were read as (a speaker, a shelf, years, "in alma"). The reading is a
  // guess: the phrase as typed is looked for outside it, and a guess that leaves nothing is dropped.
  const cqUser = baseQuery(natural ? termsOnly(n) : fixed.text, opts);
  const cq = { ...cqUser, collections: [...cqUser.collections] };
  const guessed = [];
  if (n) {
    if (!opts.noGuess && !cqUser.within) { // inside a book he chose, the words are not read as another place
      if (n.scope) { cq.collections = scopeCollections(n.scope); guessed.push("scope"); }
      if (!cq.speaker && n.speaker) { cq.speaker = n.speaker; guessed.push("speaker"); }
      if (!cq.yearFrom && n.yearFrom) { cq.yearFrom = n.yearFrom; cq.yearTo = n.yearTo; guessed.push("years"); }
      if (!cq.bookSlug && n.bookSlug) { cq.bookSlug = n.bookSlug; guessed.push("book"); }
    }
    cq.terms = n.terms;
    cqUser.terms = n.terms;
  }
  const scoped = cq.collections.length > 0;
  // a reference typed ("Alma 32:21", "d&c 76 22") opens the chapter
  if (!(cq.speaker || cq.yearFrom)) {
    const ref = S.parseReference(raw.replace(/\s*[;.]\s*(?=\d)/g, ":")) || (fixed.text !== raw ? S.parseReference(fixed.text.replace(/\s*[;.]\s*(?=\d)/g, ":")) : null);
    if (ref) {
      const r = row("SELECT id, title FROM documents WHERE uri=?", [ref.uri]);
      out.jump = { label: ref.label, uri: ref.uri, pid: ref.pid, doc_id: r ? r.id : null, title: r ? r.title : S.citation(ref.book, ref.chapter), verse_end: ref.verseEnd };
    }
  }
  // a passage asked for by its name ("Moroni's promise", "the Beatitudes"): its reference as a card to
  // open, above whatever the words find (it is offered, not opened: the name may be meant as words)
  if (!out.jump && !explicit) {
    const named = passageNamed((n && n.quote) || raw);
    const ref = named ? S.parseReference(named.ref) : null;
    if (ref) {
      const r = row("SELECT id, title FROM documents WHERE uri=?", [ref.uri]);
      if (r) out.jump = { label: `${named.name} · ${ref.label}`, uri: ref.uri, pid: ref.pid, doc_id: r.id, title: r.title, verse_end: ref.verseEnd, named: true };
    }
  }
  // a printed page asked for by its book ("PMG p. 28", "Book of Mormon page 288"): where that page begins
  if (!out.jump && !explicit && !typeahead) {
    let at = null;
    try { at = await pageJump(raw); } catch (err) { at = null; console.warn("no page lookup:", err && err.message); }
    if (at) out.jump = { label: `${at.book}, page ${at.page}`, uri: at.uri, pid: at.pid, doc_id: at.doc_id, title: at.title, page: at.page };
  }
  const placed = !!out.jump && !out.jump.named; // a reference typed: the search is that place
  const terms = (n ? n.terms : cq.terms) || [];
  // The line as typed, word by word (the question around it taken off): what a passage is scored against.
  const coreLine = n && n.core && n.core.split(" ").length >= 3 ? n.core : null; // a question's own words, when enough are left to be a line
  // a question ("what did jesus say about being perfect") is scored on what it asks about, not on its own wording
  const asked = !!n && !n.quote && /^(?:(?:what|where|who|which|how|why|when)\s+(?:did|does|do|is|are|was|were|can|could|should|would|will|verse|scripture|passage)|find|show|give|tell|list)\b/i.test(fixed.text.trim());
  const line = (n && n.quote) || coreLine || (asked ? n.terms.join(" ") : null) || (n && n.rest) || fixed.text.replace(/\b\w+:("[^"]*"|\S+)/g, " ");
  const typed = explicit ? [] : quoteWords(line);
  const quoteLike = typed.length >= 3 && typed.length <= 24 && !placed;
  const partial = typeahead && !/\s$/.test(String(q || "")) && typed.length > 0 && typed[typed.length - 1].length >= 2;
  // the words shown as found, and marked in the passages: for a typed line, every word of it that carries weight
  const shownTerms = quoteLike && !asked ? [...new Set(typed.filter((w) => !TINY.has(w) && w.length > 1))] : (n ? n.terms : cq.terms);
  const smartOf = (extra) => ({ terms: shownTerms, speaker: cq.speaker, scope: n && n.scope && guessed.includes("scope") ? n.scope : (scope && scope !== "all" ? scope : null), book: cq.bookSlug, years: cq.yearFrom || cq.yearTo ? [cq.yearFrom || null, cq.yearTo || null] : null, corrected: fixed.changes, natural: !!n, ...extra });
  if (!cq.match && !terms.length && !quoteLike) { out.smart = smartOf({ exact: false, semantic: false }); return out; }
  if (typeahead && cq.match) cq.match = expandPrefix(cq.match);
  const words = expandTerms(shownTerms && shownTerms.length ? shownTerms : typed.filter((w) => !TINY.has(w)));

  const ranked = new Map();  // paragraph_id -> {hit, lex, sem, exact}
  const take = (r, slot, rank) => {
    let e = ranked.get(r.paragraph_id);
    if (!e) { e = { hit: hitOf(r, words), lex: null, sem: null, sems: null, exact: false }; ranked.set(r.paragraph_id, e); }
    if (slot === "lex" && e.lex === null) e.lex = rank;
    if (slot === "sem" && e.sem === null) e.sem = rank;
    if (slot === "sems" && e.sems === null) e.sems = rank;
    if (slot === "cited" && e.cited === undefined) e.cited = rank;
    if (slot === "exact") { e.exact = true; if (e.lex === null) e.lex = rank; }
    return e;
  };
  // 1. The exact phrase as typed, wherever it is: under his own filters, never under a guessed one.
  const phraseWords = raw.split(/\s+/).filter(Boolean);
  const plain = !explicit && phraseWords.length >= 2 && phraseWords.length <= 24;
  let exactTotal = 0;
  if (plain) {
    const tries = [...new Set([fixed.text, raw, n && n.quote, coreLine].filter(Boolean).map((t) => ftsPhrase(String(t).replace(/[^\p{L}\p{N}\s'’]/gu, " "))).filter(Boolean))];
    for (const phrase of tries) {
      try {
        const rs = passageRows(partial ? phrase + "*" : phrase, cqUser, 30, 0);
        rs.forEach((r, i) => take(r, "exact", i));
        exactTotal = rs.length;
      } catch (_) { /* a phrase the index cannot take is simply not an exact match */ }
      if (exactTotal) break;
    }
  }
  // 2. The words: the natural tiers (phrase of the ideas, all of them, any of them) or the compiled query.
  let lexTotal = 0, rank = exactTotal;
  const gather = (match, limit) => {
    let rs;
    try { rs = passageRows(match, cq, limit, 0); } catch (_) { return 0; }
    for (const r of rs) { if (!ranked.has(r.paragraph_id) || ranked.get(r.paragraph_id).lex === null) take(r, "lex", rank++); }
    return rs.length;
  };
  // 2a. A line half remembered: its words near one another, then all of them, then all but one,
  //     then any three of them still standing together. Each is a tight search, so it finds the
  //     verse with one word wrong without bringing in every passage that shares a word.
  if (quoteLike && !exactTotal) {
    const content = [...new Set(typed.filter((w) => !TINY.has(w) && w.length > 1))];
    const one = (w, star) => { const alts = [w, ...alsoSpelled(w)].map((a) => ftsPhrase(a)).filter(Boolean); if (star) alts[0] += "*"; return alts.length > 1 ? `(${alts.join(" OR ")})` : alts[0]; };
    const starred = (w) => partial && w === typed[typed.length - 1];
    if (content.length >= 2 && content.length <= 8 && !partial) gather(`NEAR(${content.map((w) => ftsPhrase(w)).join(" ")}, ${typed.length + 4})`, 40);
    if (content.length >= 2) gather(content.map((w) => one(w, starred(w))).join(" AND "), 60);
    if (!typeahead) {
      if (content.length >= 3) {
        const rare = [...content].sort((a, b) => wordCount(a) - wordCount(b));
        for (const anchor of rare.slice(0, 2)) gather(`${one(anchor)} AND (${content.filter((w) => w !== anchor).map((w) => one(w)).join(" OR ")})`, 60);
      }
      if (typed.length >= 4) {
        const grams = [];
        for (let i = 0; i + 3 <= typed.length && grams.length < 8; i++) { const g = typed.slice(i, i + 3); if (g.some((w) => !TINY.has(w))) grams.push(ftsPhrase(g.join(" "))); }
        if (grams.length) gather(grams.join(" OR "), 60);
      }
    }
  }
  // 2b. The line was found word for word: then the passages that say nearly the same are still
  //     wanted (a phrase taken from one verse is usually typed to find its parallels). Each run of
  //     four of its words, and of three, is looked for on its own, a few passages apiece, so a
  //     verse that shares "that God who gave them" is fetched however common its single words are.
  if (quoteLike && exactTotal && !typeahead && typed.length >= 4) {
    const seen = new Set();
    for (const size of [4, 3]) {
      for (let i = 0; i + size <= typed.length && seen.size < 14; i++) {
        const g = typed.slice(i, i + size);
        if (g.filter((w) => !TINY.has(w)).length < (size === 4 ? 1 : 2)) continue;
        const phrase = ftsPhrase(g.join(" "));
        if (!phrase || seen.has(phrase)) continue;
        seen.add(phrase);
        gather(phrase, 12);
      }
    }
  }
  if (n) {
    const tiers = [n.phrase, n.strict, n.loose].filter(Boolean).filter((m, i, arr) => arr.indexOf(m) === i);
    for (const match of tiers) {
      gather(match, typeahead ? 40 : 80);
      if (rank >= (typeahead ? 40 : 160)) break;
    }
    // "N with these words" means all of the words: the strict tier, which the concordance opens too
    const concord = n.strict || n.phrase || n.loose || null;
    if (typeahead) lexTotal = rank;
    else { try { lexTotal = concord ? countRows(concord, cq) : 0; } catch (_) { lexTotal = rank; } }
    out.lexical_match = concord;
  } else if (cq.match) {
    try {
      const rs = passageRows(cq.match, cq, typeahead ? 40 : 100, 0);
      rs.forEach((r) => { if (!ranked.has(r.paragraph_id) || ranked.get(r.paragraph_id).lex === null) take(r, "lex", rank++); });
      lexTotal = typeahead ? rs.length : countRows(cq.match, cq);
      out.lexical_match = cq.match;
    } catch (err) { out.error = `could not run that query (${err.message})`; return out; }
  }
  // Nothing has all the words: the passages with some of them, rather than an empty page.
  let some = false;
  if (!ranked.size && !explicit && !typeahead) {
    const any = [...new Set(typed.filter((w) => !TINY.has(w) && w.length > 1))];
    if (any.length >= 2 && gather(any.map((w) => ftsPhrase(w)).join(" OR "), 40)) some = true;
  }
  // the filters the words were counted under, so the concordance can count them the same way
  out.filters = { collections: cq.collections || [], speaker: cq.speaker || null, yearFrom: cq.yearFrom || null, yearTo: cq.yearTo || null, bookSlug: cq.bookSlug || null, volume: cq.volume || null, bookUri: cq.bookUri || null, within: !!cq.within, edition: cq.edition || null, excludeEdition: cq.excludeEdition || null };
  // 3. The meaning, when the model is here and this is a real search, not a keystroke or a request for exact words.
  let semantic = false;
  if (!typeahead && !light && !explicit && !placed && semReady() && semanticIndex()) {
    try {
      const cands = await semanticCandidates(fixed.text, cq, 150);
      if (!db) throw new Error("the library was replaced during the search");
      if (cands) { semantic = true; cands.forEach((r, i) => take(r, "sem", i)); }
      // For a line or a question (not a word or two, where the words themselves should lead), the
      // verses nearest in meaning are ranked among themselves as well: beside half a million
      // paragraphs of talks and manuals, the verse a paraphrase points at would rarely make the cut.
      if (cands && quoteLike && !cq.collections.length && !cq.speaker && !cq.yearFrom && !cq.bookSlug && !cq.volume && !cq.within && !cq.edition) {
        const verses = await semanticCandidates(fixed.text, { ...cq, collections: ["scriptures"] }, 40);
        if (!db) throw new Error("the library was replaced during the search");
        if (verses) verses.forEach((r, i) => take(r, "sems", i));
      }
      // And the verses the nearest talks and manuals cite. A verse in King James English sits far
      // from a modern paraphrase of it, but the prophets who teach the same thing in today's words
      // quote it: "serving others is serving God" lands on paragraphs that cite Mosiah 2:17. Each
      // citation is a vote, the nearer paragraphs counting more.
      if (cands && quoteLike && !exactTotal && !cq.speaker && !cq.yearFrom && !cq.bookSlug && !cq.volume && !cq.within && !cq.edition && (!cq.collections.length || cq.collections.includes("scriptures"))) {
        const votes = new Map();
        cands.slice(0, 80).forEach((r, i) => {
          if (r.collection === "scriptures" || !r.text) return;
          const seen = new Set();
          for (const ref of findReferences(r.text).slice(0, 8)) {
            if (!ref.verse) continue;
            const key = `${ref.uri}#p${ref.verse}`;
            if (seen.has(key)) continue;
            seen.add(key);
            votes.set(key, (votes.get(key) || 0) + 1 / (10 + i));
          }
        });
        const cited = [...votes.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);
        let at = 0;
        for (const [key] of cited) {
          const [uri, pid] = key.split("#");
          // (by the chapter's own run of rows: the index is not searched by document)
          const d = row("SELECT par_first, par_last FROM documents WHERE uri = ?", [uri]);
          const r = d && d.par_first !== null ? row(`SELECT ${PASSAGE_COLS}${PASSAGE_FROM} WHERE p.rowid BETWEEN ? AND ? AND p.pid = ?`, [d.par_first, d.par_last, pid]) : null;
          if (r) take(r, "cited", at++);
        }
      }
    } catch (err) { if (!db) throw err; console.warn("meaning search failed:", err?.message); }
  }
  // 4. Score. A line of three words or more is judged first by how much each passage looks like it
  //    (its words, in order, together, the rare ones counting most): the phrase itself on top, a
  //    near quotation next, then passages with the words scattered, and what only the meaning found
  //    last. Shorter searches keep the plain fusion of the word and meaning ranks.
  const K = 60;
  const weights = quoteLike ? typed.map(wordWeight) : null;
  const boost = n && n.boostBook ? n.boostBook : null;
  let scored = [];
  for (const e of ranked.values()) e.ql = quoteLike ? (e.exact ? 1 : quoteScore(typed, weights, e.hit.text, partial)) : 0;
  // A line that runs over a verse's end: the verse and the one after it (or before) are read as
  // one, and if together they are the line, the hit is the pair ("Alma 32:21-22").
  if (quoteLike && !typeahead && !exactTotal) {
    const tries = [...ranked.values()].filter((e) => e.hit.kind === "verse" && e.ql >= 0.35 && e.ql < 0.9).sort((a, b) => b.ql - a.ql).slice(0, 8);
    for (const e of tries) {
      const nb = neighbors(e.hit);
      const withNext = nb.after && nb.after.verse ? quoteScore(typed, weights, `${e.hit.text} ${nb.after.text}`, partial) : 0;
      const withPrev = nb.before && nb.before.verse ? quoteScore(typed, weights, `${nb.before.text} ${e.hit.text}`, partial) : 0;
      const best = Math.max(withNext, withPrev);
      if (best < 0.85 || best < e.ql + 0.12) continue;
      const pair = withNext >= withPrev ? [e.hit.verse, nb.after.verse] : [nb.before.verse, e.hit.verse];
      e.ql = best;
      e.hit.span = pair;
      e.hit.citation = String(e.hit.citation).replace(/:\d+$/, `:${pair[0]}\u2013${pair[1]}`);
    }
  }
  // A passage that has a run of the line word for word, when that run is rare in the library, is
  // a parallel: it stands just under the line itself ("nearly these words"), above passages that
  // only share its words here and there. Rare is counted, not guessed: "and it came to pass" is
  // in thousands of verses and proves nothing; "that God who gave them" is in two.
  if (quoteLike && !typeahead) {
    const runs = new Map(); // the run's words -> the entries that have it
    for (const e of ranked.values()) {
      if (e.exact || e.ql >= 0.8) continue;
      const r = sharedRun(typed, e.hit.text);
      if (r.len < 3 || r.len < Math.min(4, typed.length - 1)) continue;
      const words = typed.slice(r.at, r.at + r.len);
      if (words.filter((w) => !TINY.has(w)).length < 2) continue;
      const key = words.join(" ");
      if (!runs.has(key)) runs.set(key, []);
      runs.get(key).push({ e, len: r.len });
    }
    const longest = [...runs.entries()].sort((a, b) => b[0].split(" ").length - a[0].split(" ").length).slice(0, 16);
    for (const [key, list] of longest) {
      let count = Infinity;
      try { count = countRows(ftsPhrase(key), { collections: ["scriptures"] }); } catch (_) { count = Infinity; }
      if (!(count <= 40)) continue;
      for (const { e, len } of list) {
        e.echo = key;
        // with the line itself found, its parallels follow it; without, the line is still being
        // looked for, and a shared run only keeps a passage in view, under the nearer quotations
        e.ql = Math.max(e.ql, exactTotal ? Math.min(0.95, 0.8 + 0.03 * (len - 3) + (count <= 5 ? 0.04 : 0)) : 0.62);
        e.hit.shares = key;
      }
    }
  }
  // The line itself was found (or nearly): then it leads and the rest follow by likeness. Otherwise
  // the search is a paraphrase or a question, and what the meaning found counts for more than
  // passages that only share some of its words.
  const lineHit = quoteLike && [...ranked.values()].some((e) => e.exact || e.ql >= 0.8);
  for (const e of ranked.values()) {
    let f = 0;
    if (e.lex !== null) f += 1 / (K + e.lex);
    if (e.sem !== null) f += 1 / (K + e.sem);
    if (e.sems !== null) f += 1 / (K + e.sems);
    if (e.cited !== undefined) f += 1 / (K + e.cited);
    if (e.exact) f += 1 / K;
    const fN = f / (3 / K);
    let s = !quoteLike ? f : lineHit ? (e.exact ? 1 : 0) + e.ql * e.ql + 0.5 * fN : 0.6 * e.ql * e.ql + fN;
    s *= prior(e.hit, scoped);
    if (boost && e.hit.book_slug && (e.hit.book_slug === boost || e.hit.book_slug.endsWith("-" + boost))) s *= 1.5;
    const meant = e.sem !== null || e.sems !== null || e.cited !== undefined;
    e.hit.why = e.exact ? "exact" : e.ql >= 0.8 ? "close" : e.lex !== null && meant ? "both" : meant ? "meaning" : "words";
    scored.push({ s, e });
  }
  scored.sort((a, b) => b.s - a.s || a.e.hit.paragraph_id - b.e.hit.paragraph_id);
  // When the line itself (or nearly it) was found, the rest is kept short: the passages that still
  // look like it, and a handful of the others.
  if (quoteLike && scored.length && (scored[0].e.exact || scored[0].e.ql >= 0.8)) {
    let loose = 0;
    scored = scored.filter(({ e }) => e.exact || e.ql >= 0.45 || loose++ < 5);
  }
  // 5. Fold hits from one chapter or talk under its best one: the rest in reading order,
  //    and the label's count is the chapter's real count of matching passages, not the sample's.
  const heads = [], byDoc = new Map();
  for (const { e } of scored) {
    const h = e.hit;
    const head = byDoc.get(h.doc_id);
    if (head) { if (head.more.length < 8) head.more.push(h); continue; }
    h.more = [];
    byDoc.set(h.doc_id, h);
    heads.push(h);
  }
  for (const h of heads) h.more.sort((a, b) => (a.seq ?? a.paragraph_id) - (b.seq ?? b.paragraph_id));
  if (!typeahead && cq.match) {
    const top = heads.slice(0, 40).filter((h) => h.more.length);
    if (top.length) {
      try {
        const counts = new Map(rows(`SELECT p.document_id AS d, COUNT(*) AS n FROM paragraphs p WHERE paragraphs MATCH ? AND p.document_id IN (${top.map(() => "?").join(",")}) GROUP BY p.document_id`, [cq.match, ...top.map((h) => h.doc_id)]).map((r) => [r.d, r.n]));
        for (const h of top) h.more_total = Math.max(h.more.length + 1, counts.get(h.doc_id) || 0);
      } catch (_) { /* the sample's count will do */ }
    }
  }
  // 6. Context around the best few: the verse or paragraph before and after.
  for (const h of heads.slice(0, typeahead || light ? 0 : 3)) Object.assign(h, neighbors(h));
  out.hits = heads;
  out.total = heads.length;
  out.lexical_total = Math.max(lexTotal, exactTotal);
  out.smart = smartOf({ exact: exactTotal > 0, semantic, some });
  // A guess that left nothing (the speaker, shelf, years or book the words were read as) is dropped,
  // and the search is run again on the words alone.
  if (!heads.length && guessed.length && !opts.noGuess) {
    const again = await rankedSearch(q, { ...opts, noGuess: true });
    if (again.hits.length) return again;
  }
  // A book named in passing ("great are the words of isaiah", "what did alma teach about faith") is
  // not searched alone, but it is offered: one tap keeps the search to that book.
  if (!explicit && !cq.bookSlug && heads.length) { // (while typing as well: the results on the screen then are the typed ones)
    const word = typed.find((w) => BOOK_WORDS.has(w) && !/^\d/.test(BOOK_WORDS.get(w))) || (n && n.boostBook && S.book(n.boostBook) ? n.boostBook : null);
    const slug = word ? (BOOK_WORDS.get(word) || word) : null;
    const rest = slug ? [...new Set((n && asked ? n.terms : typed).filter((w) => w !== word && !TINY.has(w) && w.length > 1 && !QUESTION_WORDS_LOCAL.has(w)))] : [];
    if (slug && rest.length && rest.length <= 6) {
      try {
        const count = countRows(rest.map((w) => ftsPhrase(w)).join(" AND "), { ...cqUser, bookSlug: slug });
        if (count > 0) out.smart.offer = { book: slug, name: (S.book(slug) && S.book(slug).name) || word, count, q: `${rest.join(" ")} book:${slug}` };
      } catch (_) { /* no offer, then */ }
    }
  }
  // A subject of a word or two: its entries in the Topical Guide, the Guide to the Scriptures and the
  // Bible Dictionary lead, since they are where the Church has already gathered its passages.
  if (!typeahead && !explicit && !placed && typed.length >= 1 && typed.length <= 3 && !cq.within && (!cq.collections.length || cq.collections.includes("study-helps"))) out.topics = topicEntries(typed);
  // titles are offered unless the line itself was found: then the passage leads and nothing stands above it
  const lineFound = quoteLike && heads.length && (heads[0].why === "exact" || heads[0].why === "close");
  if (terms.length && !lineFound) out.titles = titleMatches(terms, cq).filter((d) => !(out.topics || []).some((t) => t.doc_id === d.doc_id));
  out.original_hint = hint;
  return out;
}
function termsOnly(n) { return (n.terms || []).join(" "); }
function hitOf(r, words) {
  return { ...summary(r), paragraph_id: r.paragraph_id, doc_id: r.document_id, pid: r.pid, kind: r.kind, verse: r.verse, text: r.text, seq: r.seq,
    snippet: r.kind === "verse" || (r.text && r.text.length <= 900) ? markTerms(r.text, words) : (r.snip ? highlight(r.snip) : markTerms(r.text, words)),
    citation: citation(r, r.verse) };
}
// The paragraph before and after a hit, for showing it in its place.
function neighbors(h) {
  const d = row("SELECT par_first, par_last FROM documents WHERE id=?", [h.doc_id]);
  if (!d || d.par_first === null) return {};
  const me = row("SELECT seq FROM paragraphs WHERE rowid=?", [h.paragraph_id]);
  if (!me) return {};
  const rs = rows("SELECT seq, kind, verse, text FROM paragraphs WHERE rowid BETWEEN ? AND ? AND seq BETWEEN ? AND ? AND kind IN ('verse','para') ORDER BY seq", [d.par_first, d.par_last, me.seq - 1, me.seq + 1]);
  const before = rs.find((r) => r.seq < me.seq), after = rs.find((r) => r.seq > me.seq);
  const line = (r) => (r ? { verse: r.verse, text: r.text } : null);
  return { before: line(before), after: line(after) };
}

// Talks and chapters, ranked by their best passage (the "Talks and chapters" filter).
function searchDocuments(q, { scope, speaker, from, to, book, edition, exclude_edition, typeahead, limit, offset, t0 }) {
  const out = { query: q, hits: [], total: 0, documents: [], jump: null, titles: [] };
  const cq = baseQuery(q, { scope, speaker, from, to, book, edition, exclude_edition, typeahead });
  if (!cq.match) { out.ms = 0; return out; }
  const { where, params } = whereParts(cq);
  const base = ` FROM paragraphs p JOIN documents d ON d.id = p.document_id JOIN collections c ON c.id = d.collection_id LEFT JOIN books b ON b.id = d.book_id WHERE ${["paragraphs MATCH ?", ...where].join(" AND ")}`;
  try {
    const rs = rows(`SELECT d.id, d.uri, d.title, d.author, d.year, d.month, d.session, d.book_slug, d.book_name, d.chapter, d.volume,
                            c.slug AS collection, b.title AS book_title, COUNT(*) AS hits, MIN(p.rank) AS best ${base} GROUP BY d.id ORDER BY best LIMIT ? OFFSET ?`,
      [cq.match, ...params, limit, offset]);
    out.documents = rs.map((r) => ({ ...summary(r), hits: r.hits }));
    out.total = value(`SELECT COUNT(DISTINCT d.id) ${base}`, [cq.match, ...params]);
  } catch (err) { out.error = `could not run that query (${err.message})`; }
  out.ms = Math.round((performance.now() - t0) * 10) / 10;
  return out;
}

// A word the library has never seen ("spirt") is swapped for the nearest
// word it has, measured against the index's own vocabulary; everything else
// is left exactly as typed.
let vocab = null, vocabBuild = null;
function loadVocab() {
  if (vocab) return vocab;
  try {
    db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS temp.vocab USING fts5vocab(main, 'paragraphs', 'row')");
    vocab = rows("SELECT term, cnt FROM temp.vocab WHERE cnt >= 2 AND length(term) >= 3").map((r) => [r.term, r.cnt]);
  } catch (_) { vocab = []; }
  return vocab;
}
// The same list, built in slices between other work once the library is open, so the first
// word typed never waits for a walk of the whole term index (seconds on the full library).
// Like the meaning index it is kept in a file named for the library's version, and a later
// launch reads that instead of walking the index again.
let vocabMade = null; // { from: "file" | "library", ms, saved, terms }
const VOCAB_HEAD = 128;
function packVocab(key, list) {
  const body = new TextEncoder().encode(list.map(([term, cnt]) => `${term}\t${cnt}\n`).join(""));
  const head = new TextEncoder().encode(JSON.stringify({ kind: "vocab", key, terms: list.length, bytes: body.byteLength }).padEnd(VOCAB_HEAD));
  if (head.byteLength !== VOCAB_HEAD) throw new Error("the vocabulary's head does not fit");
  return [head, body];
}
function unpackVocab(buffer, key) {
  try {
    if (!buffer || buffer.byteLength < VOCAB_HEAD) return null;
    const h = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 0, VOCAB_HEAD)));
    if (h.kind !== "vocab" || h.key !== key || h.bytes !== buffer.byteLength - VOCAB_HEAD) return null;
    const out = [];
    for (const line of new TextDecoder().decode(new Uint8Array(buffer, VOCAB_HEAD)).split("\n")) {
      const tab = line.indexOf("\t");
      if (tab > 0) out.push([line.slice(0, tab), Number(line.slice(tab + 1))]);
    }
    return out.length === h.terms ? out : null;
  } catch (_) { return null; }
}
function buildVocabulary() {
  if (vocab || vocabBuild || !db) return vocabBuild;
  const gen = libraryGen;
  vocabBuild = (async () => {
    const out = [];
    try {
      const t0 = performance.now();
      const name = keptName("vocab"), key = String(current && current.version);
      const kept = name ? unpackVocab(await readKept(name), key) : null;
      if (!db || gen !== libraryGen) return;
      if (kept) {
        if (!vocab) vocab = kept;
        vocabMade = { from: "file", ms: Math.round(performance.now() - t0), saved: true, terms: kept.length };
        return;
      }
      db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS temp.vocab USING fts5vocab(main, 'paragraphs', 'row')");
      let after = "";
      for (;;) {
        if (!db || gen !== libraryGen) return;
        const slice = rows("SELECT term, cnt FROM temp.vocab WHERE term > ? ORDER BY term LIMIT 4000", [after]);
        if (!slice.length) break;
        for (const r of slice) if (r.cnt >= 2 && r.term.length >= 3) out.push([r.term, r.cnt]);
        after = slice[slice.length - 1].term;
        await new Promise((r) => setTimeout(r, 0));
      }
      if (db && gen === libraryGen && !vocab) vocab = out;
      if (db && gen === libraryGen && name) {
        const made = vocabMade = { from: "library", ms: Math.round(performance.now() - t0), saved: false, terms: out.length };
        writeKept(name, packVocab(key, out), () => gen === libraryGen).then(() => { made.saved = true; return sweepKept("vocab", name); }).catch((err) => console.warn("vocabulary not kept:", err?.message));
      }
    } catch (_) { /* the next search builds it the old way */ }
    finally { if (gen === libraryGen) vocabBuild = null; }
  })();
  return vocabBuild;
}
function editDistance(a, b) {
  const m = a.length, n = b.length;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}
// The index's own stemmer, applied to one word (so "charty" is compared as
// "charti", the way "charity" is stored).
let stemReady = false;
function stem(w) {
  try {
    if (!stemReady) {
      db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS temp.stemq USING fts5(w, tokenize='porter unicode61 remove_diacritics 2'); CREATE VIRTUAL TABLE IF NOT EXISTS temp.stemv USING fts5vocab(temp, 'stemq', 'row')");
      stemReady = true;
    }
    db.exec("DELETE FROM temp.stemq");
    db.exec({ sql: "INSERT INTO temp.stemq(w) VALUES (?)", bind: [w] });
    return value("SELECT term FROM temp.stemv LIMIT 1") || w;
  } catch (_) { return w; }
}
let typoCache = new Map(); // word -> the correction, or null when the word is known or has none
function correctTypos(q, { typeahead = false } = {}) {
  const changes = [];
  if (!db || /"|\w+:/.test(q)) return { text: q, changes };
  const unfinished = typeahead && !/\s$/.test(q);
  const text = q.replace(/\b([A-Za-z][a-z]{2,})\b/g, (word, _w, at) => {
    if (unfinished && at + word.length === q.trimEnd().length) return word; // still being typed
    const w = word.toLowerCase();
    if (QUESTION_WORDS_LOCAL.has(w)) return word;
    let best;
    if (typoCache.has(w)) best = typoCache.get(w);
    else {
      best = null;
      let known = true;
      try { known = !!row("SELECT rowid FROM paragraphs WHERE paragraphs MATCH ? LIMIT 1", [`"${w}"`]); } catch (_) { return word; }
      if (!known) {
        // one letter off; two only in a long word that keeps its first two letters ("covid" is not "coven")
        const sw = stem(w);
        const limit = sw.length >= 8 ? 2 : 1;
        let bestD = limit + 1, bestCnt = 0;
        for (const [term, cnt] of loadVocab()) {
          if (term[0] !== sw[0] || Math.abs(term.length - sw.length) > limit) continue;
          const d = editDistance(sw, term);
          if (d > limit || (d === 2 && term[1] !== sw[1])) continue;
          if (d < bestD || (d === bestD && cnt > bestCnt)) { best = term; bestD = d; bestCnt = cnt; }
        }
        // the vocabulary holds stems ("chariti"): the word itself is read from a passage that has it
        if (best) {
          try {
            const shown = value("SELECT highlight(paragraphs, 0, '\u0001', '\u0002') FROM paragraphs WHERE paragraphs MATCH ? LIMIT 1", [`"${best}"`]);
            const m = shown && /\u0001([^\u0002]+)\u0002/.exec(shown);
            if (m && /^[\p{L}]+$/u.test(m[1])) best = m[1].toLowerCase();
          } catch (_) { /* the stem will do */ }
        }
      }
      if (typoCache.size > 2000) typoCache = new Map();
      typoCache.set(w, best);
    }
    if (!best) return word;
    changes.push({ from: word, to: best });
    return best;
  });
  return { text, changes };
}
// How rare a typed word is in the library (its count in the index), for weighing a typed line:
// from the vocabulary when it is in memory, and a fair guess (filler low, the rest high) until then.
let stemCache = new Map(), vocabMap = null, vocabMapOf = null, vocabTop = 1;
function stemOf(w) { let v = stemCache.get(w); if (v === undefined) { if (stemCache.size > 4000) stemCache = new Map(); v = stem(w); stemCache.set(w, v); } return v; }
function wordCount(w) {
  if (!vocab) { buildVocabulary(); return QUESTION_WORDS.has(w) ? 1e6 : 100; }
  if (vocabMapOf !== vocab) { vocabMap = new Map(vocab); vocabMapOf = vocab; vocabTop = 1; for (const [, c] of vocab) if (c > vocabTop) vocabTop = c; }
  return vocabMap.get(stemOf(w)) || (w.length < 3 ? vocabTop : 1);
}
function wordWeight(w) {
  if (TINY.has(w) || w.length < 2) return 0.15;
  if (!vocab) { buildVocabulary(); return QUESTION_WORDS.has(w) ? 0.5 : 1; }
  const c = wordCount(w);
  return Math.max(0.3, Math.min(1, 1 - Math.log(c) / Math.log(vocabTop + 1) * 0.8));
}
const QUESTION_WORDS_LOCAL = new Set("what when where which who whom whose why how does do did the and for with from that this these those have has had can could should would will shall may might must about all any some every each pull give show find list get bring tell say said".split(" "));
function expandTerms(terms) {
  const out = [];
  for (const t of terms) { out.push(t); for (const w of t.split(" ")) if (w.length > 3) out.push(w); }
  return out;
}
function whereParts(cq) {
  const where = [];
  const params = [];
  if (cq.collections.length) { where.push(`c.slug IN (${cq.collections.map(() => "?").join(",")})`); params.push(...cq.collections); }
  if (cq.speaker) { where.push("d.author LIKE ?"); params.push(`%${cq.speaker}%`); }
  if (cq.yearFrom) { where.push("d.year >= ?"); params.push(cq.yearFrom); }
  if (cq.yearTo) { where.push("d.year <= ?"); params.push(cq.yearTo); }
  if (cq.bookSlug) { where.push("d.book_slug = ?"); params.push(cq.bookSlug); }
  if (cq.volume) { where.push("d.volume = ?"); params.push(cq.volume); }
  if (cq.bookUri) { where.push("b.uri = ?"); params.push(cq.bookUri); }
  // An edition or volume by words in its title ("Service Missionaries", "Supplement", "Old Testament 2026").
  if (cq.edition) { where.push("b.title LIKE ?"); params.push(`%${cq.edition}%`); }
  if (cq.excludeEdition) { where.push("(b.title IS NULL OR b.title NOT LIKE ?)"); params.push(`%${cq.excludeEdition}%`); }
  return { where, params };
}
// The matching paragraphs, best first. Ranking touches every match, so that
// pass carries only rowids and ranks (and the joins only when a filter needs
// them); the text, the snippet and the document come afterwards for the few
// rows that made the cut.
const PASSAGE_COLS = `p.rowid AS paragraph_id, p.document_id, p.pid, p.kind, p.verse, p.text, p.seq,
                      d.uri, d.title, d.author, d.author_role, d.year, d.month, d.session, d.date,
                      d.book_slug, d.book_name, d.chapter, d.volume, c.slug AS collection, b.title AS book_title`;
const PASSAGE_FROM = " FROM paragraphs p JOIN documents d ON d.id = p.document_id JOIN collections c ON c.id = d.collection_id LEFT JOIN books b ON b.id = d.book_id";
function passageRows(match, cq, limit, offset) {
  const { where, params } = whereParts(cq);
  const top = where.length
    ? rows(`SELECT p.rowid AS id, bm25(paragraphs) AS rank${PASSAGE_FROM} WHERE ${["paragraphs MATCH ?", ...where].join(" AND ")} ORDER BY rank LIMIT ? OFFSET ?`, [match, ...params, limit, offset])
    : rows("SELECT rowid AS id, bm25(paragraphs) AS rank FROM paragraphs WHERE paragraphs MATCH ? ORDER BY rank LIMIT ? OFFSET ?", [match, limit, offset]);
  if (!top.length) return [];
  const ids = top.map((r) => r.id);
  const marks = new Map();
  try {
    for (const r of rows(`SELECT rowid AS id, snippet(paragraphs, 0, ?, ?, ' \u2026 ', 48) AS snip FROM paragraphs WHERE paragraphs MATCH ? AND rowid IN (${ids.map(() => "?").join(",")})`, [HL_OPEN, HL_CLOSE, match, ...ids])) marks.set(r.id, r.snip);
  } catch (_) { /* no snippets, then; hitOf marks the terms itself */ }
  const details = new Map(rows(`SELECT ${PASSAGE_COLS}${PASSAGE_FROM} WHERE p.rowid IN (${ids.map(() => "?").join(",")})`, ids).map((r) => [r.paragraph_id, r]));
  const out = [];
  for (const t of top) { const r = details.get(t.id); if (r) { r.rank = t.rank; r.snip = marks.get(t.id) ?? null; out.push(r); } }
  return out;
}
// The printed page. The Church marks in each page of a book where a page of the printed copy
// begins (<span class="page-break" data-page="28">), so "PMG p. 28" can open the place page 28
// starts. A book's pages are read once, the first time one is asked for, and kept while the
// library is open: { page -> { doc_id, uri, title, pid } }, pid being the paragraph the page
// begins in (or the next one), null when it begins at the head of a chapter.
const PAGE_ASK = /^(.*?)[\s,]*\b(?:p|pg|pp|page|pages)\b\.?\s*(\d{1,4})\s*$/i;
const PAGE_SHELF = [[/^(pmg|preach my gospel)$/i, "preach-my-gospel"], [/^((general )?handbook)$/i, "handbook"], [/^(missionary standards|standards)$/i, "missionary-standards"]];
const PAGE_ALIAS = { bom: "book of mormon", "d&c": "doctrine and covenants", dc: "doctrine and covenants", ot: "old testament", nt: "new testament", pgp: "pearl of great price", bd: "bible dictionary", tg: "topical guide", gs: "guide to the scriptures" };
let pageBooks = new Map(), pageBooksOf = null;
async function pagesOf(bookId) {
  if (pageBooksOf !== db) { pageBooks = new Map(); pageBooksOf = db; } // another library: its pages are its own
  if (pageBooks.has(bookId)) return pageBooks.get(bookId);
  const pages = new Map();
  const docs = rows("SELECT id, uri, title, body_html FROM documents WHERE book_id = ? ORDER BY sort_key, id", [bookId]);
  for (const d of docs) {
    const html = await inflate(d.body_html);
    if (!html || html.indexOf("page-break") < 0) continue;
    const body = html.indexOf("body-block");
    const mark = /<span[^>]*\bpage-break\b[^>]*>/g;
    let m;
    while ((m = mark.exec(html))) {
      const num = (/data-page="([^"]+)"/.exec(m[0]) || [])[1];
      if (!num || pages.has(num)) continue;
      let pid = null;
      if (body >= 0 && m.index > body) {
        // the paragraph it sits in, when the last one opened before it is still open; else the next one
        const before = html.slice(Math.max(0, m.index - 20000), m.index);
        const opens = [...before.matchAll(/<(p|li|h[1-6])\b[^>]*\bid="([^"]+)"[^>]*>/g)];
        const last = opens[opens.length - 1];
        if (last && before.indexOf(`</${last[1]}>`, last.index) < 0) pid = last[2];
        else { const next = /<(?:p|li|h[1-6])\b[^>]*\bid="([^"]+)"/.exec(html.slice(m.index, m.index + 20000)); pid = next ? next[1] : null; }
      }
      pages.set(num, { doc_id: d.id, uri: d.uri, title: d.title, pid });
    }
  }
  pageBooks.set(bookId, pages);
  return pages;
}
async function pageJump(raw) {
  const m = PAGE_ASK.exec(String(raw || "").trim());
  if (!m) return null;
  let name = m[1].trim().replace(/[.,:;]+$/, "").replace(/^(?:the|in|from)\s+/i, "").trim().toLowerCase();
  const page = String(Number(m[2]));
  if (!name || name.length > 60) return null;
  name = PAGE_ALIAS[name] || name;
  const shelf = PAGE_SHELF.find(([re]) => re.test(name));
  const books = shelf
    ? rows("SELECT b.id, b.title FROM books b JOIN collections c ON c.id = b.collection_id WHERE c.slug = ? ORDER BY b.year DESC, b.sort, b.id LIMIT 4", [shelf[1]])
    : rows("SELECT b.id, b.title FROM books b WHERE lower(b.title) LIKE ? ORDER BY (lower(b.title) = ?) DESC, length(b.title), b.id LIMIT 4", [`%${name}%`, name]);
  for (const b of books) {
    const at = (await pagesOf(b.id)).get(page);
    if (at) return { ...at, book: b.title, page };
  }
  return null;
}
// How many paragraphs match, counted without the joins when no filter needs them.
function countRows(match, cq) {
  const { where, params } = whereParts(cq);
  return where.length ? value(`SELECT COUNT(*)${PASSAGE_FROM} WHERE ${["paragraphs MATCH ?", ...where].join(" AND ")}`, [match, ...params]) : value("SELECT COUNT(*) FROM paragraphs WHERE paragraphs MATCH ?", [match]);
}
// Titles that carry the search: most of its words, not just one of them
// ("faith" alone should not bring up Articles of Faith for every question about faith).
function titleMatches(terms, cq) {
  const titleMatch = terms.map((t) => ftsPhrase(t)).filter(Boolean).join(" OR ");
  if (!titleMatch) return [];
  const { where, params } = whereParts(cq);
  const need = Math.max(1, Math.ceil(terms.length * 0.6));
  const stems = terms.map((t) => t.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "")).filter(Boolean);
  try {
    return rows(`SELECT d.id, d.uri, d.title, d.author, d.year, d.month, d.session, d.book_slug, d.book_name, d.chapter, d.volume, c.slug AS collection, b.title AS book_title
                   FROM documents_fts f JOIN documents d ON d.id=f.rowid JOIN collections c ON c.id=d.collection_id LEFT JOIN books b ON b.id = d.book_id
                  WHERE ${["documents_fts MATCH ?", ...where].join(" AND ")} ORDER BY bm25(documents_fts) LIMIT 24`, [`title : (${titleMatch})`, ...params])
      .filter((r) => { const words = String(r.title || "").toLowerCase().split(/[^\p{L}\p{N}]+/u); return stems.filter((t) => words.some((w) => w.startsWith(t))).length >= need; })
      .slice(0, 6).map(summary);
  } catch (_) { return []; }
}

// The study helps' own entries for a subject: the documents of that shelf whose title is the words
// typed ("faith": Topical Guide, Faith; Guide to the Scriptures, Faith; Bible Dictionary, Faith).
function topicEntries(typed) {
  const want = typed.map(foldWord).join(" ");
  try {
    return rows(`SELECT d.id, d.uri, d.title, d.author, d.year, d.month, d.session, d.book_slug, d.book_name, d.chapter, d.volume, c.slug AS collection, b.title AS book_title
                   FROM documents_fts f JOIN documents d ON d.id=f.rowid JOIN collections c ON c.id=d.collection_id LEFT JOIN books b ON b.id = d.book_id
                  WHERE documents_fts MATCH ? AND c.slug = 'study-helps' ORDER BY bm25(documents_fts) LIMIT 40`, [`title : (${typed.map((t) => ftsPhrase(t)).filter(Boolean).join(" AND ")})`])
      .filter((r) => quoteWords(r.title).map(foldWord).join(" ") === want)
      .slice(0, 4).map(summary);
  } catch (_) { return []; }
}

// --------------------------------------------------------------- document ----
async function document(id, uri) {
  const sql = "SELECT d.*, c.slug AS collection, c.title AS collection_title FROM documents d JOIN collections c ON c.id=d.collection_id WHERE ";
  const r = id !== undefined && id !== null ? row(sql + "d.id=?", [Number(id)]) : row(sql + "d.uri=?", [uri]);
  if (!r) return null;
  const doc = { ...r };
  delete doc.content_hash;
  doc.body_html = await inflate(r.body_html);
  doc.section_path = r.section_path ? JSON.parse(r.section_path) : [];
  doc.label = docLabel(r);
  doc.citation = citation(r);
  // the chapters this one repeats or is repeated in (Isaiah in the Book of Mormon, the two sermons), to read beside it
  doc.twins = [];
  if (r.book_slug && r.chapter) {
    for (const t of parallelsOf(r.book_slug, r.chapter)) {
      const b = S.book(t.slug);
      const other = b ? row("SELECT id FROM documents WHERE book_slug=? AND chapter=? LIMIT 1", [t.slug, t.chapter]) : null;
      if (other) doc.twins.push({ doc_id: other.id, label: S.citation(b, t.chapter), how: t.how });
    }
  }
  doc.footnotes = rows("SELECT note_id, marker, pid, html, text, refs FROM footnotes WHERE document_id=? ORDER BY id", [r.id])
    .map((n) => ({ ...n, refs: n.refs ? JSON.parse(n.refs) : [] }));
  doc.book = r.book_id ? row("SELECT id, uri, title FROM books WHERE id=?", [r.book_id]) : null;
  if (r.book_id !== null && r.book_id !== undefined) {
    const sk = r.sort_key || 0;
    doc.next = row("SELECT id, title, uri FROM documents WHERE book_id=? AND (sort_key > ? OR (sort_key = ? AND id > ?)) ORDER BY sort_key, id LIMIT 1", [r.book_id, sk, sk, r.id]);
    doc.prev = row("SELECT id, title, uri FROM documents WHERE book_id=? AND (sort_key < ? OR (sort_key = ? AND id < ?)) ORDER BY sort_key DESC, id DESC LIMIT 1", [r.book_id, sk, sk, r.id]);
  } else {
    doc.next = doc.prev = null;
  }
  doc.source_url = r.collection && r.collection.startsWith("jsp-")
    ? `https://www.josephsmithpapers.org${r.uri.replace(/\/(source-note|introduction)$/, "/1")}`
    : `https://www.churchofjesuschrist.org/study${r.uri}?lang=eng`;
  return doc;
}

// Every scripture verse containing any of the given words (prefix-matched, so
// "redeem" also finds redeemed and redeemer), in canonical order. For the
// complete lists a keyword search ranked by relevance cannot give.
const VOLUMES = { ot: "Old Testament", nt: "New Testament", bofm: "Book of Mormon", dc: "Doctrine and Covenants", pgp: "Pearl of Great Price" };
// Every passage in a scope with a word family or an exact phrase, in reading
// order: the tool for "all the references to…" in any part of the library.
function allMatches({ words, phrase, mode = "any", scope = "all", limit = 400, edition = null, exclude_edition = null, within = null }) {
  let match;
  if (phrase && String(phrase).trim()) match = `"${String(phrase).trim().replace(/"/g, " ")}"`;
  else {
    const terms = String(words || "").toLowerCase().split(/[\s,]+|\bor\b/).map((w) => w.replace(/[^\p{L}\p{N}'’*]/gu, "")).filter((w) => w.length > 1);
    if (!terms.length) return { total: 0, passages: [], query: "" };
    // any of the words (the Ask tools' default), or all of them (the concordance's "with these words")
    match = terms.map((t) => (t.endsWith("*") ? `"${t.slice(0, -1)}"*` : `"${t}"*`)).join(mode === "all" ? " AND " : " OR ");
  }
  const where = ["paragraphs MATCH ?", "p.kind IN ('verse','para')"];
  const params = [match];
  if (VOLUMES[scope]) { where.push("c.slug = 'scriptures'", "d.volume = ?"); params.push(VOLUMES[scope]); }
  else if (scope === "scriptures") where.push("c.slug = 'scriptures'");
  else { const colls = scopeCollections(scope); if (colls.length) { where.push(`c.slug IN (${colls.map(() => "?").join(",")})`); params.push(...colls); } }
  if (edition) { where.push("b.title LIKE ?"); params.push(`%${edition}%`); }
  if (exclude_edition) { where.push("(b.title IS NULL OR b.title NOT LIKE ?)"); params.push(`%${exclude_edition}%`); }
  { const w = whereParts(keepWithin({ collections: [] }, within)); where.push(...w.where); params.push(...w.params); }
  const base = ` FROM paragraphs p JOIN documents d ON d.id = p.document_id JOIN collections c ON c.id = d.collection_id LEFT JOIN books b ON b.id = d.book_id WHERE ${where.join(" AND ")}`;
  let total = 0, rs = [], byDoc = [];
  try {
    total = value(`SELECT COUNT(*) ${base}`, params);
    byDoc = rows(`SELECT d.title AS title, d.volume AS volume, b.title AS book_title, c.slug AS collection, COUNT(*) AS n ${base} GROUP BY d.id ORDER BY d.sort_key`, params);
    rs = rows(`SELECT p.rowid AS paragraph_id, p.document_id, p.pid, p.kind, p.verse, p.text, d.uri, d.title, d.author, d.year, d.month, d.session,
                      d.book_slug, d.book_name, d.chapter, d.volume, c.slug AS collection, b.title AS book_title ${base} ORDER BY d.sort_key, p.seq LIMIT ?`, [...params, Math.min(limit, 600)]);
  } catch (err) {
    return { total: 0, passages: [], query: match, error: err.message };
  }
  return { total, query: match, by_document: byDoc, passages: rs.map((r) => ({ ...summary(r), paragraph_id: r.paragraph_id, doc_id: r.document_id, pid: r.pid, kind: r.kind, verse: r.verse, text: r.text, citation: citation(r, r.verse) })) };
}

// The concordance behind "N with these words": the same match and filters the search counted
// with, so the number on the button is the number of rows here. One pass over the matches
// groups them by chapter or talk, in reading order, with their rowids and no text; the counts,
// the book chips and the rows to show all come from it, and the text is fetched afterwards for
// the rows shown. `book` narrows to one chip (the chips themselves stay counted without it);
// `exact` keeps the words as typed: the index stems (faith and faithful are one entry), so the
// words are checked again in the text, by gl_exact, for the matches the index found.
const CONC_BOOK = "COALESCE(d.book_slug, 'b' || d.book_id, c.slug)";
// The grouping is kept per (match, filters, mode), a few of them, so a book chip, a second look
// or the way back from a chapter is answered from memory: on the whole library a common word
// matches hundreds of thousands of rows, and counting them again on every tap took seconds.
// Dropped with everything else derived from the library (forgetDerived).
const CONC_KEEP = 8, CONC_KEEP_IDS = 3000000;
let concCache = new Map(), concDocsCache = new Map();
// `via` is for the tests and for measuring: "fresh" counts again without the kept grouping, "join"
// counts again the plain SQL way; both must give what the kept one gives.
function concordance({ match, filters = {}, limit = 600, book = null, exact = false, via = null }) {
  if (!match) return { total: 0, passages: [], by_document: [], by_book: [], query: "" };
  const cq = { collections: filters.collections || [], speaker: filters.speaker || null, yearFrom: filters.yearFrom || null, yearTo: filters.yearTo || null,
    bookSlug: filters.bookSlug || null, volume: filters.volume || null, bookUri: filters.bookUri || null, edition: filters.edition || null, excludeEdition: filters.excludeEdition || null };
  const words = exactWords(match);
  const exactOn = !!exact && !!exactTest(match);
  const key = JSON.stringify([match, exactOn, cq.collections, cq.speaker, cq.yearFrom, cq.yearTo, cq.bookSlug, cq.volume, cq.bookUri, cq.edition, cq.excludeEdition]);
  let kept = via ? null : concCache.get(key);
  if (kept) { concCache.delete(key); concCache.set(key, kept); } // the newest last
  else {
    try {
      kept = (via === "join" ? null : concGroupsFast(match, cq, exactOn)) || concGroupsSql(match, cq, exactOn);
    } catch (err) {
      return { total: 0, passages: [], by_document: [], by_book: [], query: match, error: err.message };
    }
    const books = new Map();
    for (const g of kept.groups) {
      const b = books.get(g.bk);
      if (b) b.n += g.n; else books.set(g.bk, { key: g.bk, name: g.bname, n: g.n });
    }
    kept.books = books;
    if (!via) concCache.set(key, kept);
    // the oldest go first: past eight groupings, or past three million rowids held between them
    let held = 0;
    for (const v of concCache.values()) held += v.size;
    for (const [k, v] of concCache) {
      if (concCache.size === 1 || (concCache.size <= CONC_KEEP && held <= CONC_KEEP_IDS)) break;
      concCache.delete(k); held -= v.size;
    }
  }
  const { groups, books } = kept;
  const shown = book && books.has(book) ? groups.filter((g) => g.bk === book) : groups;
  const total = shown.reduce((a, g) => a + g.n, 0);
  const cap = Math.min(limit, 1000);
  // a document's paragraphs hold a contiguous run of rowids in reading order, so the first rows are
  // the first documents' smallest rowids; the text then comes for those alone
  const ids = [];
  for (const g of shown) {
    if (ids.length >= cap) break;
    const take = Math.min(g.n, cap - ids.length);
    for (let k = 0; k < take; k++) ids.push(g.ids[k]);
  }
  const by_document = shown.map((g) => ({ doc_id: g.doc_id, n: g.n }));
  const out = { total, query: match, by_document, by_book: [...books.values()].map((b) => ({ ...b })), book: book && books.has(book) ? book : null, exact: exactOn, words };
  if (!ids.length) return { ...out, passages: [] };
  const order = new Map(ids.map((id, i) => [id, i]));
  const details = rows(`SELECT ${PASSAGE_COLS}${PASSAGE_FROM} WHERE p.rowid IN (${ids.map(() => "?").join(",")})`, ids)
    .sort((a, b) => (a.document_id === b.document_id ? a.seq - b.seq : order.get(a.paragraph_id) - order.get(b.paragraph_id)));
  out.passages = details.map((r) => ({ ...summary(r), paragraph_id: r.paragraph_id, doc_id: r.document_id, pid: r.pid, kind: r.kind, verse: r.verse, text: r.text, citation: citation(r, r.verse) }));
  return out;
}
// The groups as one statement: every match joined to its document and grouped there. It needs
// nothing but the library, but it reads every matching row to learn its document, and in exact
// mode calls gl_exact on each.
function concGroupsSql(match, cq, exactOn) {
  const { where, params } = whereParts(cq);
  if (exactOn) { ensureExactFn(); where.push("gl_exact(p.text, ?)"); params.push(match); }
  const cond = ["paragraphs MATCH ?", ...where].join(" AND ");
  const groups = rows(`SELECT d.id AS doc_id, ${CONC_BOOK} AS bk, COALESCE(d.book_name, b.title, c.title) AS bname, COUNT(*) AS n, group_concat(p.rowid) AS ids${PASSAGE_FROM}
                    WHERE ${cond} GROUP BY d.id ORDER BY d.sort_key, d.id`, [match, ...params]);
  let size = 0;
  for (const g of groups) { g.ids = Int32Array.from(String(g.ids).split(",").map(Number)).sort(); size += g.n; }
  return { groups, size };
}
// The same groups without a join per match, once the meaning index has left its table of which
// document each paragraph belongs to (docOfRow). The matching rowids come from the full-text
// index in one value, which reads no paragraph at all. Exact mode has to read the text: only of
// the matches in documents the filters let through, once, after which the grouping is kept. The
// documents, their books and their order come from one read of the documents under the same
// filters, kept per filter. Null when the table is not there yet.
let concKeep = null; // what gl_kept tests against while a statement runs
function concGroupsFast(match, cq, exactOn) {
  const byRow = docOfRow;
  if (!byRow) return null;
  const docs = concDocs(cq);
  let list;
  if (exactOn) {
    ensureExactFn();
    concKeep = { at: docs.at, byRow };
    try { list = value("SELECT group_concat(rowid) FROM paragraphs WHERE paragraphs MATCH ? AND gl_kept(rowid) AND gl_exact(text, ?)", [match, match]); }
    finally { concKeep = null; }
  } else list = value("SELECT group_concat(rowid) FROM paragraphs WHERE paragraphs MATCH ?", [match]);
  const all = list === null || list === undefined || list === "" ? [] : String(list).split(",");
  // count per document, then lay the rowids out document by document in the documents' order,
  // each document's run in reading order
  const found = new Int32Array(all.length), count = new Int32Array(docs.ids.length);
  let n = 0;
  for (let k = 0; k < all.length; k++) {
    const id = Number(all[k]), d = docs.at[byRow[id]];
    if (!(d >= 0)) continue; // a document the filters leave out, or a row with none
    found[n++] = id; count[d]++;
  }
  const rowids = found.subarray(0, n).sort();
  const start = new Int32Array(docs.ids.length), laid = new Int32Array(n);
  const groups = [];
  let at = 0;
  for (let d = 0; d < count.length; d++) {
    start[d] = at;
    if (count[d]) groups.push({ doc_id: docs.ids[d], bk: docs.bk[d], bname: docs.bname[d], n: count[d], ids: laid.subarray(at, at + count[d]) });
    at += count[d];
  }
  for (let k = 0; k < n; k++) laid[start[docs.at[byRow[rowids[k]]]]++] = rowids[k];
  return { groups, size: n };
}
// The documents a set of filters lets through, in the concordance's order, each with its book
function concDocs(cq) {
  const key = JSON.stringify([cq.collections, cq.speaker, cq.yearFrom, cq.yearTo, cq.bookSlug, cq.volume, cq.bookUri, cq.edition, cq.excludeEdition]);
  let docs = concDocsCache.get(key);
  if (docs) return docs;
  const { where, params } = whereParts(cq);
  const rs = rows(`SELECT d.id AS doc_id, ${CONC_BOOK} AS bk, COALESCE(d.book_name, b.title, c.title) AS bname
                   FROM documents d JOIN collections c ON c.id = d.collection_id LEFT JOIN books b ON b.id = d.book_id
                   ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY d.sort_key, d.id`, params);
  const at = new Int32Array((value("SELECT MAX(id) FROM documents") || 0) + 1).fill(-1); // a document's place in the order; -1 when the filters leave it out
  docs = { ids: new Int32Array(rs.length), bk: new Array(rs.length), bname: new Array(rs.length), at };
  rs.forEach((r, i) => { docs.ids[i] = r.doc_id; docs.bk[i] = r.bk; docs.bname[i] = r.bname; at[r.doc_id] = i; });
  if (concDocsCache.size >= 4) concDocsCache.delete(concDocsCache.keys().next().value);
  concDocsCache.set(key, docs);
  return docs;
}
// The words of an FTS match as a test on plain text, the words whole: `"faith"` finds faith and
// not faithful, `"plan of salvation"` those words in that order, `"redeem"*` (a prefix asked for)
// any word that starts so. AND, OR, NOT and brackets keep their sense; what a NOT excludes the
// index has excluded already. A match this cannot read (NEAR, a column) gives null: no exact mode.
const exactCache = new Map();
// Text with nothing in it that an accent could hide in (ASCII, the Latin-1 signs, the dashes and
// curly quotes) folds by case alone: the same result without two more passes over every paragraph.
const FOLD_PLAIN = /^[\x00-\xbf\u2010-\u203f]*$/;
const foldText = (s) => { const t = String(s || ""); return FOLD_PLAIN.test(t) ? t.toLowerCase() : t.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase(); };
function parseExact(match) {
  const toks = [];
  const re = /\s*(?:"((?:[^"]|"")*)"(\*?)|(\()|(\))|([\p{L}\p{N}'’]+)(\*?))/uy;
  let m, at = 0;
  const src = String(match);
  while (at < src.length) {
    re.lastIndex = at;
    if (!(m = re.exec(src))) { if (/^\s*$/.test(src.slice(at))) break; return null; }
    at = re.lastIndex;
    if (m[3]) toks.push({ t: "(" });
    else if (m[4]) toks.push({ t: ")" });
    else if (m[5] && !m[6] && /^(AND|OR|NOT)$/.test(m[5])) toks.push({ t: m[5] });
    else if (m[5] && /^NEAR$/.test(m[5])) return null;
    else {
      const ws = foldText(m[1] !== undefined ? m[1].replace(/""/g, '"') : m[5]).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
      if (!ws.length) return null;
      toks.push({ t: "w", ws, prefix: !!(m[2] || m[6]) });
    }
  }
  let i = 0;
  const peek = () => toks[i]?.t;
  const prim = () => {
    if (peek() === "(") { i++; const e = orE(); if (peek() !== ")") throw new Error("bracket"); i++; return e; }
    if (peek() === "w") {
      const { ws, prefix } = toks[i++];
      const body = ws.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[^\\p{L}\\p{N}]+");
      const rx = new RegExp(`(?<![\\p{L}\\p{N}])${body}${prefix ? "" : "(?![\\p{L}\\p{N}])"}`, "u");
      return { test: (s) => rx.test(s), words: ws };
    }
    throw new Error("term");
  };
  const notE = () => { let e = prim(); while (peek() === "NOT") { i++; prim(); } return e; };
  const andE = () => {
    const parts = [notE()];
    while (peek() === "AND" || peek() === "w" || peek() === "(") { if (peek() === "AND") i++; parts.push(notE()); }
    return parts.length === 1 ? parts[0] : { test: (s) => parts.every((p) => p.test(s)), words: parts.flatMap((p) => p.words) };
  };
  const orE = () => {
    const parts = [andE()];
    while (peek() === "OR") { i++; parts.push(andE()); }
    return parts.length === 1 ? parts[0] : { test: (s) => parts.some((p) => p.test(s)), words: parts.flatMap((p) => p.words) };
  };
  try { const e = orE(); return i === toks.length ? e : null; } catch (_) { return null; }
}
function exactOf(match) {
  if (!exactCache.has(match)) { if (exactCache.size > 200) exactCache.clear(); exactCache.set(match, parseExact(match)); }
  return exactCache.get(match);
}
function exactTest(match) { return exactOf(match)?.test || null; }
function exactWords(match) { return [...new Set(exactOf(match)?.words || [])]; }
// gl_exact(text, match) for SQL; registered on whichever database is open, once.
let exactFnDb = null;
function ensureExactFn() {
  if (exactFnDb === db) return;
  db.createFunction("gl_exact", (_ctx, text, match) => { const t = exactTest(String(match)); return !t || t(foldText(text)) ? 1 : 0; }, { arity: 2, deterministic: true });
  // gl_kept(rowid): is this paragraph in a document the concordance's filters let through
  db.createFunction("gl_kept", (_ctx, id) => (concKeep && concKeep.at[concKeep.byRow[id]] >= 0 ? 1 : 0), { arity: 1 });
  exactFnDb = db;
}

function allVerses(words, volume, limit) {
  const terms = String(words || "").toLowerCase().split(/[\s,]+|\bor\b/).map((w) => w.replace(/[^\p{L}\p{N}'’*]/gu, "")).filter((w) => w.length > 1);
  if (!terms.length) return { total: 0, verses: [], query: "" };
  const match = terms.map((t) => (t.endsWith("*") ? `"${t.slice(0, -1)}"*` : `"${t}"*`)).join(" OR ");
  const where = ["paragraphs MATCH ?", "p.kind = 'verse'", "c.slug = 'scriptures'"];
  const params = [match];
  if (volume && VOLUMES[volume]) { where.push("d.volume = ?"); params.push(VOLUMES[volume]); }
  const base = ` FROM paragraphs p JOIN documents d ON d.id = p.document_id JOIN collections c ON c.id = d.collection_id WHERE ${where.join(" AND ")}`;
  let total = 0, rs = [];
  try {
    total = value(`SELECT COUNT(*) ${base}`, params);
    rs = rows(`SELECT p.rowid AS paragraph_id, p.document_id, p.pid, p.kind, p.verse, p.text, d.uri, d.title, d.author, d.year, d.month, d.session,
                      d.book_slug, d.book_name, d.chapter, d.volume, c.slug AS collection ${base} ORDER BY d.sort_key, p.seq LIMIT ?`, [...params, Math.min(limit, 600)]);
  } catch (err) {
    return { total: 0, verses: [], query: match, error: err.message };
  }
  return { total, query: match, verses: rs.map((r) => ({ ...summary(r), paragraph_id: r.paragraph_id, doc_id: r.document_id, pid: r.pid, kind: r.kind, verse: r.verse, text: r.text, citation: citation(r, r.verse) })) };
}

// The paragraphs around one hit, for giving Claude a little more than a verse.
function context(docId, pid, before, after) {
  const d = row("SELECT d.id, d.uri, d.title, d.author, d.year, d.month, d.session, d.book_slug, d.book_name, d.chapter, d.volume, d.par_first, d.par_last, c.slug AS collection, b.title AS book_title FROM documents d JOIN collections c ON c.id=d.collection_id LEFT JOIN books b ON b.id = d.book_id WHERE d.id=?", [docId]);
  if (!d || d.par_first === null) return null;
  const anchor = row("SELECT seq FROM paragraphs WHERE rowid BETWEEN ? AND ? AND pid=?", [d.par_first, d.par_last, pid]);
  if (!anchor) return null;
  const rs = rows("SELECT rowid AS paragraph_id, seq, pid, kind, verse, text FROM paragraphs WHERE rowid BETWEEN ? AND ? AND seq BETWEEN ? AND ? AND kind IN ('verse','para','summary','heading') ORDER BY seq",
    [d.par_first, d.par_last, anchor.seq - before, anchor.seq + after]);
  const verses = rs.filter((r) => r.kind === "verse").map((r) => r.verse).filter((v) => v !== null);
  let cite = citation(d);
  if (verses.length && d.book_slug) {
    const b = S.book(d.book_slug);
    const ch = /^\d+$/.test(String(d.chapter)) ? parseInt(d.chapter, 10) : d.chapter;
    cite = b ? S.citation(b, ch, verses[0], verses[verses.length - 1]) : cite;
  }
  return { ...summary(d), citation: cite, anchor_pid: pid, paragraphs: rs };
}

function normalizeUri(uri) {
  uri = uri.trim();
  if (uri.startsWith("http")) { try { uri = new URL(uri).pathname; } catch (_) {} }
  uri = uri.split("?")[0].split("#")[0];
  if (uri.startsWith("/study/")) uri = uri.slice(6);
  if (uri.startsWith("/eng/")) uri = uri.slice(4);
  if (!uri.startsWith("/")) uri = "/" + uri;
  return uri.replace(/\/+$/, "") || "/";
}

// Where a link leads inside the library: a page (and the paragraph on it), a whole book, or
// nothing. The Church's pages write the same place several ways, and all of them should open
// the local copy:
//   /study/scriptures/bofm/alma/32?lang=eng&id=p21#p21      /study/scriptures/bofm/alma/32.21-27?lang=eng
//   /study/manual/preach-my-gospel-2023/06-chapter-3?lang=eng&id=p12#p12
//   /study/manual/preach-my-gospel-2023?lang=eng               (a book: its contents open)
//   https://www.churchofjesuschrist.org/study/general-conference/2023/10/51nelson?lang=eng
//   https://www.lds.org/scriptures/bofm/alma/32.21?lang=eng#20   (the old site: verses counted from 0)
//   https://scriptures.lds.org/en/alma/32/21                    (older still: book, chapter, verses)
//   /study/scriptures/bofm/alma/32.21,23-25                      (a list: the first verse, and all of them in pids)
//   https://www.josephsmithpapers.org/paper-summary/journal-1832-1834/3   (a page of a document the library holds)
//   /study/scriptures                                            (a whole shelf)
// A page the library lacks is not found, whatever it holds around it: the link goes to the web.
// When the book or the conference it belongs to is here, that comes back as near, so the app
// can offer its contents beside the way out; it does not open them in the page's place.
const CHURCH_HOST = /(^|\.)(churchofjesuschrist\.org|lds\.org)$/i;
const PAPERS_HOST = /(^|\.)josephsmithpapers\.org$/i;
const SHELF_URI = { "/scriptures": ["scriptures", "Scriptures"], "/general-conference": ["general-conference", "General Conference"] };
function resolve(href) {
  let u;
  // the Gospel Library app's own addresses (gospellibrary://content/scriptures/bofm/alma/32?verse=21) name the same pages
  href = String(href || "").trim().replace(/^gospellibrary:\/\/content\//i, "https://www.churchofjesuschrist.org/study/");
  try { u = new URL(String(href || "").trim(), "https://www.churchofjesuschrist.org"); } catch (_) { return { found: false, href }; }
  const papers = PAPERS_HOST.test(u.hostname);
  if (!/^https?:$/.test(u.protocol) || !(papers || CHURCH_HOST.test(u.hostname))) return { found: false, href };
  let path = u.pathname;
  try { path = decodeURIComponent(path); } catch (_) {}
  let uri = normalizeUri(path);
  let pid = null, pidEnd = null, pids = null;
  // "p21-p27", "21-27" -> the first and last paragraph named; "21,23-25" -> the first, and every verse listed
  const span = (txt) => {
    const groups = String(txt || "").split(/[,;]/).map((g) => g.split("-").map((x) => x.trim()).filter(Boolean)).filter((g) => g.length);
    if (!groups.length) return;
    const norm = (x) => /^\d+$/.test(x) ? `p${x}` : x;
    const first = groups[0];
    pid = norm(first[0]);
    if (first.length > 1 && /^p?\d+$/.test(first[first.length - 1])) pidEnd = norm(first[first.length - 1]);
    if (groups.length > 1 && groups.every((g) => g.every((x) => /^p?\d+$/.test(x)))) {
      const all = new Set();
      for (const g of groups) {
        const from = Number(g[0].replace("p", "")), to = Number(g[g.length - 1].replace("p", ""));
        for (let v = from; v <= Math.max(from, to) && all.size < 200; v++) all.add(v);
      }
      pids = [...all].sort((x, y) => x - y).map((v) => `p${v}`);
    }
  };
  const idp = u.searchParams.get("id");
  if (idp) span(idp);
  // ?verse=21 (and 21-23, or 21,23): the verse by its number
  const vp = u.searchParams.get("verse");
  if (!pid && vp && /^\d[\d,\s-]*$/.test(vp)) span(vp);
  // scriptures.lds.org/en/alma/32/21: the book by the name it still has in an address (1_ne is 1-ne)
  const old = /^scriptures\./i.test(u.hostname) ? path.match(/^\/[a-z]{2,3}\/([a-z0-9_]+)(?:\/(\d+)(?:\/([\d,-]+))?)?\/?$/i) : null;
  const oldBook = old ? S.books.find((b) => b.uri.endsWith("/" + old[1].toLowerCase().replace(/_/g, "-"))) : null;
  if (oldBook) { uri = old[2] ? `${oldBook.uri}/${old[2]}` : oldBook.uri; if (old[3] && !pid) span(old[3]); }
  // a verse written into the path: alma/32.21-27
  const m = uri.match(/^(.*\/[^/.]+)\.(\d+(?:[-,]\d+)*)$/);
  if (m && !row("SELECT 1 FROM documents WHERE uri=?", [uri])) { uri = m[1]; if (!pid) span(m[2]); }
  if (!pid && u.hash) {
    let h = u.hash.slice(1);
    try { h = decodeURIComponent(h); } catch (_) {}
    if (/^\d+$/.test(h)) pid = /lds\.org$/i.test(u.hostname) ? `p${Number(h) + 1}` : `p${h}`;
    else if (h) pid = /^p?\d/.test(h) ? h.split(/[,-]/)[0] : h; // #p21-p23 is its first; #title_number87 or #source-note is itself
  }
  // the Papers and the Church's site are different places: a path on one is not a page of the other
  // (an address with no site at all, the library's own uri, is whichever it is)
  const bare = /^\/(?!\/)/.test(String(href || "").trim());
  const ours = (r) => r && (bare || papers === String(r.collection || "").startsWith("jsp-")) ? r : null;
  const find = (x) => ours(row("SELECT d.id, d.uri, d.title, c.slug AS collection FROM documents d JOIN collections c ON c.id=d.collection_id WHERE d.uri=?", [x]));
  const page = (r, at) => ({ found: true, kind: "page", doc_id: r.id, uri: r.uri, title: r.title, pid: at, pid_end: pidEnd, pids, collection: r.collection });
  if (papers) {
    // a Papers address ends in the page of the document it shows (/journal-1832-1834/3); the library
    // holds the document whole. #source-note and #historical-intro are pages of their own here.
    const whole = uri.replace(/\/\d+$/, "");
    const part = { "source-note": "source-note", "historical-intro": "introduction" }[u.hash.slice(1)];
    const own = part ? find(`${whole}/${part}`) : null;
    const pr = own || find(uri) || find(whole);
    if (pr) return page(pr, own ? null : pid);
  }
  const r = find(uri);
  if (r) return page(r, pid);
  if (!papers && SHELF_URI[uri] && row("SELECT 1 FROM documents d JOIN collections c ON c.id=d.collection_id WHERE c.slug=? LIMIT 1", [SHELF_URI[uri][0]])) {
    return { found: true, kind: "shelf", collection: SHELF_URI[uri][0], title: SHELF_URI[uri][1] };
  }
  const sb = papers ? null : S.bookForUri(uri);
  const scriptureBook = (b) => ({ kind: "book", collection: "scriptures", book_slug: b.slug, title: b.name });
  if (sb && sb.book && !sb.chapter) return { found: true, ...scriptureBook(sb.book) }; // a book of scripture: its chapters
  const findBook = (x) => ours(row("SELECT b.id, b.uri, b.title, c.slug AS collection FROM books b JOIN collections c ON c.id=b.collection_id WHERE b.uri=?", [x]));
  const asBook = (b) => ({ kind: "book", book_id: b.id, book_uri: b.uri, title: b.title, collection: b.collection });
  const b = findBook(uri);
  if (b) return { found: true, ...asBook(b) };
  // a section of a page the library holds under the page's own address (/manual/x/chapter/section)
  const parent = uri.replace(/\/[^/]+$/, "");
  if (parent.split("/").length >= 3) {
    const pr = find(parent);
    if (pr) return page(pr, pid || uri.slice(parent.length + 1));
  }
  // a chapter or a talk the library lacks, in a book or a conference it holds
  if (sb && sb.book && row("SELECT 1 FROM documents WHERE uri LIKE ? LIMIT 1", [sb.book.uri + "/%"])) return { found: false, href, near: scriptureBook(sb.book) };
  for (let up = parent; up.split("/").length >= 3; up = up.replace(/\/[^/]+$/, "")) {
    const pb = findBook(up);
    if (pb) return { found: false, href, near: asBook(pb) };
  }
  // an earlier edition of a book the library holds: the edition it holds opens, and a page of
  // the earlier one is offered the contents of the one held
  for (const [was, now] of EDITIONS) {
    if (uri !== was && !uri.startsWith(was + "/")) continue;
    const nb = findBook(now);
    if (nb) return uri === was ? { found: true, ...asBook(nb) } : { found: false, href, near: asBook(nb) };
  }
  return { found: false, href };
}
const EDITIONS = [
  ["/manual/preach-my-gospel-a-guide-to-missionary-service", "/manual/preach-my-gospel-2023"],
  ["/manual/missionary-standards-for-disciples-of-jesus-christ", "/manual/missionary-standards-for-disciples-of-jesus-christ-2023"],
];

// The study-help entries (Topical Guide, Bible Dictionary, Guide to the Scriptures) whose title
// is one of the words given, for a word's sheet: "beginning" finds TG "Beginning" if there is one.
const HELP_BOOK = { tg: "Topical Guide", bd: "Bible Dictionary", gs: "Guide to the Scriptures" };
function studyHelps(words) {
  const want = [...new Set(words.map((w) => String(w || "").toLowerCase().replace(/[^a-z' -]/g, "").trim()).filter((w) => w.length >= 3))].slice(0, 12);
  if (!want.length) return [];
  const q = want.map(() => "?").join(",");
  const rs = rows(`SELECT d.id, d.uri, d.title FROM documents d JOIN collections c ON c.id = d.collection_id WHERE c.slug = 'study-helps' AND lower(d.title) IN (${q}) ORDER BY d.uri LIMIT 12`, want);
  return rs.map((r) => ({ id: r.id, uri: r.uri, title: r.title, book: HELP_BOOK[(r.uri.match(/^\/scriptures\/(tg|bd|gs)\//) || [])[1]] || "Study helps" }))
    .sort((a, b) => want.indexOf(a.title.toLowerCase()) - want.indexOf(b.title.toLowerCase()) || a.book.localeCompare(b.book));
}

function speakers(prefix) {
  let where = "WHERE c.slug='general-conference' AND d.author IS NOT NULL AND d.author != ''";
  const params = [];
  if (prefix) { where += " AND d.author LIKE ?"; params.push(`%${prefix}%`); }
  return rows(`SELECT d.author AS name, COUNT(*) AS talks, MIN(d.year) AS first_year, MAX(d.year) AS last_year
                 FROM documents d JOIN collections c ON c.id=d.collection_id ${where}
                GROUP BY d.author ORDER BY talks DESC, name LIMIT 300`, params);
}

// ----------------------------------------------------------------- browse ----
function stats() {
  versionIndexes();
  const out = { collections: rows(`SELECT c.slug, c.title, c.kind, COUNT(d.id) AS docs, COALESCE(SUM(d.word_count), 0) AS words, MAX(d.fetched_at) AS last_fetched
                                     FROM collections c LEFT JOIN documents d ON d.collection_id=c.id GROUP BY c.id ORDER BY c.sort`) };
  out.documents = out.collections.reduce((n, c) => n + c.docs, 0);
  const counts = metaValue("counts") || { paragraphs: 0, verses: 0 };
  out.paragraphs = counts.paragraphs; out.verses = counts.verses;
  out.talks = value("SELECT COUNT(*) FROM documents d JOIN collections c ON c.id=d.collection_id WHERE c.slug='general-conference'");
  out.last_run = row("SELECT * FROM sync_runs ORDER BY id DESC LIMIT 1");
  out.latest_conference = row("SELECT year, month FROM documents d JOIN collections c ON c.id=d.collection_id WHERE c.slug='general-conference' AND year IS NOT NULL ORDER BY year DESC, month DESC LIMIT 1");
  out.meta = Object.fromEntries(rows("SELECT key, value FROM meta").map((r) => [r.key, JSON.parse(r.value)]));
  out.engine = { mode, ...(current || {}) };
  out.originals = haveOriginals() ? metaValue("originals") : null;
  return out;
}

function browse(slug) {
  if (!slug) return { collections: rows("SELECT c.slug, c.title, c.kind, COUNT(d.id) AS docs FROM collections c LEFT JOIN documents d ON d.collection_id=c.id GROUP BY c.id ORDER BY c.sort") };
  const order = slug === "general-conference" ? "b.sort DESC, b.id" : "b.sort, b.id";
  return { collection: slug, books: rows(`SELECT b.id, b.uri, b.title, b.year, b.month, b.entry_count, b.status, b.sort,
                                                   (SELECT COUNT(*) FROM documents d WHERE d.book_id=b.id) AS docs
                                              FROM books b JOIN collections c ON c.id=b.collection_id WHERE c.slug=? ORDER BY ${order}`, [slug]) };
}

const MONTHS = ["", "January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
function outline({ conference = null, speaker = null, calling = null, year_from = null, year_to = null, book = null, shelf = null } = {}) {
  const confs = () => rows(`SELECT b.id, b.title, b.year, b.month, (SELECT COUNT(*) FROM documents d WHERE d.book_id = b.id) AS talks
                            FROM books b JOIN collections c ON c.id = b.collection_id
                            WHERE c.slug = 'general-conference' AND b.year IS NOT NULL ORDER BY b.year DESC, b.month DESC`).filter((b) => b.talks > 0);
  const talkCols = "d.id AS doc_id, d.title, d.author, d.author_role AS calling, d.session, d.year, d.month, d.word_count AS words, d.description AS summary";
  if (conference !== null && conference !== undefined && String(conference).trim()) {
    const held = confs();
    if (!held.length) return { error: "No general conference is on this device." };
    const want = String(conference).trim().toLowerCase();
    let b = null;
    if (/^(latest|last|newest|most recent|this)$/.test(want)) b = held[0];
    else if (/^(previous|the one before)$/.test(want)) b = held[1] || null;
    else {
      const y = (want.match(/\b(19|20)\d\d\b/) || [])[0];
      const m = /\b(apr|04|-4\b)/.test(want) ? 4 : /\b(oct|10)\b/.test(want) ? 10 : null;
      b = held.find((x) => (!y || x.year === Number(y)) && (!m || x.month === m) && (y || m)) || null;
    }
    if (!b) return { error: `No conference matches "${conference}". Held here: ${held.slice(0, 8).map((x) => `${MONTHS[x.month]} ${x.year}`).join(", ")}${held.length > 8 ? ", and earlier" : ""}.` };
    const talks = rows(`SELECT ${talkCols} FROM documents d WHERE d.book_id = ? ORDER BY d.sort_key, d.id`, [b.id]);
    return { kind: "conference", title: `${MONTHS[b.month]} ${b.year} general conference`, year: b.year, month: b.month, latest: b.id === held[0].id, talks };
  }
  if (speaker || calling) {
    const where = ["c.slug = 'general-conference'"], args = [];
    if (speaker) { where.push("d.author LIKE ?"); args.push(`%${String(speaker).trim()}%`); }
    if (calling) { where.push("d.author_role LIKE ?"); args.push(`%${String(calling).trim()}%`); }
    if (Number(year_from)) { where.push("d.year >= ?"); args.push(Number(year_from)); }
    if (Number(year_to)) { where.push("d.year <= ?"); args.push(Number(year_to)); }
    const talks = rows(`SELECT ${talkCols} FROM documents d JOIN collections c ON c.id = d.collection_id WHERE ${where.join(" AND ")} ORDER BY d.year DESC, d.month DESC, d.sort_key LIMIT 300`, args);
    return { kind: "talks", title: `Conference talks${speaker ? ` by ${speaker}` : ""}${calling ? ` (${calling})` : ""}`, talks };
  }
  if (book) {
    const q = String(book).trim();
    const b = row("SELECT b.id FROM books b WHERE b.uri = ?", [normalizeUri(q)]) || row("SELECT b.id FROM books b WHERE b.title LIKE ? ORDER BY length(b.title) LIMIT 1", [`%${q}%`]);
    if (!b) return { error: `No book here has "${q}" in its title.` };
    const t = bookToc(null, b.id);
    return { kind: "book", title: t.title, entries: (t.nodes || []).slice(0, 500).map((n) => ({ doc_id: n.doc_id || null, title: n.title, section: n.kind === "section", note: n.subtitle || "" })) };
  }
  if (shelf) {
    const q = String(shelf).trim().toLowerCase();
    const c = rows("SELECT slug, title FROM collections").find((x) => x.slug === q || x.slug.includes(q) || String(x.title).toLowerCase().includes(q));
    if (!c) return { error: `No shelf here is called "${shelf}".` };
    return { kind: "shelf", title: c.title, books: browse(c.slug).books.filter((b) => b.docs > 0).slice(0, 400).map((b) => ({ title: b.title, pages: b.docs, year: b.year || null, month: b.month || null })) };
  }
  return { kind: "library", shelves: rows("SELECT c.slug, c.title, COUNT(d.id) AS pages FROM collections c LEFT JOIN documents d ON d.collection_id = c.id GROUP BY c.id ORDER BY c.sort").filter((c) => c.pages > 0),
    conferences: confs().slice(0, 12).map((b) => ({ title: `${MONTHS[b.month]} ${b.year}`, talks: b.talks })) };
}

function bookToc(uri, id) {
  const b = id !== undefined && id !== null ? row("SELECT * FROM books WHERE id=?", [Number(id)]) : row("SELECT * FROM books WHERE uri=?", [normalizeUri(uri || "")]);
  if (!b) return { error: "no such book" };
  let found;
  try { found = rows("SELECT id, uri, title, author, subtitle FROM documents WHERE book_id=?", [b.id]); }
  catch (_) { found = rows("SELECT id, uri, title, author FROM documents WHERE book_id=?", [b.id]); } // a library from before subtitles were kept
  const docs = new Map(found.map((d) => [d.uri, d]));
  const nodes = b.toc_json ? JSON.parse(b.toc_json) : [];
  for (const n of nodes) {
    // a long paper of the Joseph Smith Papers is stored one document per page; the entry opens its first page
    const d = docs.get(n.uri) || (n.uri ? docs.get(n.uri + "/1") : undefined);
    n.doc_id = d ? d.id : null;
    if (d && !n.subtitle && d.author) n.subtitle = d.author;
    if (d && !n.subtitle && /^\d+$/.test(d.subtitle || "")) n.subtitle = d.subtitle; // a hymn's number, on the right of its row
  }
  return { id: b.id, uri: b.uri, title: b.title, year: b.year, month: b.month, nodes, status: b.status };
}

function recent() {
  const latest = row(`SELECT b.id, b.uri, b.title, b.year, b.month FROM books b JOIN collections c ON c.id=b.collection_id
                       WHERE c.slug='general-conference' AND b.status='ok' AND EXISTS (SELECT 1 FROM documents d WHERE d.book_id=b.id)
                       ORDER BY b.year DESC, b.month DESC LIMIT 1`);
  if (!latest) return { conference: null, talks: [] };
  return { conference: latest, talks: rows("SELECT id, uri, title, author, author_role, session, description FROM documents WHERE book_id=? ORDER BY sort_key, id", [latest.id]) };
}

// Come, Follow Me lessons carry their week in the title ("November 3–9. Ether 12–15: …",
// "December 29–January 4. …"); the manual's year is in its address. This week's lesson is the
// one whose span holds today; the next one follows it in the manual.
const MONTH_NAMES = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const WEEK_RE = new RegExp(`^\\s*(${MONTH_NAMES.join("|")})\\s+(\\d{1,2})(?:\\s*[–—-]\\s*(?:(${MONTH_NAMES.join("|")})\\s+)?(\\d{1,2}))?`, "i");
function thisWeek(today) {
  const docs = rows(`SELECT d.id, d.uri, d.title, d.description, d.sort_key, b.title AS book_title, b.uri AS book_uri, b.year AS book_year
                       FROM documents d JOIN books b ON b.id = d.book_id JOIN collections c ON c.id = d.collection_id WHERE c.slug = 'come-follow-me' ORDER BY b.uri, d.sort_key, d.id`);
  const lessons = [];
  for (const d of docs) {
    const m = WEEK_RE.exec(d.title || "");
    if (!m) continue;
    const year = d.book_year || Number((d.book_uri.match(/(20\d\d)/) || [])[1]) || today.getFullYear();
    const m1 = MONTH_NAMES.indexOf(m[1].toLowerCase()), m2 = m[3] ? MONTH_NAMES.indexOf(m[3].toLowerCase()) : m1;
    // a manual's first lesson begins in the December before its year ("December 29–January 4")
    const wraps = m1 === 11 && m2 === 0;
    const start = new Date(wraps ? year - 1 : year, m1, Number(m[2]));
    const end = new Date(year, m2, Number(m[4] || m[2]), 23, 59, 59);
    lessons.push({ id: d.id, uri: d.uri, title: d.title, description: d.description, book_title: d.book_title, book_uri: d.book_uri, start: start.getTime(), end: end.getTime() });
  }
  lessons.sort((a, b) => a.start - b.start);
  const now = today.getTime();
  const current = lessons.filter((l) => l.start <= now && now <= l.end);
  const lesson = current.sort((a, b) => Math.abs(new Date(a.start).getFullYear() - today.getFullYear()) - Math.abs(new Date(b.start).getFullYear() - today.getFullYear()))[0] || null;
  const next = lessons.find((l) => l.start > now && (!lesson || l.book_uri === lesson.book_uri || l.start - now < 8 * 86400000)) || null;
  return { lesson, next };
}

function shelf() {
  const have = new Map(rows("SELECT d.uri, d.id FROM documents d JOIN collections c ON c.id=d.collection_id WHERE c.slug='scriptures'").map((r) => [r.uri, r.id]));
  const volumes = new Map();
  for (const b of S.books) {
    if (!volumes.has(b.volume_slug)) volumes.set(b.volume_slug, { slug: b.volume_slug, name: b.volume_name, books: [] });
    volumes.get(b.volume_slug).books.push({
      slug: b.slug, name: b.name, abbrev: b.abbrev, uri: b.uri, group: b.group,
      chapters: b.chapters.map((c) => ({ n: c, uri: `${b.uri}/${c}`, doc_id: have.get(`${b.uri}/${c}`) ?? null })),
    });
  }
  return { volumes: [...volumes.values()], have: have.size };
}

// -------------------------------------------------------------- originals ----
// The Hebrew Bible and the Greek New Testament, word by word (STEP Bible data,
// Tyndale House, CC BY 4.0), keyed to the KJV's chapters and verses. Psalm
// titles are verse 0. Mirrors gospel_library/originals.py.
let originalsKnown = null;
function haveOriginals() {
  if (originalsKnown === null) {
    try { originalsKnown = !!value("SELECT 1 FROM sqlite_master WHERE name='original_words'") && !!metaValue("originals"); }
    catch (_) { originalsKnown = false; }
  }
  return originalsKnown;
}
const HEBREW_RE = /[֐-׿]/, GREEK_RE = /[Ͱ-Ͽἀ-῿]/;
const STRONGS_RE = /^\s*(?:strongs?\s*:?\s*)?([HGhg])\s*0*(\d{1,4})\s*([A-Za-z]?)\s*$/;
// Letters only, the way the index stores them: Hebrew without points or
// cantillation, Greek without accents or breathings and with one sigma.
function plainText(text, lang) {
  if (lang === "he") return text.replace(/[֑-ֽֿ-ׇ]/g, "").replace(/־/g, " ").replace(/׃/g, "").replace(/׀/g, " ").replace(/\s+/g, " ").trim();
  return text.normalize("NFD").replace(/\p{M}/gu, "").normalize("NFC").replace(/ς/g, "σ").replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
}
function asciiTranslit(t) { return String(t || "").normalize("NFD").replace(/\p{M}/gu, "").replace(/[^A-Za-z]/g, "").toLowerCase(); }
function normStrongs(x) {
  const m = STRONGS_RE.exec(String(x || ""));
  return m ? m[1].toUpperCase() + m[2].padStart(4, "0") + m[3].toUpperCase() : null;
}
// What kind of original-language query this is, if any.
function originalKind(q) {
  const t = String(q || "").trim();
  if (!t) return null;
  if (HEBREW_RE.test(t)) return "hebrew";
  if (GREEK_RE.test(t)) return "greek";
  if (STRONGS_RE.test(t)) return "strongs";
  if (/^translit(?:eration)?\s*:/i.test(t)) return "translit";
  return null;
}
function bookOrder(slug) { const b = S.book(slug); return b ? b.book_index ?? S.books.indexOf(b) : 999; }
function langOf(slug) { const b = S.book(slug); return b && b.volume_slug === "new-testament" ? "gr" : "he"; }
function langName(lang) { return lang === "gr" ? "Greek" : "Hebrew"; }
const wordOut = (r) => ({ seq: r.seq, word: r.word, translit: r.translit, gloss: r.gloss, strongs: r.strongs, morph: r.morph, flags: r.flags, tags: r.tags || "" });

function originalWords({ doc_id = null, book = null, chapter = null, verse = null, verse_to = null, parse = false, max_words = 0 }) {
  if (!haveOriginals()) return { available: false };
  if (doc_id !== null && doc_id !== undefined && !book) {
    const d = row("SELECT book_slug, chapter FROM documents WHERE id=?", [Number(doc_id)]);
    if (d) { book = d.book_slug; chapter = d.chapter; }
  }
  if (!book && typeof chapter === "string") {
    const ref = S.parseReference(chapter);
    if (ref) { book = ref.book.slug; chapter = ref.chapter; if (ref.verse && verse === null) { verse = ref.verse; verse_to = ref.verseEnd || ref.verse; } }
  }
  const ch = parseInt(chapter, 10);
  if (!book || !Number.isFinite(ch)) return { available: true, verses: [], lang: null, error: "give a Bible chapter or verse" };
  const where = ["book = ?", "chapter = ?"];
  const params = [book, ch];
  if (verse !== null && verse !== undefined) { where.push("verse BETWEEN ? AND ?"); params.push(Number(verse), Number(verse_to ?? verse)); }
  const rs = rows(`SELECT verse, seq, lang, word, translit, gloss, strongs, root, morph, tags, flags FROM original_words WHERE ${where.join(" AND ")} ORDER BY verse, seq`, params);
  const verses = [];
  let cur = null, truncated = false;
  for (const [i, r] of rs.entries()) {
    if (max_words && i >= max_words) { truncated = true; break; }
    if (!cur || cur.verse !== r.verse) { cur = { verse: r.verse, lang: r.lang, words: [] }; verses.push(cur); }
    const w = wordOut(r);
    if (parse) w.grammar = morphShort(r.morph);
    cur.words.push(w);
  }
  if (truncated && verses.length > 1) verses.pop();
  // the KJV's text of each verse, from the library's own chapter
  const b = S.book(book);
  const d = row("SELECT id, par_first, par_last FROM documents WHERE book_slug=? AND chapter=?", [book, String(ch)]);
  if (d && d.par_first !== null) {
    const texts = new Map(rows("SELECT verse, pid, text FROM paragraphs WHERE rowid BETWEEN ? AND ? AND kind='verse'", [d.par_first, d.par_last]).map((r) => [r.verse, r]));
    for (const v of verses) { const t = texts.get(v.verse); if (t) { v.text = t.text; v.pid = t.pid; } }
    for (const v of verses) v.citation = b ? (v.verse ? S.citation(b, ch, v.verse) : `${S.citation(b, ch)} (title)`) : `${book} ${ch}:${v.verse}`;
  }
  const lang = verses[0]?.lang || langOf(book);
  return { available: true, book, book_name: b ? b.name : book, chapter: ch, doc_id: d ? d.id : null, lang, language: langName(lang), verses, truncated, credit: ORIGINALS_CREDIT };
}
// A grammar code in a few words, for a line of text ("preposition + noun, singular feminine, absolute").
const morphCache = new Map();
function morphShort(code) {
  if (!code) return "";
  if (morphCache.has(code)) return morphCache.get(code);
  const parts = morphCodes(code).map((m) => (m.short || m.code).replace(/^"|"$/g, "").replace(/\s+/g, " ").trim());
  const out = parts.join(" + ");
  morphCache.set(code, out);
  return out;
}
// Where a verse is in the library: for opening it from a lexicon's references.
const STEP_BOOKS = { Gen: "genesis", Exo: "exodus", Lev: "leviticus", Num: "numbers", Deu: "deuteronomy", Jos: "joshua", Jdg: "judges", Rut: "ruth", "1Sa": "1-samuel", "2Sa": "2-samuel", "1Ki": "1-kings", "2Ki": "2-kings", "1Ch": "1-chronicles", "2Ch": "2-chronicles", Ezr: "ezra", Neh: "nehemiah", Est: "esther", Job: "job", Psa: "psalms", Pro: "proverbs", Ecc: "ecclesiastes", Sng: "song-of-solomon", Isa: "isaiah", Jer: "jeremiah", Lam: "lamentations", Ezk: "ezekiel", Dan: "daniel", Hos: "hosea", Jol: "joel", Amo: "amos", Oba: "obadiah", Jon: "jonah", Mic: "micah", Nam: "nahum", Hab: "habakkuk", Zep: "zephaniah", Hag: "haggai", Zec: "zechariah", Mal: "malachi", Mat: "matthew", Mrk: "mark", Luk: "luke", Jhn: "john", Act: "acts", Rom: "romans", "1Co": "1-corinthians", "2Co": "2-corinthians", Gal: "galatians", Eph: "ephesians", Php: "philippians", Col: "colossians", "1Th": "1-thessalonians", "2Th": "2-thessalonians", "1Ti": "1-timothy", "2Ti": "2-timothy", Tit: "titus", Phm: "philemon", Heb: "hebrews", Jas: "james", "1Pe": "1-peter", "2Pe": "2-peter", "1Jn": "1-john", "2Jn": "2-john", "3Jn": "3-john", Jud: "jude", Rev: "revelation" };
function locate({ ref = null, book = null, chapter = null, verse = null }) {
  if (ref) {
    const m = /^([1-3]?[A-Za-z]{2,3})\.(\d+)(?:[.:](\d+))?/.exec(String(ref).trim());
    if (!m) return { found: false };
    book = STEP_BOOKS[m[1]] || null; chapter = Number(m[2]); verse = m[3] ? Number(m[3]) : null;
  }
  if (!book) return { found: false };
  const d = row("SELECT id, par_first, par_last, title FROM documents WHERE book_slug=? AND chapter=?", [book, String(parseInt(chapter, 10))]);
  if (!d) return { found: false };
  let pid = null;
  if (verse && d.par_first !== null) { const p = row("SELECT pid FROM paragraphs WHERE rowid BETWEEN ? AND ? AND kind='verse' AND verse=?", [d.par_first, d.par_last, Number(verse)]); pid = p ? p.pid : null; }
  const b = S.book(book);
  return { found: true, doc_id: d.id, pid, title: d.title, citation: b ? S.citation(b, parseInt(chapter, 10), verse || undefined) : d.title };
}
const ORIGINALS_CREDIT = "STEP Bible data from Tyndale House, Cambridge (CC BY 4.0), www.STEPBible.org";

// A Strong's number: its lexicon entry, the senses the data tells apart, how
// often it occurs and where, with the KJV's verse beside each occurrence.
function lexiconEntry(strongs, limit = 80) {
  if (!haveOriginals()) return null;
  const key = normStrongs(strongs);
  if (!key) return null;
  let entry = row("SELECT * FROM original_lexicon WHERE strongs=?", [key]);
  if (!entry) entry = row("SELECT * FROM original_lexicon WHERE base=? ORDER BY strongs LIMIT 1", [key.slice(0, 5)]);
  const exact = /[A-Z]$/.test(key);
  const cond = exact ? "strongs = ?" : "strongs >= ? AND strongs < ?";
  const cp = exact ? [key] : [key, key + "~"];
  const count = value(`SELECT COUNT(*) FROM original_words WHERE ${cond}`, cp) || 0;
  if (!entry && !count) return null;
  const glosses = rows(`SELECT gloss, COUNT(*) AS n FROM original_words WHERE ${cond} GROUP BY gloss ORDER BY n DESC LIMIT 12`, cp)
    .map((g) => ({ gloss: (g.gloss || "").replace(/[<>\[\]]/g, "").trim(), n: g.n })).filter((g) => g.gloss);
  const senses = entry ? rows("SELECT strongs, lemma, translit, type, gloss FROM original_lexicon WHERE base=? AND strongs != base ORDER BY strongs", [entry.base]) : [];
  const books = rows(`SELECT book, COUNT(*) AS n FROM original_words WHERE ${cond} GROUP BY book`, cp)
    .sort((a, b) => bookOrder(a.book) - bookOrder(b.book)).map((r) => ({ book: r.book, name: S.book(r.book)?.name || r.book, n: r.n }));
  const occ = limit > 0 ? occurrences(cond, cp, limit) : { verses: [], total: value(`SELECT COUNT(DISTINCT book || '/' || chapter || '/' || verse) FROM original_words WHERE ${cond}`, cp) || 0 };
  const lang = entry ? entry.lang : (key[0] === "G" ? "gr" : "he");
  return { strongs: key, lang, language: langName(lang), entry: entry || null, senses, count, glosses, books, verses: occ.verses, verses_total: occ.total, credit: ORIGINALS_CREDIT };
}
// Verses holding words that satisfy a condition on original_words, in the
// order of the books, each with the KJV's text and the words in question.
function occurrences(cond, cp, limit) {
  const rs = rows(`SELECT w.book, w.chapter, w.verse, w.seq, w.lang, w.word, w.translit, w.gloss, w.strongs, w.morph, w.flags, w.tags,
                          d.id AS doc_id, d.uri, d.title, d.sort_key, d.volume, d.book_slug, d.book_name, p.pid, p.text
                     FROM original_words w
                     LEFT JOIN documents d ON d.book_slug = w.book AND d.chapter = CAST(w.chapter AS TEXT)
                     LEFT JOIN paragraphs p ON p.rowid BETWEEN d.par_first AND d.par_last AND p.verse = w.verse AND p.kind = 'verse'
                    WHERE ${cond} ORDER BY d.sort_key, w.chapter, w.verse, w.seq`, cp);
  const verses = [];
  const byKey = new Map();
  for (const r of rs) {
    const k = `${r.book}/${r.chapter}/${r.verse}`;
    let v = byKey.get(k);
    if (!v) {
      if (verses.length >= limit) { byKey.set(k, { skip: true }); continue; }
      v = { ...verseHit(r), words: [] };
      byKey.set(k, v); verses.push(v);
    }
    if (!v.skip) v.words.push(wordOut(r));
  }
  return { verses, total: byKey.size };
}
function verseHit(r) {
  const b = S.book(r.book);
  const cite = b ? (r.verse ? S.citation(b, r.chapter, r.verse) : `${S.citation(b, r.chapter)} (title)`) : `${r.book} ${r.chapter}:${r.verse}`;
  const lang = r.lang || langOf(r.book);
  return { doc_id: r.doc_id ?? null, uri: r.uri || null, pid: r.pid || null, kind: "verse", book: r.book, chapter: r.chapter, verse: r.verse, lang,
           title: r.title || cite, collection: "scriptures", book_slug: r.book, book_name: r.book_name || (b ? b.name : r.book), volume: r.volume || (b ? b.volume_name : null),
           label: r.volume || (b ? b.volume_name : langName(lang)), citation: cite, text: r.text || "" };
}

// An English word typed as a search ("faith", "covenant", "eternal life"): the Hebrew and Greek
// words behind it. Every word of the text carries the glossers' English for it, so the words
// most often glossed "faith" (or "faithful", "faithfulness": the word with an ordinary ending)
// are counted by their dictionary word, and the three commonest in each language returned.
// Nothing for a reference, a Strong's number, a phrase of three words, or the little words.
const BEHIND_STOP = new Set(("the and that with for from unto into upon they them their theirs his her hers him she you your yours thou thee thy thine who whom whose which what " +
  "this these those there then than but not nor all any one two are was were been being have has had hath will shall may might can could would should did does doth done " +
  "when where also out over under before after because about through against among between let say said saith came come went shall behold yea nay thus therefore wherefore").split(" "));
const behindCache = new Map();
function originalsFor(word) {
  const out = { query: String(word || "").trim(), words: [] };
  if (!haveOriginals()) return out;
  const q = out.query.toLowerCase();
  if (!q || /[^a-z'\s-]/.test(q)) return out;
  const tokens = q.split(/[\s-]+/).map((t) => t.replace(/'s$/, "").replace(/'/g, "")).filter(Boolean);
  const content = [...new Set(tokens.filter((t) => t.length >= 3 && !BEHIND_STOP.has(t)))];
  if (!content.length || content.length > 2 || tokens.length > 3) return out;
  for (const w of content) {
    // a common word ("god", "son") is in thousands of verses and takes a second: asked once per library
    const key = `${libraryGen}:${w}`;
    if (behindCache.has(key)) { if (behindCache.get(key).length) out.words.push({ word: w, lemmas: behindCache.get(key) }); continue; }
    const forms = new Set([w, ...["s", "es", "'s", "d", "ed", "ing", "ful", "fully", "fulness", "ness", "ly"].map((end) => w + end)]);
    if (w.endsWith("e")) forms.add(w.slice(0, -1) + "ing");
    if (w.endsWith("y")) for (const end of ["ies", "ied", "iful", "ifully"]) forms.add(w.slice(0, -1) + end);
    const by = new Map();
    // the verses whose glosses hold the word come from the index, so only their words are read:
    // a scan of every word's gloss takes two seconds, this a few hundredths
    const stem = /[ey]$/.test(w) ? w.slice(0, -1) : w;
    const found = rows(`SELECT w.lang AS lang, substr(COALESCE(NULLIF(w.root, ''), w.strongs), 1, 5) AS base, lower(w.gloss) AS g, COUNT(*) AS n
                          FROM original_verse_refs r JOIN original_words w ON w.book = r.book AND w.chapter = r.chapter AND w.verse = r.verse
                         WHERE r.id IN (SELECT rowid FROM original_verses WHERE original_verses MATCH ?) AND w.gloss LIKE ?
                         GROUP BY w.lang, base, g`, [`glosses : ${stem}*`, `%${stem}%`]);
    for (const r of found) {
      if (!/^[GH]\d{4}$/.test(r.base || "")) continue;
      if (!String(r.g || "").replace(/[^a-z'\s-]/g, " ").split(/[\s-]+/).some((t) => forms.has(t))) continue;
      const have = by.get(r.base);
      if (have) have.n += r.n; else by.set(r.base, { strongs: r.base, lang: r.lang, n: r.n });
    }
    const lemmas = [];
    for (const lang of ["gr", "he"]) {
      const top = [...by.values()].filter((x) => x.lang === lang).sort((a, b) => b.n - a.n || (a.strongs < b.strongs ? -1 : 1));
      let taken = 0;
      for (const [i, x] of top.entries()) {
        if (taken >= 3) break;
        if (i > 0 && x.n < 2) break; // a word glossed so once is a chance, unless it is all there is
        const lex = row("SELECT * FROM original_lexicon WHERE strongs=?", [x.strongs]) || row("SELECT * FROM original_lexicon WHERE base=? ORDER BY strongs LIMIT 1", [x.strongs]);
        if (!lex) continue;
        const occurrences = lex.occurrences ?? (value("SELECT COUNT(*) FROM original_words WHERE strongs >= ? AND strongs < ?", [x.strongs, x.strongs + "~"]) || 0);
        // the article is glossed "the son" ten times in twenty thousand: a word that almost never
        // means this is not the word behind it
        if (i > 0 && occurrences && x.n / occurrences < 0.02) continue;
        lemmas.push({ strongs: x.strongs, lang, language: langName(lang), lemma: lex.lemma, translit: lex.translit, name: lex.ascii || asciiTranslit(lex.translit), gloss: lex.gloss, n: x.n, occurrences });
        taken++;
      }
    }
    if (behindCache.size > 200) behindCache.clear();
    behindCache.set(key, lemmas);
    if (lemmas.length) out.words.push({ word: w, lemmas });
  }
  return out;
}

// What a grammar code means, part by part ("HR/Ncfsa" is a preposition and a noun).
function morphCodes(code) {
  if (!haveOriginals() || !code) return [];
  const parts = String(code).split("/");
  const lang = /^[HA]/.test(parts[0]) && !parts[0].includes("-") ? parts[0][0] : null;
  const out = [];
  for (const [i, raw] of parts.entries()) {
    const c = lang && i > 0 ? lang + raw : raw;
    const r = row("SELECT code, parse, short, meaning, example FROM original_morph WHERE code=?", [c]);
    out.push(r || { code: c, parse: "", short: c, meaning: "", example: "" });
  }
  return out;
}

// Search the original texts: Hebrew or Greek letters (with or without points
// and accents), a Strong's number, or a transliteration ("translit: chesed").
function originalSearch({ q, limit = 40, offset = 0, scope = null, kind = null, within = null }) {
  const out = { query: q, hits: [], total: 0, documents: [], jump: null, titles: [], original: null };
  if (!haveOriginals()) return out;
  const t = String(q || "").trim();
  kind = kind || originalKind(t);
  if (!kind) return out;
  let cond = null, cp = [], lang = null, info = { kind };
  if (kind === "strongs") {
    const key = normStrongs(t);
    const exact = /[A-Z]$/.test(key);
    cond = exact ? "w.strongs = ?" : "w.strongs >= ? AND w.strongs < ?";
    cp = exact ? [key] : [key, key + "~"];
    lang = key[0] === "G" ? "gr" : "he";
    const lex = row("SELECT strongs, base, lemma, translit, gloss, type FROM original_lexicon WHERE strongs=?", [key]) || row("SELECT strongs, base, lemma, translit, gloss, type FROM original_lexicon WHERE base=? ORDER BY strongs LIMIT 1", [key.slice(0, 5)]);
    info = { kind, strongs: key, lang, lexicon: lex };
  } else {
    let column, tokens;
    if (kind === "translit") { column = "translit"; tokens = t.replace(/^translit(?:eration)?\s*:/i, "").split(/\s+/).map(asciiTranslit).filter(Boolean); }
    else { lang = kind === "hebrew" ? "he" : "gr"; column = "plain"; tokens = plainText(t, lang).split(/\s+/).filter(Boolean); }
    if (!tokens.length) return out;
    const match = `${column} : (${tokens.map((x) => `"${x.replace(/"/g, "")}"`).join(" ")})`;
    info = { kind, lang, tokens, match };
    // the verses the index finds, then every word of each (the ones carrying the query are kept)
    cond = "w.id IN (SELECT w2.id FROM original_verses v JOIN original_verse_refs r ON r.id = v.rowid JOIN original_words w2 ON w2.book = r.book AND w2.chapter = r.chapter AND w2.verse = r.verse WHERE original_verses MATCH ?)";
    cp = [match];
    const wanted = new Set(tokens);
    let occ;
    try { occ = occurrences(cond, cp, 100000); } catch (err) { out.error = `could not run that query (${err.message})`; return out; }
    for (const v of occ.verses) {
      v.words = v.words.filter((w) => kind === "translit" ? wanted.has(asciiTranslit(w.translit)) : plainText(w.word, v.lang).split(/\s+/).some((x) => wanted.has(x)));
    }
    if (!info.lang && occ.verses.length) info.lang = occ.verses[0].lang;
    return finishOriginal(out, occ, info, limit, offset, scope, within);
  }
  const occ = occurrences(cond, cp, 100000);
  return finishOriginal(out, occ, info, limit, offset, scope, within);
}
function finishOriginal(out, occ, info, limit, offset, scope, within) {
  let verses = occ.verses;
  if (scope && VOLUMES[scope]) verses = verses.filter((v) => v.volume === VOLUMES[scope]);
  if (within && within.book) verses = verses.filter((v) => (v.book_slug || v.book) === within.book);
  out.total = verses.length;
  out.original = { ...info, total: verses.length, language: langName(info.lang || (verses[0] && verses[0].lang) || "he") };
  // The word behind the hits (the commonest Strong's number among them), so
  // the results can offer every form of it and its lexicon entry.
  if (!out.original.lexicon) {
    const tally = new Map();
    for (const v of verses.slice(0, 200)) for (const w of v.words) if (w.strongs) tally.set(w.strongs, (tally.get(w.strongs) || 0) + 1);
    const top = [...tally.entries()].sort((a, b) => b[1] - a[1])[0];
    if (top) {
      const key = top[0];
      out.original.strongs = key;
      out.original.lexicon = row("SELECT strongs, base, lemma, translit, gloss, type FROM original_lexicon WHERE strongs=?", [key]) || row("SELECT strongs, base, lemma, translit, gloss, type FROM original_lexicon WHERE base=? ORDER BY strongs LIMIT 1", [key.slice(0, 5)]);
      out.original.all_forms = value("SELECT COUNT(DISTINCT book || '/' || chapter || '/' || verse) FROM original_words WHERE strongs >= ? AND strongs < ?", [key.slice(0, 5), key.slice(0, 5) + "~"]) || 0;
    }
  }
  for (const v of verses.slice(offset, offset + limit)) {
    const shown = v.words.length ? v.words : [];
    const lead = shown.map((w) => `<span class="ow-inline" lang="${v.lang === "he" ? "he" : "el"}">${esc(w.word)}</span> <i>${esc(w.translit || "")}</i>${w.gloss ? `, ${esc(w.gloss.replace(/[<>\[\]]/g, ""))}` : ""}`).join("; ");
    out.hits.push({ ...v, paragraph_id: null, snippet: `${lead ? `<span class="ow-lead">${lead}</span> ` : ""}${esc(v.text)}` });
  }
  return out;
}
// "chesed" or "agape" typed into an ordinary search: the lexicon entry it
// transliterates, so the results can offer the original word.
let translitMap = null, lexiconAscii = null;
function lexiconHasAscii() {
  // both columns, or neither is used: a library can carry the typed form without the counts
  if (lexiconAscii === null) { try { lexiconAscii = value("SELECT COUNT(*) FROM pragma_table_info('original_lexicon') WHERE name IN ('ascii', 'occurrences')") === 2; } catch (_) { lexiconAscii = false; } }
  return lexiconAscii;
}
function transliterationHint(q) {
  if (!haveOriginals() || /\d|["':]/.test(String(q || ""))) return null;
  const words = String(q || "").toLowerCase().replace(/[^a-z\s]/g, " ").split(/\s+/).filter((w) => w.length >= 3);
  if (words.length !== 1) return null;
  const w = words[0];
  const forms = [...new Set([w, w.replace(/^h/, "ch"), w.replace(/^ch/, "h"), w.replace(/k/g, "q"), w.replace(/ts/g, "tz")])];
  if (lexiconHasAscii()) {
    // the library carries the typed form and how common each word is: one indexed lookup
    const r = row(`SELECT strongs, base, lang, lemma, translit, gloss, occurrences FROM original_lexicon WHERE strongs = base AND ascii IN (${forms.map(() => "?").join(",")}) AND occurrences > 0 ORDER BY occurrences DESC LIMIT 1`, forms);
    return r ? { strongs: r.base, lang: r.lang, language: langName(r.lang), lemma: r.lemma, translit: r.translit, gloss: r.gloss, count: r.occurrences } : null;
  }
  if (!translitMap) {
    // an older library file: every lexicon entry under its ASCII transliteration, read once;
    // which of several sharing one is meant is decided below, by how often each occurs
    translitMap = new Map();
    try {
      for (const r of rows("SELECT strongs, base, lang, lemma, translit, gloss FROM original_lexicon WHERE strongs = base AND translit != ''")) {
        const k = asciiTranslit(r.translit);
        if (!k || k.length < 3) continue;
        const list = translitMap.get(k);
        if (list) list.push(r); else translitMap.set(k, [r]);
      }
    } catch (_) { translitMap = new Map(); }
  }
  const list = forms.map((f) => translitMap.get(f)).find(Boolean);
  if (!list) return null;
  // the commonest word wins a transliteration several share ("hesed" is the covenant word, not the rare name)
  let best = null, count = 0;
  for (const r of list.slice(0, 12)) {
    const n = value("SELECT COUNT(*) FROM original_words WHERE strongs >= ? AND strongs < ?", [r.base, r.base + "~"]) || 0;
    if (n > count) { best = r; count = n; }
  }
  if (!best) return null;
  const r = best;
  return { strongs: r.base, lang: r.lang, language: langName(r.lang), lemma: r.lemma, translit: r.translit, gloss: r.gloss, count };
}

// --------------------------------------------------------------- semantic ----
// The paragraphs' vectors (their sign bits) and the model that embeds a query.
let bitIndex = null, bitIndexTried = false, docOfIndex = null, scopeMasks = new Map();
let docOfRow = null; // paragraph rowid -> document id for every paragraph, left by the index build; the concordance groups by it
const queryVectors = new Map();
function embeddingsInfo() { try { return metaValue("embeddings"); } catch (_) { return null; } }
function haveVectors() {
  try { return !!value("SELECT 1 FROM sqlite_master WHERE name='vecbits'") && !!embeddingsInfo(); } catch (_) { return false; }
}
function semanticStatus() {
  const info = db ? embeddingsInfo() : null;
  if (!Sem) return { available: false, ready: false, loaded: false, count: 0, model: null, failed: "the search module did not load" };
  const failed = semFailed();
  return { available: !!db && haveVectors() && !!info && info.model === Sem.MODEL.name, ready: semReady(), loaded: !!bitIndex, count: info ? info.count : 0, model: info ? info.model : null, failed: failed ? String(failed.message || failed) : null, worker: !!modelPort, index: indexMade ? { ...indexMade } : null };
}
async function loadSemantic(base, progress) {
  if (!Sem || !haveVectors()) return semanticStatus();
  // the model and the index load side by side: the index here, the model in its worker
  await Promise.all([loadModel(base, (p) => progress && progress({ phase: "model", ...p })), buildSemanticIndex(progress)]);
  return semanticStatus();
}
// The index: every paragraph's sign bits. It is made once per library: built from the vectors
// table in slices with a breath between them (so a search typed while it builds is answered
// between slices instead of waiting seconds for the whole table), then written to a file
// beside the library. Every later launch reads that file whole, which takes a fraction of the
// time and none of the stepping; a library that has changed (an update, a new download) has
// another version, so its file is not found and the index is built and written again.
let building = null, libraryGen = 0; // libraryGen moves on whenever the library's contents change
let indexMade = null; // { from: "file" | "library", ms, saved }: how this session came by the index
function buildSemanticIndex(progress) {
  if (bitIndex) return Promise.resolve(bitIndex);
  if (building) return building;
  if (bitIndexTried || !Sem || !haveVectors()) return Promise.resolve(null);
  bitIndexTried = true;
  const gen = libraryGen;
  building = (async () => {
    const breathe = async () => { await new Promise((r) => setTimeout(r, 0)); if (gen !== libraryGen) throw new Error("the library changed while the index was being built"); };
    try {
      const t0 = performance.now();
      const info = embeddingsInfo();
      const dims = info.dims || Sem.MODEL.dims, bytes = dims >> 3;
      // the kept file, when it was made from this library and this model and still fits them
      const name = keptName("meaning"), key = `${current && current.version}|${info.model}|${dims}`;
      const kept = name ? Sem.unpackIndex(await readKept(name), key) : null;
      if (gen !== libraryGen || !db) return null;
      if (kept && kept.ids[kept.ids.length - 1] === value("SELECT MAX(paragraph_id) FROM vecbits") && kept.rowDocs.length === (value("SELECT MAX(rowid) FROM paragraphs") || 0) + 1) {
        docOfIndex = kept.docs; docOfRow = kept.rowDocs;
        bitIndex = new Sem.BitIndex(kept.ids, kept.bits, kept.dims);
        indexMade = { from: "file", ms: Math.round(performance.now() - t0), saved: true };
        return bitIndex;
      }
      const n = value("SELECT COUNT(*) FROM vecbits") || 0;
      if (!n) return null;
      const ids = new Int32Array(n), bits = new Uint8Array(n * bytes);
      const SLICE = 6000;
      let i = 0, after = -1;
      while (i < n) {
        if (!db) return null;
        const st = db.prepare("SELECT paragraph_id, bits FROM vecbits WHERE paragraph_id > ? ORDER BY paragraph_id LIMIT ?");
        let got = 0;
        try {
          st.bind([after, SLICE]);
          while (st.step() && i < n) {
            const id = st.get(0);
            ids[i] = id; after = id;
            const b = st.get(1);
            if (b && b.length === bytes) bits.set(b, i * bytes);
            i++; got++;
          }
        } finally { st.finalize(); }
        if (!got) break;
        progress && progress({ phase: "index", loaded: i, total: n });
        await breathe();
      }
      // which document each entry belongs to, for searching one shelf (also in slices)
      const maxId = value("SELECT MAX(rowid) FROM paragraphs") || 0;
      const docByRow = new Int32Array(maxId + 1);
      let row0 = 0;
      for (;;) {
        if (!db) return null;
        const st2 = db.prepare("SELECT rowid, document_id FROM paragraphs WHERE rowid > ? ORDER BY rowid LIMIT ?");
        let got = 0;
        try { st2.bind([row0, 15000]); while (st2.step()) { const r = st2.get(0); docByRow[r] = st2.get(1); row0 = r; got++; } } finally { st2.finalize(); }
        if (!got) break;
        await breathe();
      }
      const docs = new Int32Array(i);
      for (let k = 0; k < i; k++) docs[k] = ids[k] <= maxId ? docByRow[ids[k]] : 0;
      if (!db || gen !== libraryGen) return null;
      docOfIndex = docs;
      docOfRow = docByRow;
      bitIndex = new Sem.BitIndex(ids.subarray(0, i), bits.subarray(0, i * bytes), dims);
      const made = indexMade = { from: "library", ms: Math.round(performance.now() - t0), saved: false };
      // kept for the next launch, without holding this one up; the files of older libraries go
      if (name) {
        const { parts } = Sem.packIndex({ key, dims, ids: bitIndex.ids, docs, rowDocs: docByRow, bits: bitIndex.bits });
        writeKept(name, parts, () => gen === libraryGen).then(() => { made.saved = true; return sweepKept("meaning", name); }).catch((err) => console.warn("meaning index not kept:", err?.message));
      }
      return bitIndex;
    } catch (err) {
      console.warn("meaning index not built:", err?.message);
      return null;
    } finally { if (gen === libraryGen) building = null; }
  })();
  return building;
}
// The index when it is ready; nothing is built here, so a search never pays for it.
function semanticIndex() { return bitIndex; }
function scopeMask(cq) {
  if (!cq.collections.length || !bitIndex) return null;
  const key = cq.collections.slice().sort().join(",");
  if (scopeMasks.has(key)) return scopeMasks.get(key);
  const allowed = new Set(rows(`SELECT d.id FROM documents d JOIN collections c ON c.id = d.collection_id WHERE c.slug IN (${cq.collections.map(() => "?").join(",")})`, cq.collections).map((r) => r.id));
  const mask = new Uint8Array(bitIndex.size);
  for (let k = 0; k < mask.length; k++) mask[k] = allowed.has(docOfIndex[k]) ? 1 : 0;
  scopeMasks.set(key, mask);
  return mask;
}
async function embedQuery(text) {
  const key = text.trim().toLowerCase();
  if (queryVectors.has(key)) return queryVectors.get(key);
  const v = await embedText(text);
  if (queryVectors.size > 200) queryVectors.clear();
  queryVectors.set(key, v);
  return v;
}
// The k paragraphs nearest the query in meaning, as rows like the word search's, in order.
async function semanticCandidates(text, cq, k) {
  const idx = semanticIndex();
  if (!idx) return null;
  const qv = await embedQuery(text);
  const mask = scopeMask(cq);
  const top = idx.topK(qv, k, mask ? (i) => mask[i] === 1 : null);
  if (!top.length) return [];
  const ids = top.map((t) => t.id);
  const { where, params } = whereParts(cq);
  const rs = rows(`SELECT ${PASSAGE_COLS}${PASSAGE_FROM} WHERE p.rowid IN (${ids.map(() => "?").join(",")})${where.length ? " AND " + where.join(" AND ") : ""}`, [...ids, ...params]);
  const order = new Map(ids.map((id, i) => [id, i]));
  rs.sort((a, b) => order.get(a.paragraph_id) - order.get(b.paragraph_id));
  return rs;
}
