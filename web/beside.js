// A second page beside the one being read, on an iPad: "Open beside" in the passage sheet puts
// that chapter in a pane of its own to the right of the reader (under it in portrait), with a
// divider to drag between them. The pane is a reading copy: it shows the page and the reader's
// highlights and notes, and marks nothing itself; Swap brings its page to the reader in one tap.
// "Split" in the reader's bar opens the pane with a picker in place of a page: a reference or
// words, the places read lately, and the shelves.
//
// This file keeps to itself on purpose. The reader (openDoc, renderDoc, placePanes) knows nothing
// of it: the pane is a section made on demand at the end of <main>, laid out by one body class
// (app.css, "the second pane"), and it is outside the app's history. app.js gives it three
// things: the button in the passage sheet, a call once the library is open (the saved pair comes
// back), and its sanitizer. The Split button is put in the reader's bar from here, by watching
// the reader for a new bar, so the reader's own code has no line for it. Only flexbox, pointer events, matchMedia and storage are used.
import { chapterOf } from "./lib/cite.js";
import { wordSpans, locate, paint, unitText, wrapWords, unwrapPhrases } from "./lib/phrase.js";

(() => {
  "use strict";
  const GL = window.GL;
  if (!GL) return;
  const { el, api } = GL;

  const UNIT_SEL = "p.verse, .body-block p[id], .body-block li[id]"; // as the reader has it
  const SITE = "https://www.churchofjesuschrist.org/";
  const STOPS = [[1 / 3, "One third"], [1 / 2, "Half"], [2 / 3, "Two thirds"]];
  const CLOSE_PX = 80;  // the divider let go this near the pane's own edge closes the pane
  const I = {
    split: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="5" width="17" height="14" rx="2.4"/><path d="M12 5v14"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/></svg>',
    swap: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h14M14 4l4 4-4 4"/><path d="M20 16H6M10 12l-4 4 4 4"/></svg>',
    prev: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>',
    down: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>',
    out: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="5" width="17" height="14" rx="2.4"/><path d="M15 12H7.5M10.5 9l-3 3 3 3"/></svg>',
    find: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>',
    next: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18l6-6-6-6"/></svg>',
    note: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 4h16v12H8l-4 4z"/><path d="M8 9h8M8 12h5"/></svg>',
  };

  const wide = () => GL.wide;
  const stacked = () => window.matchMedia("(orientation: portrait)").matches; // top and bottom, where side by side would be two thin columns
  const main = document.querySelector("main");
  const mainPane = () => [document.querySelector("#reader"), document.querySelector("#panel"), document.querySelector("#list")].find((n) => n && !n.hidden && n.offsetParent !== null) || null;
  const nameOf = (doc) => (doc.collection === "scriptures" && doc.citation ? chapterOf(doc.citation) : doc.title) || "This page";

  // ---- what is open ----------------------------------------------------------
  let pane = null, bar = null, hint = null, under = null, scroller = null, divider = null, track = null, menu = null;
  let cur = null;       // { doc, body } of the page in the pane
  let ratio = 0.5;      // the reader's share of the width (the height in portrait)
  let trail = [];       // where the pane was before a link or a jump: { id, pid, off }
  let stepping = false; // the last move was an arrow: a run of chapters is one step back
  let seq = 0, paintSeq = 0;
  let listKey = null;   // which list the hidden column holds; when it changes the pane gives way
  let pick = null;      // the picker's own element, made once
  let picking = false;  // the picker is up: in place of a page, or over the one that is there
  let level = [];       // how far into the shelves the picker has gone
  let pickSeq = 0;
  let origOn = false;   // the Hebrew or Greek tiles show under this pane's Bible chapters
  const up = () => !!(cur || picking); // the pane is in the layout

  const saved = () => GL.store.get("beside");
  let saveTimer = null;
  function save() {
    clearTimeout(saveTimer);
    if (!cur) return;
    const at = topUnit(scroller, cur.body, 0);
    GL.store.set("beside", { id: cur.doc.id, url: cur.doc.source_url || null, title: nameOf(cur.doc), pid: at ? at.pid : null, off: at ? at.off : 0, ratio, orig: origOn });
  }
  const saveSoon = () => { clearTimeout(saveTimer); saveTimer = setTimeout(save, 300); };

  // The paragraph at the top of a scroller, and how far its top is from the scroller's (under
  // any bar that sticks there): a place that holds when the pane changes width.
  function topUnit(sc, body, under) {
    if (!sc || !body) return null;
    const top = sc.getBoundingClientRect().top + under;
    for (const u of body.querySelectorAll(UNIT_SEL)) {
      const r = u.getBoundingClientRect();
      if (r.bottom > top + 1) return u.id ? { pid: u.id, off: Math.round(r.top - top) } : null;
    }
    return null;
  }

  // ---- this side's own text size ---------------------------------------------------
  // A pinch on this side, or the two rows in its menu, size this side alone (a dictionary entry
  // can sit small beside the chapter it explains). Left alone it follows the main page's size.
  const SIZES = [15, 16, 17, 18, 19, 21, 23, 26, 30, 34];
  const rootSize = () => parseInt(getComputedStyle(document.documentElement).getPropertyValue("--reading-size")) || 17;
  let ownSize = Number(GL.store.get("besideSize")) || null;
  function applySize() {
    if (!pane) return;
    if (ownSize && ownSize !== rootSize()) pane.style.setProperty("--reading-size", ownSize + "px"); else pane.style.removeProperty("--reading-size");
  }
  function resizeHere(delta) {
    if (!pane) return;
    const at = cur ? topUnit(scroller, cur.body, 0) : null;
    if (delta === 0) ownSize = null;
    else {
      const now = ownSize || rootSize();
      let i = SIZES.indexOf(now);
      if (i < 0) i = SIZES.findIndex((x) => x >= now);
      ownSize = SIZES[Math.max(0, Math.min(SIZES.length - 1, i + delta))];
      if (ownSize === rootSize()) ownSize = null;
    }
    GL.store.set("besideSize", ownSize);
    applySize();
    if (at) place(at.pid, at.off);
    GL.say?.(ownSize ? `This side: text size ${ownSize}` : "This side follows the main page's text size");
  }

  // ---- two parallel texts move together ------------------------------------------
  // When the two sides hold the same chapter (English beside its Greek or Hebrew) or a pair the
  // library knows to be parallel (Isaiah 53 and Mosiah 14), scrolling one moves the other so the
  // same verse sits at the same height, as a parallel Bible's columns do. It is on for those
  // pairs, one tap turns it off, and it is never offered for anything else.
  let linkOn = true, driven = null, drivenAt = 0, linkRaf = 0;
  function parallel() {
    const r = GL.reading;
    if (!cur || !r || !r.open || !r.doc) return false;
    const a = r.doc, b = cur.doc;
    return a.id === b.id || (a.twins || []).some((t) => t.doc_id === b.id) || (b.twins || []).some((t) => t.doc_id === a.id);
  }
  function follow(fromSc, fromBody, fromUnder, toSc, toBody, toUnder) {
    const edge = fromSc.getBoundingClientRect().top + fromUnder;
    let u = null;
    for (const v of fromBody.querySelectorAll("p.verse[id]")) { if (v.getBoundingClientRect().bottom > edge + 1) { u = v; break; } }
    if (!u) return;
    const t = toBody.querySelector(`#${CSS.escape(u.id)}`);
    if (!t) return;
    const r = u.getBoundingClientRect(), tr = t.getBoundingClientRect();
    // above the edge by a share of its own height: the other side's verse is that share above too
    const want = r.top >= edge ? r.top - edge : -((edge - r.top) / Math.max(1, r.height)) * tr.height;
    const d = Math.round(tr.top - (toSc.getBoundingClientRect().top + toUnder) - want);
    if (!d) return;
    driven = toSc; drivenAt = performance.now();
    toSc.scrollTop += d;
  }
  function linkScroll(e) {
    if (!linkOn || !cur || !up() || !wide() || stacked()) return;
    const from = e.currentTarget;
    if (from === driven && performance.now() - drivenAt < 120) return; // the echo of our own move
    if (!parallel()) return;
    cancelAnimationFrame(linkRaf);
    linkRaf = requestAnimationFrame(() => {
      const reader = document.querySelector("#reader"), rb = reader && reader.querySelector(".doc");
      if (!reader || !rb || !cur) return;
      const under = reader.querySelector(":scope > .reader-bar")?.offsetHeight || 0;
      if (from === reader) follow(reader, rb, under, scroller, cur.body, 0);
      else follow(scroller, cur.body, 0, reader, rb, under);
    });
  }
  document.querySelector("#reader")?.addEventListener("scroll", linkScroll, { passive: true });
  const ICON_LINK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1.2 1.2"/><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2"/></svg>';

  // ---- the pane, made the first time it is asked for ---------------------------
  function build() {
    if (pane) return;
    bar = el("div", { class: "bs-bar" });
    hint = el("div", { class: "bs-select", hidden: true }); // this side's own bar for the verses tapped here
    scroller = el("div", { class: "bs-scroll" });
    under = el("div", { class: "bs-under" }, [scroller]); // the chapter list drops over the page from here
    pane = el("section", { id: "beside", class: "bs-pane", "aria-label": "The page beside" }, [bar, under, hint]);
    divider = el("div", { class: "bs-div" }, [el("span", { class: "bs-grip" }), el("span", { class: "bs-grab", role: "separator", tabindex: "0", "aria-label": "Divider between the two pages. Drag to resize, double-tap to even out." })]);
    track = el("div", { class: "bs-track", hidden: true });
    scroller.addEventListener("scroll", saveSoon, { passive: true });
    scroller.addEventListener("scroll", linkScroll, { passive: true });
    scroller.addEventListener("click", onBodyClick);
    // Left and Right with the focus in this pane turn its chapter, and never reach the reader's own keys
    pane.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && menu) { e.stopPropagation(); shutMenu(true); return; }
      if ((e.key !== "ArrowLeft" && e.key !== "ArrowRight") || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
      e.stopPropagation();
      if (e.target.closest(".bs-menu") || !cur) return;
      const to = e.key === "ArrowLeft" ? cur.doc.prev : cur.doc.next;
      if (to) { e.preventDefault(); step(to); }
    });
    wireDivider();
  }

  function drawBar() {
    if (!cur) {
      // no page yet: the picker is all there is, and the bar says what it is for
      bar.replaceChildren(el("div", { class: "bs-title bs-title-plain" }, [el("span", { text: "Open a second page" })]), el("div", { class: "bs-spacer" }),
        el("button", { type: "button", class: "bs-close", "aria-label": "Close the second pane", title: "Close this side", html: I.close, onclick: () => close() }));
      return;
    }
    const doc = cur.doc;
    const back = trail.length ? el("button", { type: "button", class: "bs-back", "aria-label": `Back to ${trail[trail.length - 1].title || "the page before"}`, title: "Back in this pane", html: I.prev, onclick: goBack }) : null;
    const title = el("button", { type: "button", class: "bs-title", "aria-haspopup": "true", "aria-expanded": "false", "aria-label": `${nameOf(doc)}. Choose another chapter or page for this side`, onclick: toggleMenu }, [el("span", { text: nameOf(doc) }), el("span", { class: "bs-caret", html: I.down })]);
    const arrow = (to, word, icon) => el("button", { type: "button", class: "bs-chap", disabled: !to, "aria-label": to ? `${word}: ${to.title}` : word, title: to ? to.title : word, html: icon, onclick: () => step(to) });
    bar.replaceChildren(...[
      back, title,
      doc.prev || doc.next ? el("span", { class: "bs-nav", role: "group", "aria-label": "Previous and next, this side" }, [arrow(doc.prev, "Previous", I.prev), arrow(doc.next, "Next", I.next)]) : null,
      el("div", { class: "bs-spacer" }),
      parallel() ? el("button", { type: "button", class: "bs-link", "aria-pressed": String(linkOn), title: "Move the two pages together", "aria-label": "Linked: the two pages scroll together, verse beside verse", html: ICON_LINK,
        onclick: (e) => { linkOn = !linkOn; e.currentTarget.setAttribute("aria-pressed", String(linkOn)); GL.say?.(linkOn ? "The two pages move together" : "The two pages move on their own"); if (linkOn) { const reader = document.querySelector("#reader"); follow(reader, reader.querySelector(".doc"), reader.querySelector(":scope > .reader-bar")?.offsetHeight || 0, scroller, cur.body, 0); } } }) : null,
      el("button", { type: "button", class: "bs-swap", title: "Swap the two pages", "aria-label": "Swap: bring this page to the reader", onclick: swap }, [el("span", { class: "g", html: I.swap }), el("span", { class: "w", text: "Swap" })]),
      el("button", { type: "button", class: "bs-close", "aria-label": `Close ${nameOf(doc)}`, title: "Close this side", html: I.close, onclick: () => close() }),
    ].filter(Boolean));
  }

  // ---- showing a page --------------------------------------------------------
  // how: "push" keeps the place left for this pane's Back, "step" is an arrow (a run of them is
  // one step back), "back" and "fresh" keep nothing.
  async function show(id, { pid = null, off = null, how = "fresh" } = {}) {
    build();
    const my = ++seq;
    shutMenu();
    const from = cur ? { id: cur.doc.id, title: nameOf(cur.doc), ...(topUnit(scroller, cur.body, 0) || { pid: null, off: 0 }) } : null;
    let doc = null;
    try { doc = await api("doc", { id }); } catch (_) { doc = null; }
    if (my !== seq) return false;
    if (!doc) {
      if (!up()) { unmount(); GL.store.set("beside", null); }
      GL.toast("That page is not in the library.");
      return false;
    }
    if (how === "push" && from) trail.push(from);
    else if (how === "step" && from && !stepping) trail.push(from);
    else if (how === "fresh") trail = [];
    stepping = how === "step";
    // the same cleaning the reader gives a page: nothing from the library is put in unsanitized
    const body = el("article", { class: "doc" }, [GL.sanitize(doc.body_html || "")]);
    cur = { doc, body };
    if (picking) shutPicker();
    remember(doc);
    drawBar();
    hint.hidden = true; hint.replaceChildren(); document.body.classList.remove("bs-sel-up");
    scroller.replaceChildren(body);
    scroller.scrollTop = 0;
    mount();
    place(pid, off);
    paintMarks();
    save();
    if (origOn) tilesIn(doc, body, pid, off);
    return true;
  }
  // The Hebrew or Greek under this pane's verses (original.js draws them; the reader's own
  // switch is left as it is). The tiles push the verses down, so the place is found again.
  const langOf = (doc) => (doc && window.Original && window.Original.tiles && window.Original.isBible(doc) ? (doc.volume === "Old Testament" ? "Hebrew" : "Greek") : null);
  async function tilesIn(doc, body, pid, off) {
    if (!langOf(doc)) return;
    try { await window.Original.tiles(doc, body); } catch (err) { window.GLLog?.note("beside.tiles", err); return; }
    if (cur && cur.body === body && pid) place(pid, off);
  }
  function setOrig(on) {
    origOn = on;
    if (!cur) return;
    const at = topUnit(scroller, cur.body, 0);
    if (on) tilesIn(cur.doc, cur.body, at ? at.pid : null, at ? at.off : null);
    else {
      cur.body.classList.remove("with-orig");
      for (const n of cur.body.querySelectorAll(".orig, .orig-credit")) n.remove();
      if (at) place(at.pid, at.off);
    }
    save();
  }
  // The verse asked for, a little under the bar (and marked, when it was named by a link); or
  // the saved place, to the pixel.
  function place(pid, off) {
    if (!cur || !pid) return;
    const body = cur.body;
    let target = body.querySelector(`#${CSS.escape(pid)}`);
    if (!target && /^p\d+$/.test(pid)) target = body.querySelector(`.verse:nth-of-type(${pid.slice(1)})`);
    if (!target) return;
    if (off === null) { for (const t of body.querySelectorAll(".is-target")) t.classList.remove("is-target"); target.classList.add("is-target"); }
    const first = body.querySelector(UNIT_SEL);
    if (off === null && target === first) return; // the first verse: the chapter from its heading
    scroller.scrollTop += target.getBoundingClientRect().top - scroller.getBoundingClientRect().top - (off === null ? 14 : off);
  }
  function step(to) { if (to) show(to.id, { how: "step" }); }
  function goBack() {
    const b = trail.pop();
    if (b) show(b.id, { pid: b.pid, off: b.off, how: "back" });
  }

  // ---- the reader's marks, read-only -------------------------------------------
  async function paintMarks() {
    if (!cur || !window.Marks || !cur.doc.uri) return;
    const { doc, body } = cur;
    const my = ++paintSeq;
    let marks = [], phrases = [];
    try {
      marks = await window.Marks.forDoc(doc.uri);
      phrases = window.Marks.phrases ? await window.Marks.phrases(doc.uri) : [];
    } catch (_) { return; }
    if (my !== paintSeq || !cur || cur.body !== body) return;
    const colors = (window.Marks.COLORS || []).map((c) => `hl-${c}`);
    for (const u of body.querySelectorAll(UNIT_SEL)) {
      u.classList.remove("hl", "noted", "note-range", "note-range-start", "note-range-end", ...colors);
      if (u.querySelector("mark.hlp")) { try { unwrapPhrases(u); } catch (_) {} }
    }
    for (const n of body.querySelectorAll(".note-mark")) n.remove();
    const units = [...body.querySelectorAll(UNIT_SEL)];
    for (const m of marks) {
      const unit = body.querySelector(`#${CSS.escape(m.pid)}`);
      if (!unit) continue;
      if (m.color) unit.classList.add("hl", `hl-${m.color}`);
      if (!m.note) continue;
      unit.classList.add("noted");
      unit.append(el("button", { type: "button", class: "note-mark", "aria-label": `Note: ${m.note.slice(0, 80)}`, html: I.note, onclick: (e) => { e.preventDefault(); e.stopPropagation(); readNote(m); } }));
      const a = units.indexOf(unit), b = m.pid_end ? units.findIndex((n) => n.id === m.pid_end) : -1;
      if (b > a) {
        for (const n of units.slice(a, b + 1)) n.classList.add("note-range");
        unit.classList.add("note-range-start"); units[b].classList.add("note-range-end");
      }
    }
    const byPid = new Map();
    for (const m of phrases) { if (!byPid.has(m.pid)) byPid.set(m.pid, []); byPid.get(m.pid).push(m); }
    for (const [pid, list] of byPid) {
      const unit = body.querySelector(`#${CSS.escape(pid)}`);
      if (!unit) continue;
      try {
        const { text } = unitText(unit);
        const spans = wordSpans(text);
        const here = [];
        for (const m of list) { const at = locate(text, spans, m); if (at) here.push({ id: m.id, start: at.start, end: at.end, color: m.color, updated: m.updated }); }
        for (const r of paint(here)) wrapWords(unit, r.start, r.end, `hlp hl-${r.color}`, {});
      } catch (err) { window.GLLog?.note("beside.phrases", err); }
    }
  }
  // ---- marking on this side ----------------------------------------------------
  // A verse tapped here is selected here: the same colors, Note and Add to deck as the reader's
  // bar, written to the same store, so both sides and every device show the mark. Words inside a
  // verse are still marked from the reader (Swap brings the page there).
  const unitOf = (n) => {
    const c = n.cloneNode(true);
    for (const junk of c.querySelectorAll("sup.marker, .verse-number, .page-break, .note-mark")) junk.remove();
    const num = n.querySelector(".verse-number");
    const verse = num ? parseInt(num.textContent, 10) : null;
    return { pid: n.id, kind: n.classList.contains("verse") ? "verse" : "para", verse: Number.isFinite(verse) ? verse : null, text: c.textContent.replace(/\s+/g, " ").trim() };
  };
  const picked = () => (cur ? [...cur.body.querySelectorAll(".sel")].map(unitOf) : []);
  const citeOf = (doc, u) => (u.kind === "verse" && doc.citation ? `${chapterOf(doc.citation)}:${u.verse}` : nameOf(doc));
  // the reader draws its own marks as it makes them; one made here, on the chapter it also has
  // open, is news to it, and it redraws as it does for a mark from another device
  function tellReader(doc) {
    const r = GL.reading;
    if (r && r.open && r.doc.uri === doc.uri) { try { window.dispatchEvent(new CustomEvent("marks:change", { detail: { local: false } })); } catch (_) {} }
  }
  function clearPicked() {
    if (cur) for (const n of cur.body.querySelectorAll(".sel")) n.classList.remove("sel");
    drawSelect();
  }
  async function colorPicked(color) {
    const units = picked(), doc = cur && cur.doc;
    if (!units.length || !doc || !window.Marks) return;
    try {
      const had = new Map((await window.Marks.forDoc(doc.uri)).map((m) => [m.pid, m]));
      const allSame = units.every((u) => had.get(u.pid)?.color === color); // the same color again takes it off
      for (const u of units) {
        const ranged = !!had.get(u.pid)?.pid_end;
        await window.Marks.set({ uri: doc.uri, doc_id: doc.id, pid: u.pid, verse: u.verse, kind: u.kind, color: allSame ? null : color, text: ranged ? undefined : u.text, citation: ranged ? undefined : citeOf(doc, u), title: doc.title });
      }
      tellReader(doc);
      drawSelect();
    } catch (_) { GL.toast("Could not save that mark."); }
  }
  async function editNote(unit) {
    const doc = cur && cur.doc;
    const bodyEl = document.querySelector("#sheet .sheet-body");
    if (!doc || !bodyEl || !window.Marks) return;
    let old = null;
    try { old = (await window.Marks.forDoc(doc.uri)).find((m) => m.pid === unit.pid) || null; } catch (_) {}
    const existing = old?.note || "";
    const cite = old?.pid_end && old.citation ? old.citation : citeOf(doc, unit);
    const ta = el("textarea", { class: "note-text", rows: 5, placeholder: "Your note on this passage…", "aria-label": `Note on ${cite}` });
    ta.value = existing;
    const save = async () => {
      try {
        const keep = !!ta.value.trim();
        // a note that spans verses (made in the reader) keeps its span, its words and its citation
        const fields = old?.pid_end && keep ? { note: ta.value } : { note: ta.value, pid_end: null, verse_end: null, text: unit.text, citation: citeOf(doc, unit) };
        await window.Marks.set({ uri: doc.uri, doc_id: doc.id, pid: unit.pid, verse: unit.verse, kind: unit.kind, title: doc.title, ...fields });
        tellReader(doc);
        GL.closeSheet();
        if (!keep && existing) GL.toast("Note removed.", { action: "Undo", onAction: async () => { try { await window.Marks.set({ uri: old.uri, pid: old.pid, doc_id: old.doc_id, verse: old.verse, kind: old.kind, color: old.color || null, note: old.note, pid_end: old.pid_end || null, verse_end: old.verse_end, text: old.text, citation: old.citation, title: old.title }); tellReader(doc); GL.toast("Note put back."); } catch (_) {} } });
        else GL.toast(keep ? "Note saved." : "Nothing to save.");
      } catch (_) { GL.toast("Could not save the note."); }
    };
    bodyEl.replaceChildren(
      el("div", { class: "nm", text: `Note on ${cite}` }),
      el("p", { class: "note-passage", text: unit.text.length > 180 ? unit.text.slice(0, 178) + "…" : unit.text }),
      ta,
      el("div", { class: "peek-row" }, [
        el("button", { type: "button", class: "primary", text: "Save", onclick: save }),
        existing ? el("button", { type: "button", class: "text-btn danger", text: "Delete", onclick: () => { ta.value = ""; save(); } }) : null,
        el("button", { type: "button", class: "text-btn", text: "Cancel", onclick: () => GL.closeSheet() }),
      ].filter(Boolean)),
    );
    GL.openSheet("Note");
    setTimeout(() => ta.focus(), 50);
  }
  function deckPicked() {
    const units = picked(), doc = cur && cur.doc;
    if (!units.length || !doc || !window.Deck) return;
    const added = window.Deck.addFromDoc(doc, units);
    const ids = added ? window.Deck.lastAdded?.() || [] : [];
    clearPicked();
    if (!added) { GL.toast("Already on the deck."); return; }
    GL.toast(added === 1 ? "On the deck." : `${added} passages on the deck.`, { action: "Undo", onAction: () => { window.Deck.removeIds(ids); GL.toast(ids.length === 1 ? "Taken off the deck." : `${ids.length} passages taken off the deck.`); } });
  }
  async function drawSelect() {
    if (!hint) return;
    const units = picked();
    document.body.classList.toggle("bs-sel-up", !!(units.length && cur)); // a toast clears this bar as it does the reader's
    if (!units.length || !cur) { hint.hidden = true; hint.replaceChildren(); return; }
    let had = new Map();
    try { had = new Map((await window.Marks.forDoc(cur.doc.uri)).map((m) => [m.pid, m])); } catch (_) {}
    const colors = window.Marks ? window.Marks.COLORS : [];
    hint.replaceChildren(...[
      el("button", { type: "button", class: "bs-sel-x", "aria-label": "Clear selection", title: "Clear selection", html: I.close, onclick: clearPicked }),
      el("span", { class: "n", text: units.length === 1 ? citeOf(cur.doc, units[0]) : `${units.length} selected` }),
      el("span", { class: "bs-spacer" }),
      colors.length ? el("span", { class: "hl-dots", role: "group", "aria-label": "Highlight" }, colors.map((c) => el("button", { type: "button", class: `hl-dot hl-${c}`, "aria-pressed": String(units.every((u) => had.get(u.pid)?.color === c)), "aria-label": `Highlight ${window.Marks.COLOR_NAME[c]}`, title: `Highlight ${window.Marks.COLOR_NAME[c]}`, onclick: () => colorPicked(c) }))) : null,
      window.Marks ? el("button", { type: "button", class: "text-btn", text: "Note", onclick: () => editNote(units[0]) }) : null,
      window.Deck ? el("button", { type: "button", class: "primary", text: pane.classList.contains("narrow") ? "Deck" : "Add to deck", "aria-label": "Add to deck", onclick: deckPicked }) : null,
    ].filter(Boolean));
    hint.hidden = false;
  }
  function readNote(m) {
    const n = cur && cur.body.querySelector(`#${CSS.escape(m.pid)}`);
    if (n) editNote(unitOf(n));
  }
  window.addEventListener("marks:change", () => { if (cur) paintMarks(); });

  // ---- taps in the page ------------------------------------------------------
  function linkUrl(href) {
    try { return new URL(String(href || "").trim().replace(/^gospellibrary:\/\/content\//i, SITE + "study/"), (cur && cur.doc.source_url) || SITE); } catch (_) { return null; }
  }
  async function onBodyClick(e) {
    if (!cur) return;
    const a = e.target.closest("a");
    if (!a) {
      // a verse tapped is selected, and tapped again let go (words being selected by the system are left alone)
      const u = e.target.closest(UNIT_SEL);
      if (u && u.id && cur.body.contains(u) && !e.target.closest(".note-mark, button, .orig-row, .orig-tiles") && String(window.getSelection?.() || "") === "") { u.classList.toggle("sel"); drawSelect(); }
      return;
    }
    const href = a.getAttribute("href") || "";
    if (a.classList.contains("study-note-ref") || /^#note/.test(href) || a.dataset.scrollId) {
      e.preventDefault();
      showNote(a.dataset.scrollId || href.split("#").pop());
      return;
    }
    if (href.startsWith("#")) {
      e.preventDefault();
      const t = cur.body.querySelector(`#${CSS.escape(href.slice(1))}`);
      if (t) scroller.scrollTop += t.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 14;
      return;
    }
    const u = href.trim() ? linkUrl(href) : null;
    if (!u || !/^https?:$/.test(u.protocol)) return; // mail and phone links are the device's
    e.preventDefault();
    // a page the library holds opens here, in this pane; anything else leaves the way every
    // link does (the app's own toast, or the book's contents)
    let res = null;
    try { res = await api("resolve", { href: u.href }); } catch (_) { res = null; }
    if (res && res.found && res.doc_id && res.kind !== "book" && res.kind !== "shelf") {
      if (cur && res.doc_id === cur.doc.id) { place(res.pid, null); return; }
      show(res.doc_id, { pid: res.pid || null, how: "push" });
      return;
    }
    GL.followLink(u.href);
  }
  function showNote(noteId) {
    const n = (cur.doc.footnotes || []).find((x) => x.note_id === noteId) || null;
    const bodyEl = document.querySelector("#sheet .sheet-body");
    if (!n || !bodyEl) return;
    const note = el("div", {}, [GL.sanitize(n.html || GL.esc(n.text))]);
    // a reference in this side's footnote opens on this side: the page beside it is not replaced
    note.addEventListener("click", async (e) => {
      const a = e.target.closest?.("a[href]");
      if (!a) return;
      const href = (a.getAttribute("href") || "").trim();
      const u = href && !href.startsWith("#") ? linkUrl(href) : null;
      if (!u || !/^https?:$/.test(u.protocol)) return;
      e.preventDefault(); e.stopPropagation();
      let res = null;
      try { res = await api("resolve", { href: u.href }); } catch (_) { res = null; }
      if (res && res.found && res.doc_id && res.kind !== "book" && res.kind !== "shelf") {
        GL.closeSheet();
        if (cur && res.doc_id === cur.doc.id) { place(res.pid, null); return; }
        show(res.doc_id, { pid: res.pid || null, how: "push" });
        return;
      }
      GL.followLink(u.href);
    }, true);
    bodyEl.replaceChildren(...[n.marker ? el("div", { class: "nm", text: `Note ${n.marker}` }) : null, note].filter(Boolean));
    GL.openSheet("Footnote");
  }
  // ---- the chapters of this book, under the title --------------------------------
  function shutMenu(refocus) {
    if (!menu) return;
    menu.remove(); menu = null;
    const t = bar.querySelector(".bs-title");
    if (t) { t.setAttribute("aria-expanded", "false"); if (refocus) try { t.focus({ preventScroll: true }); } catch (_) {} }
  }
  async function toggleMenu() {
    if (menu) { shutMenu(); return; }
    const doc = cur.doc, my = seq;
    // what this side can do comes first, then the chapters of the book it is in
    const act = (icon, text, fn) => el("button", { type: "button", class: "bs-act", onclick: () => { shutMenu(); fn(); } }, [el("span", { class: "g", html: icon }), text]);
    const lang = langOf(doc);
    const acts = el("div", { class: "bs-acts" }, [
      act(I.find, "Open something else", openPicker),
      // this page in the reader, by the app's own open (so Back returns from it); the pane stays
      act(I.out, "Open in the main page", () => { const at = topUnit(scroller, cur.body, 0); GL.openDoc(cur.doc.id, at ? at.pid : null); }),
      act("<b>A</b>", "Larger text on this side", () => resizeHere(1)),
      act('<b style="font-size:.8em">A</b>', "Smaller text on this side", () => resizeHere(-1)),
      ownSize ? act("<b>=</b>", "Same text size as the main page", () => resizeHere(0)) : null,
      lang ? act(`<b>${lang === "Greek" ? "α" : "א"}</b>`, cur.body.classList.contains("with-orig") ? `Hide the ${lang} here` : `Show the ${lang} here`, () => setOrig(!cur.body.classList.contains("with-orig"))) : null,
    ]);
    const can = doc.collection === "scriptures" ? !!doc.book_slug : !!(doc.book && doc.book.uri);
    const box = el("div", { class: "bs-menu", role: "dialog", "aria-label": "This side: open something else, or another chapter" }, [acts, can ? el("div", { class: "status", text: "Opening…" }) : null]);
    menu = box;
    under.append(box);
    bar.querySelector(".bs-title")?.setAttribute("aria-expanded", "true");
    const jump = (id) => { shutMenu(); if (id !== cur.doc.id) show(id, { how: "push" }); };
    if (!can) return;
    try {
      if (doc.collection === "scriptures") {
        const shelf = await api("scriptures");
        const bk = shelf.volumes.flatMap((v) => v.books).find((x) => x.slug === doc.book_slug);
        if (my !== seq || menu !== box) return;
        const grid = el("div", { class: "chapters" });
        for (const c of bk.chapters) grid.append(el("button", { type: "button", class: c.doc_id === doc.id ? "on" : "", text: String(c.n), disabled: !c.doc_id, "aria-label": `${bk.name} ${c.n}`, "aria-current": c.doc_id === doc.id ? "true" : null, onclick: () => jump(c.doc_id) }));
        box.replaceChildren(acts, el("div", { class: "bs-menu-h", text: bk.name.replace("JST, ", "") }), grid);
      } else {
        const book = await api("book", { uri: doc.book.uri });
        if (my !== seq || menu !== box) return;
        const rows = (book.nodes || []).map((n) => n.kind === "section"
          ? el("div", { class: "toc-row section" }, [el("div", { class: "t", text: n.title })])
          : el("button", { type: "button", class: "toc-row" + (n.depth > 1 ? " sub" : "") + (n.doc_id === doc.id ? " on" : ""), disabled: !n.doc_id, onclick: () => n.doc_id && jump(n.doc_id) }, [el("div", { class: "t", text: n.title })]));
        box.replaceChildren(acts, el("div", { class: "bs-menu-h", text: book.title }), ...rows);
      }
      box.querySelector(".on")?.scrollIntoView({ block: "center" });
    } catch (_) { if (menu === box) box.replaceChildren(acts, el("div", { class: "status error", text: "The chapters could not be listed." })); }
  }
  document.addEventListener("pointerdown", (e) => { if (menu && !e.target.closest?.(".bs-menu, .bs-title")) shutMenu(); }, true);

  // ---- in and out of the layout ------------------------------------------------
  const keyNow = () => {
    const h = location.hash.replace(/^#/, ""), qi = h.indexOf("?");
    const p = new URLSearchParams(qi >= 0 ? h.slice(qi + 1) : "");
    for (const k of ["doc", "p", "s"]) p.delete(k);
    return (qi >= 0 ? h.slice(0, qi) : h) + "?" + p.toString();
  };
  let poll = null;
  // the main page's top verse, to put back once the layout has changed under it
  function holdReader() {
    const reader = document.querySelector("#reader"), body = reader && !reader.hidden ? reader.querySelector(".doc") : null;
    if (!body) return () => {};
    const at = topUnit(reader, body, reader.querySelector(":scope > .reader-bar")?.offsetHeight || 0);
    if (!at || !at.pid) return () => {};
    return () => requestAnimationFrame(() => {
      const t = body.isConnected ? body.querySelector(`#${CSS.escape(at.pid)}`) : null;
      GL.releasePlace?.(); if (t) reader.scrollTop += t.getBoundingClientRect().top - reader.getBoundingClientRect().top - (reader.querySelector(":scope > .reader-bar")?.offsetHeight || 0) - at.off;
    });
  }
  function mount() {
    if (pane.isConnected) return;
    const put = holdReader();
    main.append(divider, pane, track);
    applySize();
    document.body.classList.add("beside-open");
    pressSplit();
    listKey = keyNow();
    applyRatio();
    poll = setInterval(watchList, 500);
    refit();
    put();
  }
  function unmount() {
    const put = pane && pane.isConnected ? holdReader() : () => {};
    clearInterval(poll); poll = null;
    clearTimeout(saveTimer);
    shutMenu();
    if (pane) { pane.remove(); divider.remove(); track.remove(); track.hidden = true; }
    document.body.classList.remove("beside-open", "bs-dragging", "bs-sel-up", "bs-list-over");
    over = null; backPill.hidden = true;
    main.style.removeProperty("--bs-a"); main.style.removeProperty("--bs-b");
    cur = null; trail = []; stepping = false; seq++;
    picking = false; pickSeq++; if (pick) pick.remove();
    pressSplit();
    refit();
    put();
  }
  // Closing is one tap and forgets the pair. When the pane went without being asked to (a tab
  // of the rail, the divider run to the edge), the toast offers it back.
  function close({ offer = true } = {}) {
    if (!up()) return;
    save();
    const was = cur ? saved() : null, wasTrail = trail.slice();
    unmount();
    GL.store.set("beside", null);
    if (offer && was) GL.toast(`${was.title} closed.`, { action: "Open beside again", onAction: async () => {
      ratio = STOPS.some(([s]) => s === was.ratio) ? was.ratio : 0.5;
      await show(was.id, { pid: was.pid, off: was.off });
      if (cur && cur.doc.id === was.id) { trail = wasTrail; drawBar(); }
    } });
  }
  // The reader's bar, its selection bar and a study's frame are fitted to their pane on a resize;
  // the pane coming, going or changing width is one, so the app is told the way a rotation tells it.
  let refitting = false;
  function refit() {
    requestAnimationFrame(() => {
      fold();
      refitting = true;
      try { window.dispatchEvent(new Event("resize")); } finally { refitting = false; }
    });
  }
  // under a third of an iPad the bar keeps the title, the arrows, Swap as its sign alone, and close
  function fold() { if (pane && pane.isConnected) pane.classList.toggle("narrow", pane.clientWidth < 430); }
  window.addEventListener("resize", () => { if (refitting || !up()) return; fold(); track.hidden = true; });

  // The list's column is hidden while two pages share the width. Whatever asks for the list
  // (a tab of the rail, the title of the reader's page, Think, a book's contents) changes the
  // address in something other than the page; the pane then gives way, so the list is never
  // asked for and not shown. While no page is open at all the list is showing, and may change.
  //
  // (Nov 29) It no longer closes the pair. The list comes up over the main page's side, with the
  // search box above it, and the second page stays where it is: a page chosen from the list opens
  // on that side and the list steps back; "Back to <page>" steps it back with nothing chosen. Only
  // the deck, which needs the whole width, still asks the second page to give way.
  const docNow = () => { const m = /[?&]doc=(\d+)/.exec(location.hash); return m ? m[1] : null; };
  let over = null; // { key, doc }: the list is up over the main page; what the address was before
  const backPill = el("button", { type: "button", class: "bs-list-back", hidden: true, onclick: () => { if (!over) return; if (over.manual) listOver(false); else history.back(); } });
  // The list brought up by its own button (a page opened from a search has no Back to its results
  // while two pages share the width): the address has not changed, so stepping it away changes nothing.
  function listUp() {
    if (!up() || !wide() || document.body.classList.contains("list-only")) return;
    if (over) { listOver(false); return; }
    listOver(true, { key: keyNow(), doc: docNow(), manual: true });
  }
  function listOver(on, was) {
    if (on === !!over) return;
    over = on ? was : null;
    document.body.classList.toggle("bs-list-over", on);
    if (on) {
      const r = GL.reading;
      backPill.textContent = `Back to ${r && r.open && r.doc ? nameOf(r.doc) : "the page"}`;
      if (!backPill.isConnected) main.append(backPill);
    }
    backPill.hidden = !on;
    refit();
  }
  function watchList() {
    if (!up()) { if (over) listOver(false); return; }
    const k = keyNow(), d = docNow();
    const alone = !wide() || document.body.classList.contains("list-only");
    if (over) {
      // a page was chosen, or he went back to where he was, or the main page is gone: the list steps back
      if (alone || d !== over.doc || (!over.manual && k === over.key)) { listOver(false); listKey = k; }
      else if (over.manual && k !== listKey) { listKey = k; over.manual = false; over.key = null; } // he went somewhere in the list: from here it is as if the list had been asked for
      return;
    }
    if (k === listKey) return;
    const was = { key: listKey, doc: d };
    listKey = k;
    if (alone) return;
    if (document.body.dataset.tab === "deck") { close({ offer: true }); return; }
    listOver(true, was);
  }
  document.addEventListener("click", () => { if (up()) { setTimeout(watchList, 0); setTimeout(watchList, 250); } }, true);
  window.addEventListener("popstate", () => { if (up()) setTimeout(watchList, 0); });
  window.addEventListener("hashchange", () => { if (up()) setTimeout(watchList, 0); });

  // ---- Swap ------------------------------------------------------------------
  // The page here goes to the reader by the app's own open (so it is in the trail, and Back
  // returns), and the reader's page comes here. With no page in the reader this one simply moves.
  async function swap() {
    if (!cur) return;
    const r = GL.reading;
    const reader = document.querySelector("#reader");
    const theirs = r && r.open && reader && !reader.hidden ? { id: r.doc.id, ...(topUnit(reader, reader.querySelector(".doc"), reader.querySelector(".reader-bar")?.offsetHeight || 0) || { pid: null }) } : null;
    const mine = { id: cur.doc.id, ...(topUnit(scroller, cur.body, 0) || { pid: null }) };
    if (!theirs) { close({ offer: false }); await GL.openDoc(mine.id, mine.pid); return; }
    seq++; // a page still on its way into this pane is dropped
    // The two pages change places and nothing else changes: each keeps its place to the pixel,
    // and the reader's page is replaced in the history, not added to it, so Back still goes
    // where it went before the swap (and never leaves one chapter on both sides).
    await GL.openDoc(mine.id, null, { replace: true });
    await show(theirs.id, { pid: theirs.pid, off: theirs.pid ? theirs.off || 0 : null });
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const body = reader.querySelector(".doc");
    const t = mine.pid && body ? body.querySelector(`#${CSS.escape(mine.pid)}`) : null;
    GL.releasePlace?.(); if (t) reader.scrollTop += t.getBoundingClientRect().top - reader.getBoundingClientRect().top - (reader.querySelector(".reader-bar")?.offsetHeight || 0) - (mine.off || 0);
    GL.say?.(`Swapped: ${nameOf(cur ? cur.doc : {})} is now beside`);
    try { bar.querySelector(".bs-swap")?.focus({ preventScroll: true }); } catch (_) {}
  }

  // ---- the divider -----------------------------------------------------------
  function applyRatio() {
    main.style.setProperty("--bs-a", String(Math.round(ratio * 1000)));
    main.style.setProperty("--bs-b", String(Math.round((1 - ratio) * 1000)));
  }
  // a stop that would leave either page under 340pt of width is not offered (a small window keeps to half)
  const MIN_PANE = 340;
  function stopsNow() {
    if (stacked()) return STOPS;
    const w = main.getBoundingClientRect().width;
    const ok = STOPS.filter(([s]) => Math.min(s, 1 - s) * w >= MIN_PANE);
    return ok.length ? ok : [STOPS[1]];
  }
  const nearest = (r) => stopsNow().reduce((best, s) => (Math.abs(s[0] - r) < Math.abs(best[0] - r) ? s : best));
  function drawTrack(r, closing) {
    const at = nearest(r)[0];
    const side = stacked() ? "top" : "left";
    track.className = "bs-track" + (stacked() ? " stack" : "");
    track.replaceChildren(
      ...stopsNow().map(([s, name]) => el("span", { class: "bs-stop" + (!closing && s === at ? " at" : ""), style: `${side}:${(s * 100).toFixed(3)}%` }, [el("i"), el("b", { text: name })])),
      el("span", { class: "bs-stop end" + (closing ? " at" : ""), style: `${side}:${stacked() ? 96 : 93}%` }, [el("b", { text: cur ? `Close ${nameOf(cur.doc)}` : "Close this side" })]),
    );
    track.hidden = false;
  }
  function wireDivider() {
    const grab = divider.querySelector(".bs-grab");
    let drag = null, lastTap = 0, frame = 0;
    const read = (e) => {
      const box = main.getBoundingClientRect();
      const first = mainPane();
      const start = first ? (stacked() ? first.getBoundingClientRect().top : first.getBoundingClientRect().left) : (stacked() ? box.top : box.left);
      const size = (stacked() ? box.bottom : box.right) - start;
      const at = (stacked() ? e.clientY : e.clientX) - start;
      // neither page is squeezed under a readable column while the finger travels on to the edge
      const least = Math.min(0.3, 260 / size);
      return { r: Math.max(least, Math.min(1 - least, at / size)), closing: size - at < CLOSE_PX };
    };
    grab.addEventListener("pointerdown", (e) => {
      if (e.button > 0 || !up()) return;
      e.preventDefault(); // no text selection begins under the finger
      try { grab.setPointerCapture(e.pointerId); } catch (_) {}
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false, r: ratio, closing: false };
    });
    grab.addEventListener("pointermove", (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      if (!drag.moved) {
        if (Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y) < 6) return;
        drag.moved = true;
        divider.classList.add("live");
        document.body.classList.add("bs-dragging");
      }
      const now = read(e);
      drag.r = now.r; drag.closing = now.closing;
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (!drag || !drag.moved) return;
        ratio = drag.r; applyRatio(); fold();
        drawTrack(drag.r, drag.closing);
      });
    });
    const end = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const d = drag; drag = null;
      if (frame) { cancelAnimationFrame(frame); frame = 0; }
      divider.classList.remove("live");
      document.body.classList.remove("bs-dragging");
      track.hidden = true;
      if (!d.moved) {
        // two taps even the panes out
        if (e.type === "pointerup" && e.timeStamp - lastTap < 400) { lastTap = 0; setRatio(0.5); } else lastTap = e.timeStamp;
        return;
      }
      if (e.type === "pointerup" && d.closing) { ratio = saved()?.ratio || 0.5; close({ offer: true }); return; }
      setRatio(e.type === "pointerup" ? nearest(d.r)[0] : saved()?.ratio || 0.5);
    };
    grab.addEventListener("pointerup", end);
    grab.addEventListener("pointercancel", end);
    grab.addEventListener("dblclick", (e) => { e.preventDefault(); setRatio(0.5); }); // a mouse on a desk
    // a keyboard: the arrows move between the stops, Enter evens out
    grab.addEventListener("keydown", (e) => {
      const STOPS = stopsNow();
      const i = STOPS.findIndex(([s]) => s === nearest(ratio)[0]);
      const less = e.key === "ArrowLeft" || e.key === "ArrowUp", more = e.key === "ArrowRight" || e.key === "ArrowDown";
      if (!less && !more && e.key !== "Enter") return;
      e.preventDefault(); e.stopPropagation();
      setRatio(e.key === "Enter" ? 0.5 : STOPS[Math.max(0, Math.min(STOPS.length - 1, i + (more ? 1 : -1)))][0]);
    });
  }
  function setRatio(r) {
    ratio = r;
    applyRatio();
    save();
    refit();
  }

  // ---- the places read lately ---------------------------------------------------
  // The app keeps one place for Continue, and its trail lasts only as long as the tab. So a
  // short list is kept here: each page as it opens, in the reader or in this pane.
  const whereOf = (doc) => (doc.collection === "scriptures" ? doc.volume : doc.book && doc.book.title) || "";
  const recents = () => { const r = GL.store.get("besideRecent", []); return Array.isArray(r) ? r : []; };
  function remember(doc) {
    if (!doc || !doc.id) return;
    const was = recents();
    if (was[0] && was[0].id === doc.id) return;
    const item = { id: doc.id, url: doc.source_url || null, title: nameOf(doc), where: whereOf(doc) };
    GL.store.set("besideRecent", [item, ...was.filter((x) => x.id !== item.id && (!item.url || x.url !== item.url))].slice(0, 9));
  }
  // A library rebuilt since may have numbered its pages afresh: the page is found by its address.
  async function sure(item) {
    try {
      const doc = await api("doc", { id: item.id });
      if (!item.url || (doc && doc.source_url === item.url)) return doc ? item.id : null;
      const res = await api("resolve", { href: item.url });
      return res && res.found && res.doc_id ? res.doc_id : null;
    } catch (_) { return null; }
  }

  // ---- the picker: what to open on this side -------------------------------------
  // Split opens the pane with this in place of a page. It is one scrolling column inside the
  // pane: a level of it at a time, each row one tap, a chevron at the top to go back up.
  function openPicker() {
    if (!can()) return false;
    build();
    shutMenu();
    if (!cur) { ratio = 0.5; origOn = false; }
    if (!pick) pick = el("div", { class: "bs-pick" });
    picking = true; level = [];
    under.append(pick);
    if (!cur) drawBar();
    mount();
    drawPick();
    return true;
  }
  function shutPicker() {
    picking = false; pickSeq++;
    if (pick) pick.remove();
  }
  const choose = (id, pid = null) => { if (id) show(id, { pid, how: cur ? "push" : "fresh" }); };
  const rowBtn = (t, s, fn, more) => el("button", { type: "button", class: "bs-row", onclick: fn }, [el("span", { class: "t", text: t }), s ? el("span", { class: "s", text: s }) : null, more ? el("span", { class: "go", html: I.next }) : null]);
  const into = (lv) => { level.push(lv); drawPick(); };
  // A level of the shelves: the Scriptures' books, a book's chapters, a shelf's books, a book's
  // contents, through the calls the Library makes.
  async function drawPick() {
    const my = ++pickSeq;
    const at = level[level.length - 1] || null;
    if (!at) { drawPickHome(my); return; }
    const body = el("div", {}, [el("div", { class: "status", text: "Opening…" })]);
    pick.replaceChildren(
      el("button", { type: "button", class: "bs-up", onclick: () => { level.pop(); drawPick(); } }, [el("span", { class: "g", html: I.prev }), level.length > 1 ? level[level.length - 2].title : "All shelves"]),
      el("h2", { class: "bs-pick-h", text: at.title }), body);
    pick.scrollTop = 0;
    let out = [];
    try {
      if (at.kind === "scriptures") {
        for (const vol of (await api("scriptures")).volumes) {
          const chips = el("div", { class: "shelf" });
          for (const bk of vol.books) { const name = bk.name.replace("JST, ", ""); chips.append(el("button", { type: "button", class: "chip", text: name, onclick: () => into({ kind: "chapters", slug: bk.slug, title: name }) })); }
          out.push(el("h3", { class: "bs-sub", text: vol.name }), chips);
        }
      } else if (at.kind === "chapters") {
        const bk = (await api("scriptures")).volumes.flatMap((v) => v.books).find((x) => x.slug === at.slug);
        const grid = el("div", { class: "chapters" });
        for (const c of bk.chapters) grid.append(el("button", { type: "button", text: String(c.n), disabled: !c.doc_id, "aria-label": `${bk.name} ${c.n}`, onclick: () => choose(c.doc_id) }));
        out.push(grid);
      } else if (at.kind === "shelf") {
        const books = (await api("browse", { collection: at.slug })).books.filter((x) => x.docs > 0);
        // a shelf of one book is that book's contents
        if (books.length === 1) { if (my === pickSeq) { level[level.length - 1] = { kind: "book", uri: books[0].uri, title: at.title }; drawPick(); } return; }
        for (const bk of books) out.push(rowBtn(bk.title, `${bk.docs} ${bk.docs === 1 ? "page" : "pages"}`, () => into({ kind: "book", uri: bk.uri, title: bk.title }), true));
        if (!books.length) out.push(el("div", { class: "status", text: "Nothing on this shelf yet." }));
      } else {
        const book = await api("book", { uri: at.uri });
        for (const n of book.nodes || []) out.push(n.kind === "section" ? el("h3", { class: "bs-sub", text: n.title })
          : el("button", { type: "button", class: "bs-row" + (n.depth > 1 ? " sub" : ""), disabled: !n.doc_id, onclick: () => choose(n.doc_id) }, [el("span", { class: "t", text: n.title }), n.subtitle ? el("span", { class: "s", text: n.subtitle }) : null]));
      }
    } catch (_) { out = [el("div", { class: "status error", text: "That could not be listed." })]; }
    if (my === pickSeq && picking) body.replaceChildren(...out);
  }
  // The first level: the box, then (until something is typed) this chapter in its own language,
  // the places read lately and the shelves.
  async function drawPickHome(my) {
    const input = el("input", { type: "search", class: "bs-q", placeholder: "A reference or words, e.g. Hebrews 11", "aria-label": "Open beside: a reference or words", autocomplete: "off", autocapitalize: "off", autocorrect: "off", spellcheck: "false", enterkeyhint: "search" });
    const found = el("div", { class: "bs-found", hidden: true });
    const home = el("div", { class: "bs-home" });
    pick.replaceChildren(...[
      cur ? el("button", { type: "button", class: "bs-up", onclick: shutPicker }, [el("span", { class: "g", html: I.prev }), `Back to ${nameOf(cur.doc)}`]) : null,
      el("div", { class: "bs-qrow" }, [el("span", { class: "g", html: I.find }), input]), found, home,
    ].filter(Boolean));
    pick.scrollTop = 0;
    // The box asks the engine what the app's search asks it: a reference gives the card that
    // jumps there, words give the first few passages. Return opens a reference outright.
    let timer = null, qSeq = 0, jump = null;
    async function run(full) {
      const q = input.value.trim(), mine = ++qSeq;
      jump = null;
      if (!q) { found.hidden = true; home.hidden = false; return; }
      let data = null;
      try { data = await api("search", { q, typeahead: !full, light: true, limit: 6 }); } catch (_) { data = null; }
      if (mine !== qSeq || !input.isConnected) return;
      const rows = [];
      const j = data && data.jump;
      if (j) {
        if (j.doc_id) jump = j;
        rows.push(el("button", { type: "button", class: "bs-jump", disabled: !j.doc_id, onclick: () => choose(j.doc_id, j.pid || null) }, [el("b", { text: j.label }), el("span", { text: j.doc_id ? "Open beside" : "Not in the library yet" })]));
      }
      for (const h of ((data && data.hits) || []).slice(0, 5)) {
        if (!h.doc_id) continue;
        rows.push(el("button", { type: "button", class: "bs-hit", onclick: () => choose(h.doc_id, h.pid || null) }, [el("div", { class: "cite", text: h.citation || h.title || "" }), el("div", { class: "snip" }, [GL.sanitize(h.snippet || GL.esc(h.text || ""))])]));
      }
      for (const d of ((data && data.titles) || []).slice(0, 4)) if (d.doc_id) rows.push(rowBtn(d.title, d.label || d.author || "", () => choose(d.doc_id)));
      if (!rows.length) rows.push(el("div", { class: "status", text: data ? "Nothing found. Try a reference such as Alma 32:21, or fewer words." : "The search could not be run." }));
      found.replaceChildren(...rows);
      found.hidden = false; home.hidden = true;
    }
    input.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(() => run(false), 220); });
    input.addEventListener("keydown", async (e) => {
      if (e.key !== "Enter") return;
      e.preventDefault(); e.stopPropagation();
      clearTimeout(timer);
      await run(true);
      if (jump && input.isConnected) { try { input.blur(); } catch (_) {} choose(jump.doc_id, jump.pid || null); }
    });
    // this chapter in its own language, when the reader has a Bible chapter open
    const rd = GL.reading, lang = rd && rd.open ? langOf(rd.doc) : null;
    const slot = el("div");
    home.append(slot);
    if (lang) window.Original.check().then((ok) => {
      if (!ok || my !== pickSeq) return;
      const main = document.querySelector("#reader");
      slot.append(el("button", { type: "button", class: "bs-row bs-lang", onclick: () => { const at = topUnit(main, main.querySelector(".doc"), main.querySelector(".reader-bar")?.offsetHeight || 0); origOn = true; choose(rd.doc.id, at ? at.pid : null); } }, [
        el("span", { class: "g", html: `<b>${lang === "Greek" ? "α" : "א"}</b>` }), el("span", { class: "t", text: `This chapter in ${lang}` }), el("span", { class: "s", text: nameOf(rd.doc) })]));
    }).catch(() => {});
    // the places read lately, the page in the reader left out: it is already on the screen
    const r = GL.reading, here = r && r.open ? r.doc.id : null;
    let list = recents();
    const last = GL.store.get("lastRead");
    if (!list.length && last && last.id) list = [{ id: last.id, url: null, title: last.title, where: last.where || "" }];
    list = list.filter((x) => x.id !== here).slice(0, 8);
    if (list.length) {
      home.append(el("h3", { class: "bs-sub", text: "Recent" }));
      for (const item of list) home.append(rowBtn(item.title, item.where, async () => { const id = await sure(item); if (id) choose(id); else GL.toast("That page is not in the library."); }));
    }
    // the shelves that hold something
    const lib = el("div");
    home.append(lib);
    try {
      const shelves = (await api("browse", {})).collections.filter((c) => c.docs > 0);
      if (my !== pickSeq) return;
      if (shelves.length) lib.append(el("h3", { class: "bs-sub", text: "Library" }));
      for (const c of shelves) lib.append(rowBtn(c.title, c.slug === "scriptures" ? "" : `${c.docs} ${c.docs === 1 ? "page" : "pages"}`, () => into(c.slug === "scriptures" ? { kind: "scriptures", title: "Scriptures" } : { kind: "shelf", slug: c.slug, title: c.title }), true));
    } catch (_) {}
  }

  // ---- Split, in the reader's bar ------------------------------------------------
  // The reader draws a new bar with every page. Each one is given the button as it appears
  // (before the text sizes, or at the end of a study's bar). On a phone the button is there
  // and not shown (app.css).
  //
  // The app folds its bar by measuring what the bar needs (fitReaderBar). The button is left
  // out of that measure (app.css), so the bar folds exactly as it did before there was a
  // button; then, each time the app has fitted the bar, the button takes what room is left:
  // the sign with its word, or the sign alone. With no room for that either it leaves the bar,
  // and a bar that has folded its sizes into the Aa menu has a row for it there. (Squeezing it
  // in was tried: the bar's other buttons shrink under 44pt with it.)
  //
  // A full bar is common (a Bible chapter with its Greek switch beside the list), so the same
  // button is also in the rail, under Ask, where there is always room: that one never moves.
  const readerEl = document.querySelector("#reader");
  const toggleSplit = () => { if (up()) close(); else openPicker(); };
  function splitButton() {
    return el("span", { class: "bs-split-wrap" }, [el("button", { type: "button", class: "icon-btn bs-split", "aria-pressed": String(up()), "aria-label": "Split: a second page beside this one", title: "Read two pages side by side", onclick: toggleSplit }, [el("span", { class: "g", html: I.split }), el("span", { class: "w", text: "Split" })])]);
  }
  function pressSplit() {
    for (const b of document.querySelectorAll(".bs-split, .bs-rail")) b.setAttribute("aria-pressed", String(up()));
    for (const t of document.querySelectorAll(".menu-split .bs-mw")) t.textContent = up() ? "Close the second page" : "Split: two pages side by side";
  }
  // as the app measures: where the bar's last piece ends, against its own padding
  function barOver(rb) {
    const edge = rb.getBoundingClientRect().right - (parseFloat(getComputedStyle(rb).paddingRight) || 0);
    let right = -Infinity;
    for (const c of rb.children) { const r = c.getBoundingClientRect(); if (r.width > 0) right = Math.max(right, r.right); }
    return right > edge + 0.5;
  }
  let fitWatch = null;
  function fitSplit(rb) {
    const wrap = rb.querySelector(".bs-split-wrap");
    if (!wrap || !rb.isConnected || rb.offsetParent === null) return;
    rb.classList.remove("bs-icon", "bs-away");
    if (getComputedStyle(wrap).display === "none") { if (fitWatch) fitWatch.takeRecords(); return; } // a phone: no button to fit
    rb.classList.add("measuring", "bs-fit");
    if (barOver(rb)) {
      rb.classList.add("bs-icon");
      if (barOver(rb)) rb.classList.add("bs-away");
    }
    rb.classList.remove("measuring", "bs-fit");
    if (fitWatch) fitWatch.takeRecords(); // these changes of class are this code's own
    placeCoach();
  }
  try { fitWatch = new MutationObserver((all) => { for (const rb of new Set(all.map((r) => r.target))) fitSplit(rb); }); } catch (_) {}
  function onReader() {
    const r = GL.reading;
    if (r && r.open) remember(r.doc);
    const rb = [...readerEl.children].find((n) => n.classList.contains("reader-bar"));
    if (rb && !rb.querySelector(".bs-list-btn")) {
      // shown only while two pages are open (app.css): the list is hidden then, and Back may lead to another page, not to it
      const first = rb.querySelector(".trail-back");
      const lb = el("button", { type: "button", class: "bs-list-btn", title: "Show the list", "aria-label": "Show the list (search results, or the shelves) over this page", onclick: listUp,
        html: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><path d="M9 7h11M9 12h11M9 17h11"/><circle cx="4.5" cy="7" r="1" fill="currentColor" stroke="none"/><circle cx="4.5" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="4.5" cy="17" r="1" fill="currentColor" stroke="none"/></svg>' });
      if (first && first.parentNode === rb) first.after(lb); else rb.prepend(lb);
    }
    if (!rb || rb.querySelector(".bs-split")) return;
    const before = rb.querySelector(".size-btns") || rb.querySelector(".pane-switch-slot");
    const wrap = splitButton();
    if (before && before.parentNode === rb) before.before(wrap); else rb.append(wrap);
    // the row in the Aa menu, for a bar with no room left at all
    const menuEl = rb.querySelector(".size-menu");
    if (menuEl) menuEl.prepend(el("button", { type: "button", role: "menuitem", class: "menu-split", onclick: () => { const mb = rb.querySelector(".size-pop-btn"); if (!menuEl.hidden && mb) mb.click(); else menuEl.hidden = true; toggleSplit(); } }, [el("span", { class: "g", html: I.split }), el("span", { class: "bs-mw", text: up() ? "Close the second page" : "Split: two pages side by side" })]));
    if (fitWatch) fitWatch.observe(rb, { attributes: true, attributeFilter: ["class"] });
    requestAnimationFrame(() => { fitSplit(rb); coach(wrap); });
  }
  // The first time the button is there to be seen, one line under it says what it is for. Any
  // tap takes the line away for good (the tap still does what it was for). The line is on the
  // body, not in the bar, so its coming and going is nothing the bar has to be refitted for.
  // It hangs under the bar's button while that one is showing, and otherwise points at the rail's.
  let coachEl = null, coachFor = null;
  function placeCoach() {
    if (!coachEl) return;
    const seen = (n) => (n && n.offsetParent !== null ? n : null);
    const b = seen(coachFor && coachFor.isConnected ? coachFor.querySelector(".bs-split") : null), rail = b ? null : seen(document.querySelector(".bs-rail"));
    const r = (b || rail || { getBoundingClientRect: () => null }).getBoundingClientRect();
    coachEl.hidden = !r || !coachFor || !coachFor.isConnected || readerEl.hidden || readerEl.offsetParent === null;
    if (coachEl.hidden) return;
    coachEl.classList.toggle("side", !b);
    coachEl.style.top = b ? `${Math.round(r.bottom + 10)}px` : `${Math.round(r.top + r.height / 2 - 22)}px`;
    coachEl.style.right = b ? `${Math.max(8, Math.round(window.innerWidth - r.right - 8))}px` : "auto";
    coachEl.style.left = b ? "auto" : `${Math.round(r.right + 4)}px`;
    coachEl.style.setProperty("--bs-tip", `${Math.round(r.width / 2 + 2)}px`);
  }
  function coach(wrap) {
    if (!can() || up() || GL.store.get("besideCoach") || !wrap.isConnected) return;
    coachFor = wrap;
    if (coachEl) { placeCoach(); return; }
    coachEl = el("div", { class: "bs-coach", role: "status", text: "New: tap Split to read two books side by side" });
    document.body.append(coachEl);
    placeCoach();
    const done = () => {
      if (!coachEl || coachEl.hidden) return; // not seen yet: it waits
      coachEl.remove(); coachEl = null; coachFor = null;
      GL.store.set("besideCoach", 1);
      document.removeEventListener("pointerdown", done, true);
      window.removeEventListener("resize", placeCoach);
    };
    document.addEventListener("pointerdown", done, true);
    window.addEventListener("resize", placeCoach);
  }
  // the rail's own Split, under Ask: made once, shown from an iPad up (app.css)
  const railGap = document.querySelector("#tabs .tabs-gap");
  if (railGap) railGap.before(el("button", { type: "button", class: "bs-rail", "aria-pressed": "false", "aria-label": "Split: a second page beside this one", title: "Read two pages side by side", onclick: toggleSplit }, [el("span", { class: "tab-ic", html: I.split }), el("span", { class: "tab-lb", text: "Split" })]));
  if (readerEl) {
    try { new MutationObserver(onReader).observe(readerEl, { childList: true }); } catch (_) {}
    onReader();
  }

  // ---- the way in --------------------------------------------------------------
  const can = () => wide();
  // For the passage sheet's row of buttons: "Open beside", on an iPad
  function button(res) {
    if (!can() || !res || !res.doc_id) return null;
    return el("button", { type: "button", class: "beside-btn", onclick: () => { GL.closeSheet(); open(res.doc_id, res.pid || null); } }, [el("span", { class: "g", html: I.split }), "Open beside"]);
  }
  // For the reference card in the search results: "Open beside" under it, on an iPad
  function jumpButton(j) {
    if (!can() || !j || !j.doc_id) return null;
    return el("button", { type: "button", class: "beside-btn bs-jump-beside", "aria-label": `Open ${j.label || "this"} beside`, onclick: () => open(j.doc_id, j.pid || null) }, [el("span", { class: "g", html: I.split }), "Open beside"]);
  }
  async function open(id, pid = null) {
    if (!can()) return false;
    if (!cur) { ratio = 0.5; origOn = false; }
    return show(id, { pid, how: cur ? "push" : "fresh" });
  }
  // The pair that was open when the app was last used comes back: the page, its place, the widths.
  // A library rebuilt since may have numbered its pages afresh, so the page is found by its address.
  async function restore() {
    const s = saved();
    if (!s || !s.id || up() || !can()) return false;
    ratio = STOPS.some(([x]) => x === s.ratio) ? s.ratio : 0.5;
    origOn = !!s.orig;
    let id = s.id;
    try {
      const doc = await api("doc", { id });
      if (s.url && (!doc || doc.source_url !== s.url)) { const res = await api("resolve", { href: s.url }); id = res && res.found && res.doc_id ? res.doc_id : null; }
    } catch (_) { id = null; }
    if (!id || up()) { if (!id) GL.store.set("beside", null); return false; }
    return show(id, { pid: s.pid, off: s.pid ? s.off || 0 : null });
  }
  // the place is kept as the app goes to the back, where a timer may never fire
  window.addEventListener("pagehide", () => { if (cur) save(); });
  document.addEventListener("visibilitychange", () => { if (cur && document.visibilityState === "hidden") save(); });

  window.Beside = { can, button, jumpButton, open, restore, step: (dir) => { if (cur) step(dir > 0 ? cur.doc.next : cur.doc.prev); }, close: () => close(), swap, resize: resizeHere, pick: () => openPicker(), get isOpen() { return up(); }, get doc() { return cur ? cur.doc : null; } };
})();
