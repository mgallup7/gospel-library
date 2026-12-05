// footnote-place: from a footnote's pop-up, Open lands ON the verse the reference names (in
// view, not at the foot of the chapter), and Back (the system's and the button in the bar) puts
// the first chapter exactly where it was. Checked a moment after and again once the page has
// settled, because a late layout can move a page that first landed right. It reports numbers
// only, so it can run against the real library in the WebKit job. (Needs footnotes in Alma 32.)
export default async function run(browser, { BASE, PASS }) {
  const errors = [];
  const check = (c, m) => { if (!c) errors.push(m); };
  const say = (...a) => { if (process.env.GOSPEL_VERBOSE) console.log("   ", ...a); };
  for (const [name, viewport] of [["phone", { width: 393, height: 852 }], ["ipad", { width: 1180, height: 820 }], ["ipad-tall", { width: 820, height: 1180 }]]) {
    const ctx = await browser.newContext({ viewport, hasTouch: true });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`${name}: pageerror: ${e}`));
    await page.goto(BASE);
    await page.fill("div.setup input", PASS); await page.press("div.setup input", "Enter");
    await page.waitForSelector("#homeBody .shelf-grid", { timeout: 600000 });
    const tap = async (loc) => { const b = await loc.boundingBox(); await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2); };
    const where = () => page.evaluate(() => {
      const d = document.querySelector("#reader .doc"), p = d?.closest(".pane");
      const t = document.querySelector("#reader .doc .is-target"), r = t?.getBoundingClientRect();
      const bar = document.querySelector("#reader .reader-bar")?.getBoundingClientRect();
      return { y: Math.round((p?.scrollTop || 0) + window.scrollY), most: Math.round(Math.max((p?.scrollHeight || 0) - (p?.clientHeight || 0), document.documentElement.scrollHeight - innerHeight)),
        target: t ? t.id : null, top: r ? Math.round(r.top) : null, bottom: r ? Math.round(r.bottom) : null, bar: bar ? Math.round(bar.bottom) : 0, vh: innerHeight, doc: (location.hash.match(/doc=(\d+)/) || [])[1] || null, sheet: !document.querySelector("#sheet").hidden };
    });
    // [the verse to start from, the footnote, which reference in it (0 = the first), by which Back]
    for (const [ref, note, chip, how] of [["Alma 32:13", "note13_b", 1, "system"], ["Alma 32:41", "note41_a", 0, "button"], ["Alma 32:13", "note13_b", 2, "button"]]) {
      // (no reload between cases: starting the library again is slow in WebKit and is not what is tested)
      if (await page.evaluate(() => !document.querySelector("#sheet").hidden)) { await page.evaluate(() => document.querySelector("#sheet .close")?.click()); await page.waitForTimeout(600); }
      if (!(await page.isVisible("#q"))) await tap(page.locator("#searchTab"));
      await page.fill("#q", ref); await page.press("#q", "Enter");
      await page.waitForSelector("#reader .doc .verse", { timeout: 30000 }); await page.waitForTimeout(1200);
      const sel = `#reader .doc a.study-note-ref[href$="#${note}"]`;
      if (!(await page.locator(sel).count())) { console.log(`footnote-place ${name}: skipped ${ref}, no footnote ${note} in this library`); continue; }
      const tag = `${name} ${ref} ref ${chip + 1} (${how})`;
      await page.evaluate((s) => document.querySelector(s).scrollIntoView({ block: "center" }), sel); await page.waitForTimeout(500);
      const w0 = await where();
      await tap(page.locator(sel).first()); await page.waitForTimeout(900);
      if (chip) { await page.evaluate((i) => document.querySelectorAll(".fn-chip")[i]?.click(), chip); await page.waitForTimeout(900); }
      const wants = await page.evaluate(() => { const b = document.querySelector(".fn-page:not([inert]) .peek-row .primary"); return b ? b.textContent : null; });
      if (!wants) { check(false, `${tag}: the pop-up should offer Open`); continue; }
      await tap(page.locator(".fn-page:not([inert]) .peek-row .primary"));
      for (const wait of [700, 2500]) {
        await page.waitForTimeout(wait);
        const w = await where();
        say(tag, "after Open", wait, JSON.stringify(w));
        check(!w.sheet && w.doc && w.doc !== w0.doc, `${tag}: Open should show the other page (${JSON.stringify(w)})`);
        if (w.target) check(w.top >= w.bar - 4 && w.bottom <= w.vh + 4 || (w.top >= w.bar - 4 && w.top < w.vh * 0.6), `${tag}: ${wait} ms after Open the verse should be in view (verse top ${w.top}, bar ${w.bar}, screen ${w.vh}, scrolled ${w.y} of ${w.most})`);
        else check(w.y < 40, `${tag}: ${wait} ms after Open a page with no verse to aim at should be at its top (scrolled ${w.y} of ${w.most})`);
      }
      if (how === "system") await page.goBack(); else await tap(page.locator("#reader .reader-bar .trail-back"));
      for (const wait of [900, 2500]) {
        await page.waitForTimeout(wait);
        const w = await where();
        say(tag, "after Back", wait, JSON.stringify(w), "was", w0.y);
        if (wait === 900 && !w.bar) continue; // the chapter is still being fetched (a slow machine): judged at the second look
        check(w.doc === w0.doc, `${tag}: Back should return to the first chapter (${w.doc}, ${w0.doc})`);
        check(Math.abs(w.y - w0.y) < 40, `${tag}: ${wait} ms after Back the chapter should be where it was (was ${w0.y}, now ${w.y} of ${w.most})`);
      }
    }
    // A chase one level down inside the pop-up, then Open, then Back: the note that comes back
    // is the page's own (13b), not whichever note of this page shares the deeper note's id.
    {
      if (await page.evaluate(() => !document.querySelector("#sheet").hidden)) { await page.evaluate(() => document.querySelector("#sheet .close")?.click()); await page.waitForTimeout(600); }
      if (!(await page.isVisible("#q"))) await tap(page.locator("#searchTab"));
      await page.fill("#q", "Alma 32:13"); await page.press("#q", "Enter");
      await page.waitForSelector("#reader .doc .verse", { timeout: 30000 }); await page.waitForTimeout(1200);
      const sel = '#reader .doc a.study-note-ref[href$="#note13_b"]';
      if (await page.locator(sel).count()) {
        await page.evaluate((x) => document.querySelector(x).scrollIntoView({ block: "center" }), sel); await page.waitForTimeout(500);
        await tap(page.locator(sel).first()); await page.waitForTimeout(900);
        const deeper = page.locator(".fn-page:not([inert]) [data-note]").first();
        if (await deeper.count()) {
          await tap(deeper); await page.waitForTimeout(900);
          const open = page.locator(".fn-page:not([inert]) .peek-row .primary");
          if (await open.count()) {
            await tap(open.first()); await page.waitForTimeout(1500);
            await page.goBack(); await page.waitForTimeout(2500);
            const mark = await page.evaluate(() => (document.querySelector("#sheet").hidden ? "(no pop-up)" : document.querySelector(".fn-mark")?.textContent || ""));
            check(mark === "13b", `${name}: after a chase and Open, Back should bring back the page's own note 13b, not "${mark}"`);
          } else console.log(`footnote-place ${name}: the deeper note offers no Open here; the chase return is not tried`);
        } else console.log(`footnote-place ${name}: no footnoted word in the shown verse; the chase return is not tried`);
      }
    }
    await ctx.close();
  }
  return errors;
}
