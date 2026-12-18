// keep-place: he stays where he was (v91). On a phone and an iPad:
// 1. Reading Mark 5 at verse 25, showing the Greek keeps verse 25 where it was on the screen, and
//    hiding it again does the same (it used to jump to the top of the chapter, then somewhere else).
// 2. From a chapter, up to the book's chapters and up again to the Scriptures shelf: the book he
//    was reading is marked and in view (it used to open at Genesis). Alma too, far down the shelf.
// Prints numbers only.
import { box, readerTool } from "./helpers.mjs";

async function openRef(page, ref) {
  await box(page, ref); await page.press("#q", "Enter");
  await page.waitForTimeout(800);
  const jump = await page.$("#list .jump"); if (jump && await jump.isVisible()) await jump.click();
  await page.waitForSelector("#reader .doc", { timeout: 15000 });
  await page.waitForTimeout(2200); // the opening's hold on the verse is over
}
const topOf = (page, n) => page.evaluate((n) => {
  const p = [...document.querySelectorAll("#reader .doc p.verse")].find((x) => x.id === `p${n}` || parseInt(x.querySelector(".verse-number")?.textContent, 10) === n);
  return p ? Math.round(p.getBoundingClientRect().top) : null;
}, n);
const inView = (page, sel) => page.evaluate((sel) => {
  const n = [...document.querySelectorAll(sel)].find((x) => x.offsetParent);
  if (!n) return null;
  const r = n.getBoundingClientRect();
  return { text: n.textContent.trim(), top: Math.round(r.top), seen: r.top >= 0 && r.bottom <= innerHeight };
}, sel);

export default async function run(browser, { BASE, PASS }) {
  const errors = [];
  for (const viewport of [{ width: 393, height: 852 }, { width: 1180, height: 820 }]) {
    const tag = `${viewport.width}x${viewport.height}`;
    const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, hasTouch: true });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`${tag} pageerror: ${e}`));
    await page.goto(BASE);
    await page.fill("div.setup input", PASS);
    await page.press("div.setup input", "Enter");
    await page.waitForSelector("#homeBody .shelf-grid", { timeout: 120000 });
    await page.evaluate(() => { try { localStorage.removeItem("gospel.orig"); } catch (_) {} });

    // 1. the Greek, shown and hidden, at verse 25
    await openRef(page, "Mark 5:25");
    const v = 25;
    if (await page.$("#reader .orig")) { await readerTool(page, "Greek", "#reader .reader-bar .orig-btn"); await page.waitForTimeout(1200); }
    const before = await topOf(page, v);
    if (before == null) errors.push(`${tag}: Mark 5:25 not found`);
    else {
      await readerTool(page, "Greek", "#reader .reader-bar .orig-btn");
      await page.waitForSelector("#reader .orig .ow", { timeout: 15000 });
      await page.waitForTimeout(1200);
      const shown = await topOf(page, v);
      console.log(`${tag} Greek shown: verse 25 at ${before}, then ${shown}`);
      if (Math.abs(shown - before) > 24) errors.push(`${tag}: showing the Greek moved verse 25 from ${before} to ${shown}`);
      await readerTool(page, "Greek", "#reader .reader-bar .orig-btn");
      await page.waitForTimeout(1200);
      const hidden = await topOf(page, v);
      console.log(`${tag} Greek hidden: verse 25 at ${hidden}`);
      if (await page.$("#reader .orig")) errors.push(`${tag}: the Greek did not hide`);
      if (Math.abs(hidden - before) > 24) errors.push(`${tag}: hiding the Greek moved verse 25 from ${before} to ${hidden}`);
      // read on by hand to verse 34 (a quarter of the way down), then show the Greek: 34 stays
      await page.evaluate(() => {
        const p = document.querySelector("#reader .doc #p34"); if (!p) return;
        const pane = document.querySelector("#reader"); const scrolls = /auto|scroll/.test(getComputedStyle(pane).overflowY);
        const box = scrolls ? pane.getBoundingClientRect() : { top: 0, height: innerHeight };
        const dy = p.getBoundingClientRect().top - (box.top + box.height * 0.3);
        if (scrolls) pane.scrollTop += dy; else scrollBy(0, dy);
      });
      await page.waitForTimeout(700);
      const at34 = await topOf(page, 34);
      await readerTool(page, "Greek", "#reader .reader-bar .orig-btn");
      await page.waitForSelector("#reader .orig .ow", { timeout: 15000 });
      await page.waitForTimeout(1200);
      const then34 = await topOf(page, 34);
      console.log(`${tag} read on: verse 34 at ${at34}, Greek shown, then ${then34}`);
      if (at34 == null || Math.abs(then34 - at34) > 24) errors.push(`${tag}: showing the Greek moved verse 34 from ${at34} to ${then34}`);
      await readerTool(page, "Greek", "#reader .reader-bar .orig-btn"); await page.waitForTimeout(800);
    }

    // 2. up to the book, up to the shelf: the book he was reading is in view
    for (const [ref, book, ch] of [["Mark 5", "Mark", "5"], ["Alma 32", "Alma", "32"]]) {
      await openRef(page, ref);
      await page.click("#reader .reader-bar .crumb");
      await page.waitForSelector("#homeBody .chapters", { timeout: 15000 });
      await page.waitForTimeout(600);
      const c = await inView(page, "#homeBody .chapters button.on");
      console.log(`${tag} ${book} chapters: ${c ? `${c.text} marked, ${c.seen ? "in view" : `out of view at ${c.top}`}` : "none marked"}`);
      if (!c || c.text !== ch) errors.push(`${tag}: ${book}'s chapters do not mark chapter ${ch}`);
      else if (!c.seen) errors.push(`${tag}: ${book} ${ch} is marked but out of view`);
      await page.click("#homeBody .crumbs button");
      await page.waitForSelector("#homeBody .shelf .chip", { timeout: 15000 });
      await page.waitForTimeout(600);
      const s = await inView(page, "#homeBody .shelf .chip.on");
      console.log(`${tag} shelf: ${s ? `${s.text} marked, ${s.seen ? "in view" : `out of view at ${s.top}`}` : "none marked"}`);
      if (!s || s.text !== book) errors.push(`${tag}: the Scriptures shelf does not mark ${book}`);
      else if (!s.seen) errors.push(`${tag}: ${book} is marked on the shelf but out of view (at ${s.top})`);
    }
    await ctx.close();
  }
  return errors;
}
