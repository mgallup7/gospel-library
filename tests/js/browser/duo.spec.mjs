// duo: the iPhone Duo, held to Apple's "Designing for iPhone Duo" (Vertical controls). On the
// front screen, and on the open screen on its side, the system keeps a column down the right edge
// (84 points on the front screen, read from the simulator in native.yml; its safe-area inset on the
// right) and the app stands its own toolbar and tab bar in it: Back at the top under the clock and
// the camera, the tabs straight after the toolbar. The open screen upright keeps the usual bars along the top and
// the bottom. Nothing a person reads may sit in the column, and the column's menu opens on the
// screen. Folding keeps the verse he came to. The insets are set the way env() would give them,
// through the app's own --safe-* variables. Only class names and numbers are printed, never page text.
const SIZES = [
  // clock: where the system's camera, island and clock end at the column's head, measured on his
  // Duo (28 Dec 2026, his screenshots at 3x): 151 pt on the front screen, 98 on the open screen on
  // its side (951 x 669 pt there). The column is checked against these, not against its own number.
  { name: "front screen", width: 466, height: 678, safe: [0, 84, 34, 0], column: true, clock: 151 },
  { name: "open, upright", width: 669, height: 951, safe: [44, 0, 20, 0], column: false },
  { name: "open, on its side", width: 951, height: 669, safe: [0, 84, 20, 0], column: true, clock: 98 },
];
const CSS = ([t, r, b, l]) => `:root { --safe-top: ${t}px !important; --safe-right: ${r}px !important; --safe-bottom: ${b}px !important; --safe-left: ${l}px !important; }`;
// in place before the app's first line runs (it reads the safe area as it starts)
const plant = (css) => {
  const put = () => document.documentElement.append(Object.assign(document.createElement("style"), { id: "duo-safe", textContent: css }));
  if (document.documentElement) put(); else new MutationObserver((m, o) => { if (document.documentElement) { o.disconnect(); put(); } }).observe(document, { childList: true });
};

// every word and control in the column on the right that is not the column's own
function under(stripW) {
  const edge = innerWidth - stripW + 1, out = [];
  const own = (e) => !!e.closest?.("#tabs, #reader > .reader-bar, #panel > .reader-bar");
  // what a scroller or a clipping box hides past its own edge is not on the screen
  const clipRight = (e) => { let right = Infinity; for (let n = e.parentElement; n && n !== document.body; n = n.parentElement) { const ox = getComputedStyle(n).overflowX; if (ox !== "visible") right = Math.min(right, n.getBoundingClientRect().right); } return right; };
  const seenIn = (r, e) => r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && Math.min(r.right, clipRight(e)) > edge && r.left < innerWidth;
  const shown = (e) => { for (let n = e; n && n.nodeType === 1; n = n.parentElement) { const cs = getComputedStyle(n); if (cs.display === "none" || cs.visibility === "hidden" || +cs.opacity === 0) return false; } return true; };
  const name = (e) => (e.parentElement?.classList[0] ? e.parentElement.classList[0] + ">" : "") + e.tagName.toLowerCase() + (e.id ? "#" + e.id : "") + (e.classList.length ? "." + [...e.classList].slice(0, 2).join(".") : "");
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, { acceptNode: (t) => (t.textContent.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT) });
  for (let t; (t = walker.nextNode());) {
    if (own(t.parentElement)) continue;
    const r = document.createRange(); r.selectNodeContents(t);
    if ([...r.getClientRects()].some((x) => seenIn(x, t)) && shown(t.parentElement)) out.push(name(t.parentElement));
  }
  for (const e of document.querySelectorAll("button, a[href], input, [role=button], [role=tab], svg")) {
    if (own(e)) continue;
    if (seenIn(e.getBoundingClientRect(), e) && shown(e)) out.push(name(e));
  }
  return [...new Set(out)];
}

// where the column's pieces are: Back and the tabs inside it, in order, 44 points or more, below the clock
function column([stripW, clock]) {
  const left = innerWidth - stripW - 1;
  const sideTop = clock; // the system's own head of the column (above), not the app's --side-top
  const box = (e) => { if (!e) return null; const r = e.getBoundingClientRect(); return r.width ? { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), b: Math.round(r.bottom) } : null; };
  const tabs = [...document.querySelectorAll("#tabs .tab:not(.tab-gear)")].map(box).filter(Boolean);
  const back = box(document.querySelector("#reader > .reader-bar .trail-back:not([hidden])"));
  const more = box(document.querySelector("#reader > .reader-bar .size-pop-btn"));
  const faults = [];
  if (!document.body.classList.contains("side")) faults.push("the page did not take the column");
  if (tabs.length !== 4) faults.push(`${tabs.length} tabs showing`);
  for (const t of tabs) if (t.x < left || t.w < 44 || t.h < 44) faults.push(`a tab at ${JSON.stringify(t)}`);
  for (let i = 1; i < tabs.length; i++) if (tabs[i].y <= tabs[i - 1].y) faults.push("the tabs are not one over another");
  // Apple's order, top to bottom: the clock, the toolbar, the tabs, with a space between the bars;
  // the tabs follow the toolbar (or the clock, on a screen with none), not the foot (27 Dec 2026)
  const barEl = [...document.querySelectorAll("#reader > .reader-bar, #panel > .reader-bar")].find((e) => e.getClientRects().length && getComputedStyle(e).position === "fixed");
  const above = barEl ? box(barEl).b : sideTop;
  if (tabs.length && tabs[0].y < above - 1) faults.push(`the tabs overlap what is above them (tabs at ${tabs[0].y}, above ends at ${above})`);
  if (tabs.length && tabs[0].y > above + (barEl ? 40 : 44)) faults.push(`the tabs sit ${tabs[0].y - above}px below ${barEl ? "the toolbar" : "the clock"}`);
  if (tabs.length && !barEl && tabs[0].y < clock + 12) faults.push(`the first tab starts at ${tabs[0].y}, under or against the clock (ends ${clock})`);
  // on the clock's axis, 35 points in from the column's inner edge
  for (const t of tabs) if (Math.abs(t.x + t.w / 2 - (left + 1 + 35)) > 3) faults.push(`a tab centred at ${t.x + t.w / 2}, not under the clock (${left + 36})`);
  if (tabs.length && tabs[tabs.length - 1].b > innerHeight) faults.push("the tabs run off the screen");
  if (back) {
    if (back.x < left || back.w < 44 || back.h < 44) faults.push(`Back at ${JSON.stringify(back)}`);
    if (back.y < clock + 12) faults.push(`Back under or against the clock (top ${back.y}, the clock ends at ${clock})`);
    if (back.y > clock + 40) faults.push(`Back ${back.y - clock}px below the clock`);
    if (tabs.length && back.y >= tabs[0].y) faults.push("Back is not above the tabs");
  }
  if (more && (more.x < left || more.y < sideTop - 1 || (tabs.length && more.b > tabs[0].y))) faults.push(`the menu button at ${JSON.stringify(more)}`);
  return { faults };
}

export default async function run(browser, { BASE, PASS, SHOTS }) {
  const errors = [];
  for (const size of SIZES) {
    const ctx = await browser.newContext({ viewport: { width: size.width, height: size.height }, hasTouch: true, isMobile: true });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`${size.name}: pageerror: ${e}`));
    const r = size.safe[1];
    await page.addInitScript(plant, CSS(size.safe));
    await page.goto(BASE);
    await page.fill("div.setup input", PASS);
    await page.press("div.setup input", "Enter");
    await page.waitForSelector("#homeBody .shelf-grid", { timeout: 120000 });
    const look = async (where) => {
      await page.waitForTimeout(700);
      const hits = r ? await page.evaluate(under, r) : [];
      const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      let col = null;
      if (size.column) col = await page.evaluate(column, [r, size.clock]);
      else if (await page.evaluate(() => document.body.classList.contains("side"))) errors.push(`${size.name}, ${where}: the open screen upright took a column (it keeps the usual bars)`);
      console.log(`  duo ${size.name}, ${where}: ${hits.length} in the column${hits.length ? ": " + hits.slice(0, 12).join(" ") : ""}; ${over}px wider than the screen${col ? `; column: ${col.faults.length ? col.faults.join("; ") : "in place"}` : ""}`);
      if (hits.length) errors.push(`${size.name}, ${where}: in the right-hand column: ${hits.slice(0, 12).join(" ")}`);
      if (over > 1) errors.push(`${size.name}, ${where}: the page is ${over}px wider than the screen`);
      if (col?.faults.length) errors.push(`${size.name}, ${where}: ${col.faults.join("; ")}`);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}duo-${size.width}-${where.replace(/\W+/g, "-")}.png` });
    };
    await look("the Library");
    const alma = await page.evaluate(async () => (await GL.api("search", { q: "Alma 32:21", limit: 1 })).jump.doc_id);
    await page.evaluate((id) => GL.openDoc(id), alma);
    await page.waitForSelector("#reader .doc .verse", { timeout: 15000 });
    await look("a chapter");
    if (size.column) {
      // the column's menu opens beside its button, on the screen and out of the column
      const mb = await page.locator("#reader > .reader-bar .size-pop-btn").boundingBox().catch(() => null);
      if (mb) {
        await page.touchscreen.tap(mb.x + mb.width / 2, mb.y + mb.height / 2);
        await page.waitForTimeout(300);
        const m = await page.evaluate(() => { const e = document.querySelector("#reader .size-menu:not([hidden])"); if (!e) return null; const r = e.getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top), b: Math.round(r.bottom) }; });
        if (!m) errors.push(`${size.name}: the column's menu did not open`);
        else if (m.l < 0 || m.r > size.width - r + 1 || m.t < 0 || m.b > size.height) errors.push(`${size.name}: the column's menu is off the screen or in the column: ${JSON.stringify(m)}`);
        await page.touchscreen.tap(mb.x + mb.width / 2, mb.y + mb.height / 2); await page.waitForTimeout(300); // its button again closes it
        if (await page.evaluate(() => !!document.querySelector("#reader .size-menu:not([hidden])"))) errors.push(`${size.name}: the column's menu did not close from its button`);
      } else errors.push(`${size.name}: no menu button in the column`);
    }
    await page.evaluate(() => document.querySelector("#reader .doc a.study-note-ref")?.scrollIntoView({ block: "center" }));
    await page.waitForTimeout(700); // the page's place settles first (CLAUDE.md, Placing a page)
    const fn = await page.locator("#reader .doc a.study-note-ref").first().boundingBox().catch(() => null);
    if (fn) {
      await page.touchscreen.tap(fn.x + fn.width / 2, fn.y + fn.height / 2);
      await page.waitForSelector("#sheet:not([hidden]) .fn-page", { timeout: 5000 }).catch(() => errors.push(`${size.name}: a footnote tap opened no pop-up`));
      await look("a footnote");
      await page.evaluate(() => document.querySelector("#sheet .close")?.click()); await page.waitForTimeout(600);
    } else errors.push(`${size.name}: no footnote marker in Alma 32`);
    if (!(await page.isVisible("#q"))) { await page.click("#searchTab"); await page.waitForTimeout(400); }
    await page.fill("#q", "faith");
    await page.press("#q", "Enter");
    await page.waitForSelector("#list .hit", { timeout: 20000 }).catch(() => errors.push(`${size.name}: no search results`));
    await look("search results");
    await ctx.close();
  }

  // Folding: a verse he came to stays in view as the Duo opens and turns, before any scroll of his
  // own (Apple: "Avoid extreme layout changes as people fold the device").
  {
    const ctx = await browser.newContext({ viewport: { width: 466, height: 678 }, hasTouch: true, isMobile: true });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`folding: pageerror: ${e}`));
    await page.addInitScript(plant, CSS(SIZES[0].safe));
    await page.goto(BASE);
    await page.fill("div.setup input", PASS);
    await page.press("div.setup input", "Enter");
    await page.waitForSelector("#homeBody .shelf-grid", { timeout: 120000 });
    if (!(await page.isVisible("#q"))) { await page.click("#searchTab"); await page.waitForTimeout(400); }
    await page.fill("#q", "Alma 32:30"); await page.press("#q", "Enter");
    await page.waitForSelector("#reader .doc #p30", { timeout: 15000 });
    await page.waitForTimeout(2200); // the place is set and has settled
    const where = () => page.evaluate(() => { const v = document.querySelector("#reader .doc #p30"); const r = v.getBoundingClientRect(); return { top: Math.round(r.top), h: innerHeight }; });
    for (const s of [SIZES[1], SIZES[2], SIZES[0]]) {
      await page.evaluate((css) => { document.getElementById("duo-safe").textContent = css; }, CSS(s.safe));
      await page.setViewportSize({ width: s.width, height: s.height });
      await page.waitForTimeout(1500);
      const w = await where();
      console.log(`  duo folding to ${s.name}: verse 30 at ${w.top} of ${w.h}`);
      if (w.top < 0 || w.top > w.h - 60) errors.push(`folding to ${s.name}: verse 30 went out of view (top ${w.top} of ${w.h})`);
    }
    await ctx.close();
  }
  return errors;
}
