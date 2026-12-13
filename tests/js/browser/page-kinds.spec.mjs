// page-kinds: the test library. It walks every collection on the device, reads a spread of pages
// from each (first, middle and last books, and pages spread through each), and keeps a set of
// pages that between them hold every kind of block the library has: each collection, each of the
// named kinds below (verses, footnotes, a hymn with and without a chorus, a hymn's closing note,
// poetry, pictures, tables, lists, quotations, headings), and every distinct tag and class seen
// in the sample. Each kept page is opened in the reader on a phone and on an iPad, in light and in
// dark, and measured against rules that hold for every page:
//   - nothing wider than the screen (outside a box that scrolls sideways)
//   - no block drawn over the one before it
//   - a run of blocks of the same kind is evenly spaced (the hymn fault of v86)
//   - the words are readable against what is behind them (dark theme included)
//   - no text smaller than 10 px, no word of the page hidden by the reader
//   - no broken picture, no script error
//   - on a page with footnotes, a tap on a marker opens its pop-up
// It prints numbers, page ids and class names only, never page text, so it can run in CI against
// the real library. GOSPEL_KINDS_MAX caps the number of pages kept (default 70).
const MAX = Number(process.env.GOSPEL_KINDS_MAX || 70);
const SHAPES = [
  ["phone", { width: 393, height: 852 }, "light"],
  ["ipad", { width: 1180, height: 820 }, "light"],
  ["phone-dark", { width: 393, height: 852 }, "dark"],
  ["ipad-tall-dark", { width: 820, height: 1180 }, "dark"],
];

// Faults seen and judged not worth failing a ship over: still printed on every run, so they are not forgotten.
const KNOWN = [
  { c: "jsp-histories", rule: "uneven", match: /^li gaps 7\.\.13 px/, why: "a Papers history list with one gap of 13 px among 7 px ones; margins are equal, the cause is in the source's markup (Dec 2026)" },
];

export default async function run(browser, { BASE, PASS }) {
  const errors = [];
  const check = (c, m) => { if (!c) errors.push(m); };
  const say = (...a) => console.log("   ", ...a);
  const ctx = await browser.newContext({ viewport: SHAPES[0][1], hasTouch: true });
  const page = await ctx.newPage();
  let where = "start";
  page.on("pageerror", (e) => errors.push(`${where}: pageerror: ${String(e).slice(0, 160)}`));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource|net::|ERR_/.test(m.text())) errors.push(`${where}: console error: ${m.text().slice(0, 160)}`); });
  await page.goto(BASE);
  await page.fill("div.setup input", PASS); await page.press("div.setup input", "Enter");
  await page.waitForSelector("#homeBody .shelf-grid", { timeout: 600000 });

  // ---- choose the pages -------------------------------------------------------------------------
  const picked = await page.evaluate(async (MAX) => {
    const KINDS = {
      verses: ".verse", notes: "a.study-note-ref", music: "figure.music", chorus: "figure.music .chorus",
      "hymn-note": "figure.music > .poetry ~ p", "below-music": ".verses-below-the-music", poetry: ".poetry",
      picture: "img", table: "table", list: "ol, ul", quote: "blockquote", heading: "h2, h3, h4", figure: "figure", aside: "aside",
    };
    const spread = (a, k) => a.length <= k ? a.slice() : [...new Set(Array.from({ length: k }, (_, i) => a[Math.round(i * (a.length - 1) / (k - 1))]))];
    const { collections } = await GL.api("browse", {});
    const seen = [];
    for (const c of collections) {
      if (!c.docs) continue;
      const { books } = await GL.api("browse", { collection: c.slug });
      for (const b of spread(books.filter((x) => x.docs > 0), 8)) {
        const t = await GL.api("book", { id: b.id });
        const ids = (t.nodes || []).map((n) => n.doc_id).filter(Boolean);
        for (const id of spread([...new Set(ids)], 3)) {
          const d = await GL.api("doc", { id });
          if (!d) continue;
          const r = new DOMParser().parseFromString(`<div>${d.body_html || ""}</div>`, "text/html");
          const kinds = Object.entries(KINDS).filter(([, s]) => r.querySelector(s)).map(([k]) => k);
          if (d.footnotes?.length && !kinds.includes("notes")) kinds.push("notes");
          const classes = new Set();
          for (const e of r.body.querySelectorAll("*")) classes.add(e.tagName.toLowerCase() + [...e.classList].sort().map((x) => "." + x).join(""));
          seen.push({ id, c: c.slug, kinds, classes: [...classes] });
        }
      }
    }
    // a page for each collection, then for each kind in each collection, then for every tag and class
    const keep = new Map(), want = (p, why) => { if (!keep.has(p.id) && keep.size < MAX) keep.set(p.id, { id: p.id, c: p.c, kinds: p.kinds, why }); };
    const has = (f) => [...keep.values()].some(f);
    for (const p of seen) if (!has((k) => k.c === p.c)) want(p, "collection");
    for (const p of seen) for (const k of p.kinds) if (!has((x) => x.c === p.c && x.kinds.includes(k))) want(p, k);
    const covered = new Set(seen.filter((p) => keep.has(p.id)).flatMap((p) => p.classes));
    const all = new Set(seen.flatMap((p) => p.classes));
    for (;;) {
      let best = null, gain = 0;
      for (const p of seen) { if (keep.has(p.id)) continue; const g = p.classes.filter((x) => !covered.has(x)).length; if (g > gain) { best = p; gain = g; } }
      if (!best || keep.size >= MAX) break;
      want(best, "classes"); for (const x of best.classes) covered.add(x);
    }
    return { pages: [...keep.values()], sampled: seen.length, collections: collections.filter((c) => c.docs).map((c) => c.slug), classes: all.size, covered: covered.size, kinds: Object.keys(KINDS), found: [...new Set(seen.flatMap((p) => p.kinds))] };
  }, MAX);
  say(`sampled ${picked.sampled} pages from ${picked.collections.length} collections; testing ${picked.pages.length}; tags and classes covered ${picked.covered} of ${picked.classes}`);
  for (const c of picked.collections) { const ps = picked.pages.filter((p) => p.c === c); say(`  ${c}: ${ps.length} pages (${[...new Set(ps.flatMap((p) => p.kinds))].join(" ") || "plain text"})`); }
  const missing = picked.kinds.filter((k) => !picked.found.includes(k));
  if (missing.length) say(`kinds not found in this library: ${missing.join(" ")}`);
  for (const k of ["verses", "notes", "music", "chorus", "hymn-note", "heading", "list"]) check(picked.found.includes(k), `the library sample should hold a page with ${k}`);

  // ---- open each page in each shape and measure -------------------------------------------------
  let opened = 0;
  for (const [shape, viewport, scheme] of SHAPES) {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(400);
    for (const p of picked.pages) {
      where = `${shape} doc ${p.id} (${p.c})`;
      // nothing left open over the page (a footnote, or a sheet the app shows by itself, such as its overview)
      await page.evaluate(() => { GL.hideSheet?.(); if (!document.querySelector("#sheet").hidden) GL.closeSheet?.(); });
      await page.evaluate((id) => GL.openDoc(id), p.id);
      try {
        await page.waitForFunction((id) => (location.hash.match(/doc=(\d+)/) || [])[1] === String(id) && document.querySelector("#reader:not([hidden]) .doc")?.children.length, p.id, { timeout: 20000 });
      } catch (_) { check(false, `${where}: the page did not open`); continue; }
      await page.waitForTimeout(700);
      await page.evaluate(() => GL.releasePlace?.());
      opened++;
      if (opened === 1) {
        // first, prove the rules can see a fault: plant one of each in the page, measure, take them out
        const planted = await page.evaluate(async ({ measure, id }) => {
          const f = new Function(`return (${measure})`)();
          const box = document.createElement("div"); box.className = "probe";
          box.innerHTML = `<p class="probe-wide" style="width:3000px">x</p><p class="probe-gap" style="margin:10px 0">x</p><p class="probe-gap" style="margin:10px 0">x</p><p class="probe-gap" style="margin:50px 0 10px">x</p><p class="probe-over" style="margin:0">x</p><p class="probe-over" style="margin:-20px 0 0">x</p><p class="probe-faint" style="color:var(--paper)">x</p><p class="probe-tiny" style="font-size:6px">x</p>`;
          document.querySelector("#reader .doc").append(box);
          const m = await f(id);
          box.remove();
          const has = (a) => a.some((x) => x.includes("probe"));
          return { wide: has(m.wide), over: has(m.overlaps), gap: has(m.uneven), faint: has(m.faint), tiny: m.smallestAt.includes("probe") };
        }, { measure: measure.toString(), id: p.id });
        for (const [k, v] of Object.entries(planted)) check(v, `the rules should catch a planted fault: ${k}`);
      }
      const m = await page.evaluate(measure, p.id);
      check(m.textShown >= 0.85, `${where}: ${Math.round((1 - m.textShown) * 100)}% of the page's words are not shown`);
      check(!m.wide.length, `${where}: wider than the screen: ${m.wide.slice(0, 4).join(", ")}${m.paneWide ? ` (the page scrolls sideways by ${m.paneWide} px)` : ""}`);
      check(!m.overlaps.length, `${where}: drawn over the block before: ${m.overlaps.slice(0, 4).join(", ")}`);
      const uneven = m.uneven.filter((u) => { const k = KNOWN.find((x) => x.c === p.c && x.rule === "uneven" && x.match.test(u)); if (k && shape === "phone") say(`known (${k.why}): ${where} ${u}`); return !k; });
      check(!uneven.length, `${where}: uneven spacing: ${uneven.slice(0, 4).join(", ")}`);
      check(!m.faint.length, `${where}: hard to read (contrast): ${m.faint.slice(0, 4).join(", ")}`);
      check(m.smallest >= 10, `${where}: text as small as ${m.smallest} px (${m.smallestAt})`);
      check(!m.broken, `${where}: ${m.broken} broken picture(s)`);
      if (process.env.GOSPEL_VERBOSE === "2") say(where, JSON.stringify({ ...m, wide: m.wide.length, overlaps: m.overlaps.length, uneven: m.uneven.length, faint: m.faint.length }));
      // a footnote marker opens its pop-up (by a finger), once per page, on the phone in light
      if (shape === "phone" && p.kinds.includes("notes")) {
        const mark = page.locator("#reader .doc a.study-note-ref").first();
        if (await mark.count()) {
          await page.evaluate(() => document.querySelector("#reader .doc a.study-note-ref").scrollIntoView({ block: "center" })); await page.waitForTimeout(600);
          const b = await mark.boundingBox();
          const before = await page.evaluate(() => document.querySelector("#sheet").hidden ? "" : `sheet open before the tap: ${document.querySelector("#sheet").className}`);
          if (before) check(false, `${where}: ${before}`);
          if (b) {
            await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2);
            const at = await page.evaluate(([x, y]) => { const e = document.elementFromPoint(x, y); const n = (e) => e ? e.tagName.toLowerCase() + [...e.classList].slice(0, 2).map((c) => "." + c).join("") : "nothing"; return `${n(e)} in ${n(e?.parentElement)}`; }, [b.x + b.width / 2, b.y + b.height / 2]);
            await page.waitForTimeout(1000);
            // the pop-up: a page per reference, or the note's own words for a note that is mostly words
            const state = await page.evaluate(() => ({ sheet: !document.querySelector("#sheet").hidden, what: document.querySelector("#sheet")?.className || "", title: document.querySelector("#sheet")?.getAttribute("aria-label")?.slice(0, 30) || "", note: !!document.querySelector("#sheet .fn-note, #sheet .note, #sheet [id^=note]"), pages: document.querySelectorAll(".fn-page").length, hash: location.hash.replace(/[^a-z=&0-9_-]/gi, "").slice(0, 60) }));
            check(state.sheet && (state.pages || /refs|Footnote/.test(state.what + state.title)), `${where}: a tap on a footnote marker should open its pop-up (tapped ${at}; ${JSON.stringify(state)})`);
            await page.evaluate(() => GL.hideSheet?.()); await page.waitForTimeout(300);
          }
        }
      }
    }
  }
  say(`${opened} page openings measured`);
  await ctx.close();
  return errors;
}

// Runs in the page. Returns numbers and tag.class names only.
async function measure(id) {
  const doc = document.querySelector("#reader .doc");
  const pane = doc.closest(".pane") || doc.parentElement;
  const pr = pane.getBoundingClientRect();
  const name = (e) => e.tagName.toLowerCase() + [...e.classList].slice(0, 2).map((c) => "." + c).join("");
  const cs = (e) => getComputedStyle(e);
  const shown = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && cs(e).visibility !== "hidden"; };

  // the share of the page's own words the reader shows
  const d = await GL.api("doc", { id });
  const src = new DOMParser().parseFromString(`<div>${d.body_html || ""}</div>`, "text/html").body.textContent.replace(/\s+/g, "").length;
  const out = doc.innerText.replace(/\s+/g, "").length;
  const textShown = src ? Math.min(1, out / src) : 1;

  // wider than the pane, unless inside something that scrolls sideways
  const scrollsX = (e) => { for (let a = e.parentElement; a && a !== pane; a = a.parentElement) { const o = cs(a).overflowX; if (o === "auto" || o === "scroll" || o === "hidden") return true; } return false; };
  const wide = [];
  for (const e of doc.querySelectorAll("*")) {
    if (!shown(e) || cs(e).position === "fixed") continue;
    const r = e.getBoundingClientRect();
    if ((r.right > pr.right + 2 || r.left < pr.left - 2) && !scrollsX(e)) { wide.push(`${name(e)} ${Math.round(r.left - pr.left)}..${Math.round(r.right - pr.left)} of ${Math.round(pr.width)}`); if (wide.length > 6) break; }
  }
  const paneWide = Math.max(0, pane.scrollWidth - pane.clientWidth - 1);

  // blocks drawn over the one before, and runs of the same kind spaced unevenly
  const flowing = (e) => { const s = cs(e); return shown(e) && s.position !== "absolute" && s.position !== "fixed" && s.float === "none" && /^(block|list-item|table|flex|grid|flow-root)$/.test(s.display); };
  const overlaps = [], uneven = [];
  for (const parent of [doc, ...doc.querySelectorAll("*")]) {
    const kids = [...parent.children].filter(flowing);
    if (kids.length < 2) continue;
    const gaps = new Map();
    for (let i = 1; i < kids.length; i++) {
      const a = kids[i - 1].getBoundingClientRect(), b = kids[i].getBoundingClientRect();
      const across = Math.min(a.right, b.right) - Math.max(a.left, b.left) > 4;
      if (across && b.top < a.bottom - 2) overlaps.push(`${name(kids[i])} over ${name(kids[i - 1])} by ${Math.round(a.bottom - b.top)} px`);
      // the spacing rule compares blocks of one kind standing right next to each other (nothing between
      // them) that are either lines of text or a styled kind of their own (a verse, a stanza, a chorus);
      // a plain container's gap rightly follows whatever it ends with
      const next = kids[i - 1].nextSibling;
      const touching = kids[i - 1].nextElementSibling === kids[i] && (!next || next === kids[i] || (next.nodeType === 3 && !next.textContent.trim() && next.nextSibling === kids[i]));
      const textBlock = (e) => e.classList.length > 0 || ![...e.children].some(flowing);
      const k = touching && name(kids[i - 1]) === name(kids[i]) && textBlock(kids[i]) && textBlock(kids[i - 1]) ? name(kids[i]) : null;
      if (k && across) { if (!gaps.has(k)) gaps.set(k, []); gaps.get(k).push({ g: Math.round(b.top - a.bottom), a: kids[i - 1], b: kids[i] }); }
    }
    for (const [k, g] of gaps) {
      if (g.length < 2) continue;
      const v = g.map((x) => x.g).sort((x, y) => x - y), mid = v[Math.floor(v.length / 2)];
      if (v[v.length - 1] - v[0] <= 4) continue;
      // say what is odd about the odd gap (margins, what the blocks start with, an empty block), not what they say
      const odd = g.find((x) => Math.abs(x.g - mid) > 4) || g[0];
      const about = (e) => { const s = cs(e); const f = e.firstElementChild; return `mt ${parseFloat(s.marginTop)} mb ${parseFloat(s.marginBottom)} pt ${parseFloat(s.paddingTop)}${f ? ` first ${name(f)}` : ""}${e.textContent.trim() ? "" : " empty"}${e.lastElementChild && e.lastElementChild.tagName === "BR" ? " ends br" : ""} holds ${[...e.children].map((c) => c.tagName.toLowerCase() + (cs(c).display === "inline" ? "" : `(${cs(c).display})`)).join(" ") || "text"}`; };
      uneven.push(`${k} gaps ${v[0]}..${v[v.length - 1]} px, usual ${mid}, odd ${odd.g} between [${about(odd.a)}] and [${about(odd.b)}]`);
    }
    if (overlaps.length > 6 && uneven.length > 6) break;
  }

  // contrast of each run of text against what is behind it
  const rgba = (s) => {
    const m = s.match(/rgba?\(([^)]+)\)/); if (m) { const v = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return [v[0], v[1], v[2], v.length > 3 ? v[3] : 1]; }
    const c = s.match(/color\(srgb ([^)]+)\)/); if (c) { const v = c[1].split(/[ /]+/).filter(Boolean).map(Number); return [v[0] * 255, v[1] * 255, v[2] * 255, v.length > 3 ? v[3] : 1]; }
    return null;
  };
  const behind = (e) => { for (let a = e; a; a = a.parentElement) { const c = rgba(cs(a).backgroundColor); if (c && c[3] > 0.5) return c; } return rgba(cs(document.documentElement).backgroundColor) || [255, 255, 255, 1]; };
  const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const ratio = (x, y) => { const a = lum(x), b = lum(y); return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05); };
  const faint = [], seenFaint = new Set();
  let smallest = 99, smallestAt = "";
  for (const e of doc.querySelectorAll("*")) {
    if (![...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
    if (!shown(e)) continue;
    const s = cs(e);
    const fs = parseFloat(s.fontSize);
    if (fs < smallest) { smallest = Math.round(fs * 10) / 10; smallestAt = name(e); }
    const fg = rgba(s.color); if (!fg) continue;
    const r = ratio(fg, behind(e)) * (s.opacity ? Number(s.opacity) : 1);
    if (r < 3 && !seenFaint.has(name(e))) { seenFaint.add(name(e)); faint.push(`${name(e)} ${r.toFixed(1)}:1`); }
  }
  const broken = [...doc.querySelectorAll("img")].filter((i) => i.complete && i.naturalWidth === 0 && shown(i)).length;
  return { textShown, wide, paneWide, overlaps, uneven, faint, smallest, smallestAt, broken };
}
