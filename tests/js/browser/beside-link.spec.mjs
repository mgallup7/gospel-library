// beside-link: two parallel chapters side by side move together, verse beside verse; one tap
// lets them go their own ways; unrelated pages are never tied. Also: the main page keeps its
// verse when the second page comes and goes, and a small window is not offered a third.
export default async function run(browser, { BASE, PASS, SHOTS }) {
  const errors = [];
  const check = (c, m) => { if (!c) errors.push(m); };
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 }, hasTouch: true });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(`pageerror: ${e}`));
  await page.goto(BASE);
  await page.fill("div.setup input", PASS); await page.press("div.setup input", "Enter");
  await page.waitForSelector("#homeBody .shelf-grid", { timeout: 120000 });
  const ids = await page.evaluate(async () => { const g = async (uri) => (await GL.api("doc", { uri }))?.id || null; return { isa: await g("/scriptures/ot/isa/53"), mos: await g("/scriptures/bofm/mosiah/14"), alma: await g("/scriptures/bofm/alma/32"), heb: await g("/scriptures/nt/heb/11") }; });
  if (!ids.isa || !ids.mos) { console.log("beside-link: this test library lacks Isaiah 53 or Mosiah 14; not tried"); await ctx.close(); return errors; }
  const tops = () => page.evaluate(() => {
    const rd = document.querySelector("#reader"), edgeR = rd.getBoundingClientRect().top + rd.querySelector(".reader-bar").offsetHeight;
    const sc = document.querySelector("#beside .bs-scroll"), edgeP = sc.getBoundingClientRect().top;
    const first = (root, edge) => { for (const v of root.querySelectorAll(".doc p.verse[id]")) { const r = v.getBoundingClientRect(); if (r.bottom > edge + 1) return { id: v.id, share: r.top >= edge ? 0 : (edge - r.top) / r.height, gap: Math.round(r.top - edge) }; } return null; };
    return { reader: first(rd, edgeR), pane: first(sc, edgeP), paneEnd: sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 2, readerEnd: rd.scrollTop + rd.clientHeight >= rd.scrollHeight - 2, link: document.querySelector("#beside .bs-link")?.getAttribute("aria-pressed") ?? null, twin: !!document.querySelector("#reader .twin-wrap")?.offsetHeight };
  });
  // level, or one side has no more page to give (the two chapters are not the same length)
  const level = (t) => t.paneEnd || t.readerEnd || (t.reader && t.pane && t.reader.id === t.pane.id && Math.abs(t.reader.share - t.pane.share) < 0.2);
  await page.evaluate((id) => GL.openDoc(id), ids.isa); await page.waitForSelector("#reader .doc p.verse"); await page.waitForTimeout(700);
  // the main page keeps its verse when the second page comes
  await page.evaluate(() => { document.querySelector("#reader").scrollTop = 520; }); await page.waitForTimeout(400);
  const before = await page.evaluate(() => { const rd = document.querySelector("#reader"), edge = rd.getBoundingClientRect().top + rd.querySelector(".reader-bar").offsetHeight; for (const v of rd.querySelectorAll(".doc p.verse[id]")) { const r = v.getBoundingClientRect(); if (r.bottom > edge + 1) return { id: v.id, gap: Math.round(r.top - edge) }; } return null; });
  await page.evaluate((id) => Beside.open(id), ids.mos);
  await page.waitForSelector("#beside .doc p.verse"); await page.waitForTimeout(900);
  let t = await tops();
  check(before && t.reader && t.reader.id === before.id && Math.abs(t.reader.gap - before.gap) <= 3, `the main page should keep its verse when the second page opens (${JSON.stringify(before)} to ${JSON.stringify(t.reader)})`);
  check(t.link === "true" && !t.twin, `a parallel pair is linked from the start, and the strip offering it is gone (${JSON.stringify(t)})`);
  // scroll the main page: the second follows, verse beside verse
  for (const y of [150, 300, 450, 600]) {
    await page.evaluate((y) => { document.querySelector("#reader").scrollTop = y; }, y); await page.waitForTimeout(450);
    t = await tops();
    if (y <= 300) check(!t.paneEnd && t.reader.id === t.pane.id, `the pair should still be mid-page at ${y} for this test to mean anything (${JSON.stringify(t)})`);
    check(level(t), `with the main page at ${y} the second page should show the same verse at the same height (${JSON.stringify(t)})`);
  }
  // and the other way
  await page.evaluate(() => { document.querySelector("#beside .bs-scroll").scrollTop = 250; }); await page.waitForTimeout(450);
  t = await tops();
  check(level(t), `scrolling the second page should bring the main page with it (${JSON.stringify(t)})`);
  await page.screenshot({ path: `${SHOTS}beside-link.png` });
  // one tap lets them go
  await page.tap("#beside .bs-link"); await page.waitForTimeout(250);
  const paneAt = (await tops()).pane;
  await page.evaluate(() => { document.querySelector("#reader").scrollTop = 0; }); await page.waitForTimeout(450);
  t = await tops();
  check(t.link === "false" && t.pane.id === paneAt.id && t.pane.gap === paneAt.gap, `with the link off the second page stays where it is (${JSON.stringify(paneAt)} to ${JSON.stringify(t.pane)})`);
  // unrelated pages are never tied
  if (ids.alma && ids.heb) {
    await page.evaluate((id) => GL.openDoc(id), ids.alma); await page.waitForTimeout(900);
    await page.evaluate((id) => Beside.open(id), ids.heb); await page.waitForFunction(() => /Hebrews 11/.test(document.querySelector("#beside .bs-title")?.textContent || ""), null, { timeout: 8000 }).catch(() => {}); await page.waitForTimeout(600);
    const p0 = (await tops()).pane;
    await page.evaluate(() => { document.querySelector("#reader").scrollTop = 1200; }); await page.waitForTimeout(450);
    t = await tops();
    check(t.link === null && t.pane.id === p0.id && t.pane.gap === p0.gap, `two unrelated pages are not tied together (${JSON.stringify(t)})`);
    // closing gives the main page its verse back too
    const r0 = t.reader;
    await page.evaluate(() => Beside.close()); await page.waitForTimeout(700);
    const r1 = await page.evaluate(() => { const rd = document.querySelector("#reader"), edge = rd.getBoundingClientRect().top + rd.querySelector(".reader-bar").offsetHeight; for (const v of rd.querySelectorAll(".doc p.verse[id]")) { const r = v.getBoundingClientRect(); if (r.bottom > edge + 1) return { id: v.id, gap: Math.round(r.top - edge) }; } return null; });
    check(r1 && r1.id === r0.id, `the main page should keep its verse when the second page closes (${JSON.stringify(r0)} to ${JSON.stringify(r1)})`);
  }
  await ctx.close();
  // a small window: the thirds would leave a page too thin, so only half is offered
  const small = await browser.newContext({ viewport: { width: 1024, height: 768 }, hasTouch: true });
  const p2 = await small.newPage();
  await p2.goto(BASE); await p2.fill("div.setup input", PASS); await p2.press("div.setup input", "Enter");
  await p2.waitForSelector("#homeBody .shelf-grid", { timeout: 120000 });
  await p2.evaluate((id) => GL.openDoc(id), ids.isa); await p2.waitForSelector("#reader .doc p.verse"); await p2.waitForTimeout(600);
  await p2.evaluate((id) => Beside.open(id), ids.mos); await p2.waitForSelector("#beside .doc p.verse"); await p2.waitForTimeout(700);
  const g = await p2.evaluate(() => { const r = document.querySelector(".bs-grab").getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });
  const cdp = await small.newCDPSession(p2);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: g[0], y: g[1] }] });
  for (let i = 1; i <= 6; i++) { await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: g[0] - 30 * i, y: g[1] }] }); await p2.waitForTimeout(30); }
  const stops = await p2.evaluate(() => [...document.querySelectorAll(".bs-track .bs-stop:not(.end) b")].map((b) => b.textContent));
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }); await p2.waitForTimeout(500);
  const w = await p2.evaluate(() => [Math.round(document.querySelector("#reader").getBoundingClientRect().width), Math.round(document.querySelector("#beside").getBoundingClientRect().width)]);
  check(stops.length >= 1 && !stops.includes("One third") && !stops.includes("Two thirds") && Math.min(...w) >= 340, `a 1024pt window should not offer a third (${JSON.stringify(stops)}; widths ${w})`);
  await small.close();
  return errors;
}
