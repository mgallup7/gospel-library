// The places he keeps: up to ten boxes at the top of the library, each one a page he chose to
// keep there (Keep in the page's bar). Apart from the app so the rules can be tested in node and
// so two devices that trade their places agree on what each ends up holding.
//
// A place: { id, uri, doc_id, title, where, pid, verse, book, name, order, created, updated }.
//   uri       the page's address, which outlasts a rebuild of the library (doc_id may not)
//   book      what "the same book" means for following: a scripture book's slug, else the book's address
//   name      his own name for the box, or "" for the page's title
//   order     lower first; Move to first takes one below the lowest
// A removed place leaves { id, deleted: true, updated }, so the removal reaches the other devices.
// Between two records with one id the later change wins (as for marks).
//
// A box moves along as he reads from it (his choice, 21 Dec 2026): opened from its box, the box
// follows the page and the verse while he stays in that book or turns the chapter; a page reached
// any other way never moves a box.

export const MAX = 10;
export const TOMB_MS = 180 * 24 * 60 * 60 * 1000;

const str = (v, max) => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v)).slice(0, max);
const num = (v) => (Number.isFinite(v) ? v : null);
const when = (v) => (Number.isFinite(v) && v > 0 ? v : 0);
const ID = /^[A-Za-z0-9_-]{1,40}$/;

export function clean(p) {
  if (!p || typeof p !== "object" || typeof p.id !== "string" || !ID.test(p.id)) return null;
  if (p.deleted === true) return { id: p.id, deleted: true, updated: when(p.updated) };
  if (typeof p.uri !== "string" || !p.uri || p.uri.length > 400) return null;
  return {
    id: p.id, uri: p.uri, doc_id: num(p.doc_id), title: str(p.title, 200), where: str(p.where, 200),
    pid: typeof p.pid === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(p.pid) ? p.pid : null, verse: num(p.verse),
    book: str(p.book, 400), name: str(p.name, 60).trim(), order: Number.isFinite(p.order) ? p.order : 0,
    created: when(p.created), updated: when(p.updated),
  };
}

const canon = (r) => JSON.stringify(Object.keys(r).sort().map((k) => [k, r[k]]));
function wins(a, b) {
  if (!b) return true;
  const ua = a.updated || 0, ub = b.updated || 0;
  if (ua !== ub) return ua > ub;
  if (!!a.deleted !== !!b.deleted) return !!a.deleted;
  return canon(a) > canon(b);
}
// a time later than now and than the record it changes (another device's clock may run ahead)
const stamp = (old, now) => Math.max(now, ((old && old.updated) || 0) + 1);

/** Every record, cleaned, one per id: the later of each. Old tombstones dropped. */
export function merge(mine, theirs, now = Date.now()) {
  const by = new Map();
  for (const raw of [...(Array.isArray(mine) ? mine : []), ...(Array.isArray(theirs) ? theirs : [])]) {
    const r = clean(raw);
    if (!r || (r.deleted && r.updated < now - TOMB_MS)) continue;
    if (wins(r, by.get(r.id))) by.set(r.id, r);
  }
  return [...by.values()];
}

/** The boxes as he sees them: kept ones, first to last. */
export function live(list) {
  return (Array.isArray(list) ? list : []).filter((p) => p && !p.deleted).sort((a, b) => (a.order - b.order) || (a.created - b.created) || (a.id < b.id ? -1 : 1));
}

export const find = (list, uri) => live(list).find((p) => p.uri === uri) || null;

const newId = () => `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
const fields = (at) => ({ uri: at.uri, doc_id: num(at.doc_id), title: str(at.title, 200), where: str(at.where, 200), pid: at.pid || null, verse: num(at.verse), book: str(at.book, 400) });

/**
 * Keep a page in a box. at: { uri, doc_id, title, where, pid, verse, book }. A page already kept
 * has its box set to this verse. With every box full, nothing is kept and full is true, unless
 * replace names the box to give up. Returns { list, place, full, again }.
 */
export function keep(list, at, { now = Date.now(), replace = null, id = newId() } = {}) {
  const all = merge(list, []);
  const had = find(all, at.uri);
  if (had) return { list: put(all, { ...had, ...fields(at), updated: stamp(had, now) }), place: { ...had, ...fields(at) }, full: false, again: true };
  const boxes = live(all);
  let out = all;
  let order = boxes.length ? boxes[boxes.length - 1].order + 1 : 0;
  if (boxes.length >= MAX) {
    const gone = replace && boxes.find((p) => p.id === replace);
    if (!gone) return { list: all, place: null, full: true, again: false };
    order = gone.order; // the new page takes the box it replaces, where it stood
    out = put(out, { id: gone.id, deleted: true, updated: stamp(gone, now) });
  }
  const place = { id, ...fields(at), name: "", order, created: now, updated: now };
  return { list: put(out, place), place, full: false, again: false };
}

function put(list, rec) { return [...list.filter((p) => p.id !== rec.id), clean(rec)].filter(Boolean); }

export function remove(list, id, now = Date.now()) {
  const p = merge(list, []).find((x) => x.id === id && !x.deleted);
  return p ? put(list, { id, deleted: true, updated: stamp(p, now) }) : list;
}
export function rename(list, id, name, now = Date.now()) {
  const p = live(list).find((x) => x.id === id);
  return p ? put(list, { ...p, name: str(name, 60).trim(), updated: stamp(p, now) }) : list;
}
export function moveFirst(list, id, now = Date.now()) {
  const boxes = live(list), p = boxes.find((x) => x.id === id);
  if (!p || boxes[0].id === id) return list;
  return put(list, { ...p, order: boxes[0].order - 1, updated: stamp(p, now) });
}

/**
 * The box he is reading from follows him. at: the page and verse open now; stepped: true when
 * he turned the chapter (that may cross into the next book). Returns { list, moved, stop }:
 * moved is "page" when the box now holds another page, "verse" when only the verse changed;
 * stop is true when he has gone to another book, and the box stays where he left it.
 */
export function follow(list, id, at, { stepped = false, now = Date.now() } = {}) {
  const p = id ? live(list).find((x) => x.id === id) : null;
  if (!p) return { list, moved: null, stop: !!id };
  const same = p.uri === at.uri;
  if (!same && !stepped && (!p.book || p.book !== at.book)) return { list, moved: null, stop: true };
  if (same && (p.pid || null) === (at.pid || null)) return { list, moved: null, stop: false };
  // another page kept in a box of its own: this box stays, and that one is his now
  const other = !same && find(list, at.uri);
  if (other) return { list, moved: null, stop: true };
  const next = { ...p, ...fields(at), updated: stamp(p, now) };
  return { list: put(list, next), moved: same ? "verse" : "page", stop: false };
}

/** Undo: the boxes as they were before, restamped so the undo outlasts the change on every device. */
export function restore(before, after, now = Date.now()) {
  const was = new Map(merge(before, [], now).map((p) => [p.id, p]));
  let out = merge(after, [], now);
  for (const p of out) {
    const old = was.get(p.id);
    if (!old && !p.deleted) out = put(out, { id: p.id, deleted: true, updated: stamp(p, now) });
    else if (old && canon(old) !== canon(p)) out = put(out, { ...old, updated: stamp(p, now) });
  }
  return out;
}
