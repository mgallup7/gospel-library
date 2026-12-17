// duo: the iPhone Duo keeps a strip down the right edge of each screen for the clock, the camera
// and the Dock (84 points on the front screen, read from the simulator in native.yml; its
// safe-area inset on the right). Nothing a person reads or taps may sit under it: on the front
// screen, on the open screen held upright (the phone's layout, wider), and on the open screen on
// its side (the iPad's two panes). The insets are set the way env() would give them, through the
// app's own --safe-* variables. Only class names and numbers are printed, never page text.
const SIZES = [
  { name: "front screen", width: 466, height: 678, safe: [0, 84, 34, 0] },
  { name: "open, upright", width: 626, height: 890, safe: [0, 84, 20, 0] },
  { name: "open, on its side", width: 890, height: 626, safe: [0, 84, 20, 0] },
];

// every word and control on the screen whose right edge runs into the strip
function under(stripW) {
  const edge = innerWidth - stripW + 1, out = [];
  // what a scroller or a clipping box hides past its own edge is not on the screen (the shelves to
  // search scroll sideways in a row that ends before Filters)
  const clipRight = (e) => { let right = Infinity; for (let n = e.parentElement; n && n !== document.body; n = n.parentElement) { const ox = getComputedStyle(n).overflowX; if (ox !== "visible") right = Math.min(right, n.getBoundingClientRect().right); } return right; };
  const seenIn = (r, e) => r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && Math.min(r.right, clipRight(e)) > edge && r.left < innerWidth;
  const shown = (e) => { for (let n = e; n && n.nodeType === 1; n = n.parentElement) { const cs = getComputedStyle(n); if (cs.display === "none" || cs.visibility === "hidden" || +cs.opacity === 0) return false; } return true; };
  const name = (e) => (e.parentElement?.classList[0] ? e.parentElement.classList[0] + ">" : "") + e.tagName.toLowerCase() + (e.id ? "#" + e.id : "") + (e.classList.length ? "." + [...e.classList].slice(0, 2).join(".") : "");
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, { acceptNode: (t) => (t.textContent.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT) });
  for (let t; (t = walker.nextNode());) {
    const r = document.createRange(); r.selectNodeContents(t);
    if ([...r.getClientRects()].some((x) => seenIn(x, t)) && shown(t.parentElement)) out.push(name(t.parentElement));
  }
  for (const e of document.querySelectorAll("button, a[href], input, [role=button], [role=tab], svg")) {
    if (seenIn(e.getBoundingClientRect(), e) && shown(e)) out.push(name(e));
  }
  return [...new Set(out)];
}

export default async function run(browser, { BASE, PASS, SHOTS }) {
  const errors = [];
  for (const size of SIZES) {
    const ctx = await browser.newContext({ viewport: { width: size.width, height: size.height }, hasTouch: true, isMobile: true });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`${size.name}: pageerror: ${e}`));
    const [t, r, b, l] = size.safe;
    await page.addInitScript((css) => {
      const put = () => { const s = document.createElement("style"); s.textContent = css; document.head.append(s); };
      if (document.head) put(); else document.addEventListener("DOMContentLoaded", put);
    }, `:root { --safe-top: ${t}px !important; --safe-right: ${r}px !important; --safe-bottom: ${b}px !important; --safe-left: ${l}px !important; }`);
    await page.goto(BASE);
    await page.fill("div.setup input", PASS);
    await page.press("div.setup input", "Enter");
    await page.waitForSelector("#homeBody .shelf-grid", { timeout: 120000 });
    const look = async (where) => {
      await page.waitForTimeout(700);
      const hits = await page.evaluate(under, r);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      console.log(`  duo ${size.name}, ${where}: ${hits.length} under the strip${hits.length ? ": " + hits.slice(0, 12).join(" ") : ""}; ${over}px wider than the screen`);
      if (hits.length) errors.push(`${size.name}, ${where}: under the right-hand strip: ${hits.slice(0, 12).join(" ")}`);
      if (over > 1) errors.push(`${size.name}, ${where}: the page is ${over}px wider than the screen`);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}duo-${size.width}-${where.replace(/\W+/g, "-")}.png` });
    };
    await look("the Library");
    const alma = await page.evaluate(async () => (await GL.api("search", { q: "Alma 32:21", limit: 1 })).jump.doc_id);
    await page.evaluate((id) => GL.openDoc(id), alma);
    await page.waitForSelector("#reader .doc .verse", { timeout: 15000 });
    await look("a chapter");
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
  return errors;
}
