// footnote-oneback: one Back per page in a chase across chapters. Open from a note in Alma 32,
// then Open again from a note on the chapter that brought up: Back from the third chapter returns
// to the second with no note over it; the next Back returns to Alma 32 with its note up (the page
// where the chase began); one more closes that note. (Needs real footnotes in Alma 32.)
export default async function run(browser, { BASE, PASS }) {
  const errors = [];
  const check = (c, m) => { if (!c) errors.push(m); };
  for (const [name, viewport] of [["phone", { width: 393, height: 852 }], ["ipad", { width: 1180, height: 820 }]]) {
    const ctx = await browser.newContext({ viewport, hasTouch: true });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`${name}: pageerror: ${e}`));
    await page.goto(BASE);
    await page.fill("div.setup input", PASS); await page.press("div.setup input", "Enter");
    await page.waitForSelector("#homeBody .shelf-grid", { timeout: 120000 });
    if (!(await page.isVisible("#q"))) { const t = await page.locator("#searchTab").boundingBox(); await page.touchscreen.tap(t.x + t.width / 2, t.y + t.height / 2); }
    await page.fill("#q", "Alma 32:13"); await page.press("#q", "Enter");
    await page.waitForSelector("#reader .doc .verse", { timeout: 20000 }); await page.waitForTimeout(900);
    if (!(await page.locator('#reader .doc a.study-note-ref[href$="#note13_b"]').count())) { console.log(`footnote-oneback ${name}: skipped, the test library has no footnotes in Alma 32`); await ctx.close(); continue; }
    const sheet = () => page.evaluate(() => ({ open: !document.querySelector("#sheet").hidden, count: document.querySelector(".fn-count")?.textContent || "", hash: location.hash }));
    const tapBox = async (b) => { await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2); };
    const openShown = async () => {
      const before = await page.evaluate(() => location.hash);
      await page.waitForSelector(".fn-page:not([inert]) .peek-row .primary", { timeout: 8000 });
      await tapBox(await page.locator(".fn-page:not([inert]) .peek-row .primary").boundingBox());
      await page.waitForFunction((h) => document.querySelector("#sheet").hidden && location.hash !== h && document.querySelector("#reader .doc .verse"), before, { timeout: 15000 }).catch(() => {});
      await page.waitForTimeout(900);
    };
    // first chapter: the note on "endureth", its second reference, Open
    await page.evaluate(() => document.querySelector('#reader .doc a.study-note-ref[href$="#note13_b"]').scrollIntoView({ block: "center" })); await page.waitForTimeout(700);
    await tapBox(await page.locator('#reader .doc a.study-note-ref[href$="#note13_b"]').first().boundingBox()); await page.waitForTimeout(800);
    await page.evaluate(() => document.querySelectorAll(".fn-chip")[1].click()); await page.waitForTimeout(900);
    const a = await sheet();
    await openShown();
    const b = await sheet();
    check(!b.open && b.hash !== a.hash, `${name}: Open goes to a second chapter (${b.hash})`);
    // second chapter: a note on the verse landed on (or the first in view), Open again
    const ref = await page.evaluate(() => {
      const bar = document.querySelector("#reader .reader-bar")?.getBoundingClientRect().bottom || 0;
      const all = [...document.querySelectorAll("#reader .doc a.study-note-ref")];
      const seen = all.find((x) => { const r = x.getBoundingClientRect(); return r.top > bar + 8 && r.bottom < innerHeight - 220 && r.left > 0; });
      return seen ? seen.getAttribute("href").split("#").pop() : null;
    });
    if (!ref) { errors.push(`${name}: no footnoted word in view on the second chapter`); await ctx.close(); continue; }
    await tapBox(await page.locator(`#reader .doc a.study-note-ref[href$="#${ref}"]`).first().boundingBox()); await page.waitForTimeout(900);
    // a reference that opens a page of the library (not one that leads back onto the trail)
    const hasOpen = await page.locator(".fn-page:not([inert]) .peek-row .primary").count();
    if (!hasOpen) { const n = await page.locator(".fn-chip").count(); for (let i = 1; i < n; i++) { await page.evaluate((k) => document.querySelectorAll(".fn-chip")[k].click(), i); await page.waitForTimeout(900); if (await page.locator(".fn-page:not([inert]) .peek-row .primary").count()) break; } }
    await openShown();
    const c = await sheet();
    check(!c.open && c.hash !== b.hash && c.hash !== a.hash, `${name}: Open from the second chapter goes to a third (${c.hash})`);
    // Back once: the second chapter, no note over it
    await page.goBack(); await page.waitForTimeout(1500);
    const d = await sheet();
    check(d.hash === b.hash && !d.open, `${name}: one Back returns to the second chapter with no note up (${JSON.stringify(d)})`);
    // Back again: the chapter the chase began in, with its note up where it was left
    await page.goBack();
    await page.waitForFunction(() => !document.querySelector("#sheet").hidden, null, { timeout: 15000 }).catch(() => {});
    const e = await sheet();
    check(e.hash === a.hash && e.open && e.count === a.count, `${name}: the next Back returns to the first chapter with its note up (${JSON.stringify(a)} then ${JSON.stringify(e)})`);
    // and one more puts the note down, staying in the chapter
    await page.goBack(); await page.waitForTimeout(800);
    const f = await sheet();
    check(f.hash === a.hash && !f.open, `${name}: one more Back closes that note (${JSON.stringify(f)})`);
    await ctx.close();
  }
  return errors;
}
