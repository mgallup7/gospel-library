// fullscreen: one button to the page alone and one straight back, the same verse at the top;
// and the line between the list and the page, dragged, kept, and put back with a double tap.
export default async function run(browser, { BASE, PASS, SHOTS }) {
  const errors = [];
  const check = (c, m) => { if (!c) errors.push(m); };
  for (const [name, viewport] of [["ipad", { width: 1180, height: 820 }], ["iphone", { width: 393, height: 852 }]]) {
    const ctx = await browser.newContext({ viewport, hasTouch: true });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`${name} pageerror: ${e}`));
    await page.goto(BASE);
    await page.fill("div.setup input", PASS); await page.press("div.setup input", "Enter");
    await page.waitForSelector("#homeBody .shelf-grid", { timeout: 120000 });
    await page.evaluate(async () => { const d = await GL.api("doc", { uri: "/scriptures/bofm/alma/32" }); GL.openDoc(d.id, "p21"); });
    await page.waitForSelector("#reader .doc #p21"); await page.waitForTimeout(900);
    const tapEl = async (sel) => {
      const at = await page.evaluate((sel) => { const x = [...document.querySelectorAll(sel)].find((x) => x.offsetWidth); if (!x) return null; const r = x.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2, r.width, r.height, r.right, r.top]; }, sel);
      if (!at) { errors.push(`${name}: nothing to tap for ${sel}`); return null; }
      await page.touchscreen.tap(at[0], at[1]); await page.waitForTimeout(450); return at;
    };
    const st = () => page.evaluate(() => {
      const vis = (sel) => { const x = document.querySelector(sel); return !!(x && x.offsetWidth && x.offsetHeight); };
      const doc = document.querySelector("#reader .doc").getBoundingClientRect();
      let top = null;
      for (const v of document.querySelectorAll("#reader .doc p.verse")) { const r = v.getBoundingClientRect(); if (r.bottom > 30) { top = { id: v.id, y: Math.round(r.top) }; break; } }
      // the verse the eye is on: the first one wholly on screen
      let eye = null;
      for (const v of document.querySelectorAll("#reader .doc p.verse")) { const r = v.getBoundingClientRect(); if (r.top >= 60) { eye = { id: v.id, y: Math.round(r.top) }; break; } }
      return { fs: document.body.classList.contains("fs"), tabs: vis("#tabs"), bar: vis("header.bar"), list: vis("#list"), readerBar: vis("#reader > .reader-bar"), out: vis(".fs-out"),
        docLeft: Math.round(doc.left), docW: Math.round(doc.width), readerW: Math.round(document.querySelector("#reader").getBoundingClientRect().width), top, eye, hash: location.hash, scrollX: document.documentElement.scrollWidth - innerWidth };
    });
    // in
    const before = await st();
    const way = name === "ipad" ? "#tabs .fs-rail" : "#reader .reader-bar .fs-btn"; // the rail on an iPad, the page's bar on a phone
    const btn = await tapEl(way);
    check(btn && btn[2] >= 36 && btn[3] >= 36, `${name}: the full screen button is a real target (${btn})`);
    let s = await st();
    check(s.fs && !s.tabs && !s.bar && !s.readerBar && s.out, `${name}: full screen leaves the page alone on the screen (${JSON.stringify(s)})`);
    if (name === "ipad") check(!s.list && s.readerW >= viewport.width - 2, `${name}: the list and the rail are gone and the page has the whole width (${s.readerW})`);
    check(s.eye && before.eye && s.eye.id === before.eye.id && Math.abs(s.eye.y - before.eye.y) <= 60, `${name}: the verse he was on is still there (${JSON.stringify(before.eye)} to ${JSON.stringify(s.eye)})`);
    check(s.hash === before.hash && s.scrollX <= 0, `${name}: full screen is not a place of its own (${s.hash})`);
    await page.screenshot({ path: `${SHOTS}fullscreen-${name}-in.png` });
    // the way out sits where the way in was, and a footnote still opens in full screen
    const out = await page.evaluate(() => { const r = document.querySelector(".fs-out").getBoundingClientRect(); return { right: Math.round(innerWidth - r.right), top: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }; });
    check(out.w >= 44 && out.h >= 44 && out.right <= 16 && out.top <= 16, `${name}: the way out is a 44pt button in the top corner (${JSON.stringify(out)})`);
    await page.evaluate(() => (document.querySelector("#reader").scrollHeight > document.querySelector("#reader").clientHeight + 4 ? document.querySelector("#reader") : document.scrollingElement).scrollBy(0, 300));
    await page.waitForTimeout(400);
    const mid = await st();
    await tapEl(".fs-out");
    s = await st();
    check(!s.fs && s.tabs && s.readerBar && !s.out, `${name}: one tap brings everything back (${JSON.stringify(s)})`);
    if (name === "ipad") check(s.list && s.docLeft === before.docLeft, `${name}: the list is back where it was (${s.docLeft} and ${before.docLeft})`);
    check(s.eye && mid.eye && Math.abs(Number(s.eye.id.slice(1)) - Number(mid.eye.id.slice(1))) <= 2, `${name}: and the place read to in full screen is kept (${JSON.stringify(mid.eye)} to ${JSON.stringify(s.eye)})`);
    // Escape leaves it too; leaving the page ends it
    await tapEl(way);
    await page.keyboard.press("Escape"); await page.waitForTimeout(300);
    check(!(await st()).fs, `${name}: Escape leaves full screen`);
    await tapEl(way);
    await page.goBack(); await page.waitForTimeout(700);
    check(!(await page.evaluate(() => document.body.classList.contains("fs") && document.querySelector("#reader").hidden)), `${name}: full screen does not outlive the page`);

    if (name === "ipad") {
      // the line between the list and the page
      await page.evaluate(async () => { const d = await GL.api("doc", { uri: "/scriptures/bofm/alma/32" }); GL.openDoc(d.id, "p21"); });
      await page.waitForSelector("#reader .doc #p21"); await page.waitForTimeout(900);
      const geo = () => page.evaluate(() => { const l = document.querySelector("#list").getBoundingClientRect(), d = document.querySelector(".ld-div"), g = document.querySelector(".ld-grip").getBoundingClientRect(); return { listW: Math.round(l.width), listRight: Math.round(l.right), shown: !d.hidden && !!g.width, gripX: Math.round(g.left + g.width / 2), gripY: Math.round(g.top + g.height / 2), kept: JSON.parse(localStorage.getItem(Object.keys(localStorage).find((k) => /listWidth/.test(k)) || "x") || "null") }; });
      let g = await geo();
      const usual = g.listW;
      check(g.shown && Math.abs(g.gripX - g.listRight) <= 3, `ipad: the line between the list and the page has a grip on it (${JSON.stringify(g)})`);
      const eye0 = (await st()).eye;
      const cdp = await ctx.newCDPSession(page);
      const drag = async (x0, x1, y) => {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: x0, y }] });
        for (let i = 1; i <= 8; i++) { await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x0 + (x1 - x0) * i / 8, y }] }); await page.waitForTimeout(30); }
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }); await page.waitForTimeout(400);
      };
      await drag(g.gripX, g.gripX + 160, g.gripY);
      g = await geo();
      check(Math.abs(g.listW - (usual + 160)) <= 4 && g.kept === g.listW, `ipad: dragging it right widens the list and that is kept (${usual} to ${g.listW}; kept ${g.kept})`);
      const eye1 = (await st()).eye;
      check(eye0 && eye1 && Math.abs(Number(eye1.id.slice(1)) - Number(eye0.id.slice(1))) <= 1, `ipad: the page keeps its verse while the line moves (${JSON.stringify(eye0)} to ${JSON.stringify(eye1)})`);
      await page.screenshot({ path: `${SHOTS}fullscreen-ipad-divider.png` });
      await drag(g.gripX, 40, g.gripY);
      g = await geo();
      check(g.listW >= 278 && g.listW <= 284, `ipad: the list does not go narrower than it can be used (${g.listW})`);
      await page.reload(); await page.waitForFunction(() => window.GL?.ready, null, { timeout: 30000 }); await page.waitForTimeout(1200);
      g = await geo();
      check(g.listW >= 278 && g.listW <= 284, `ipad: where it was left is kept over a reload (${g.listW})`);
      await page.touchscreen.tap(g.gripX, g.gripY); await page.waitForTimeout(120); await page.touchscreen.tap(g.gripX, g.gripY); await page.waitForTimeout(500);
      g = await geo();
      check(Math.abs(g.listW - usual) <= 2, `ipad: a double tap puts the line back (${g.listW} and ${usual})`);
      // not there with nothing to divide
      await page.goto(BASE + "#"); await page.waitForTimeout(900);
      check(!(await page.evaluate(() => { const d = document.querySelector(".ld-div"); return !d.hidden && !!d.offsetHeight; })), "ipad: no line where there is only the list");
      check(await page.evaluate(() => document.querySelector("#tabs .fs-rail").disabled), "ipad: with no page open, Full in the rail is off");
    } else {
      check(await page.evaluate(() => { const d = document.querySelector(".ld-div"); return !d || d.hidden || !d.offsetHeight; }), "iphone: no line to drag on a phone");
    }
    await ctx.close();
  }
  return errors;
}
