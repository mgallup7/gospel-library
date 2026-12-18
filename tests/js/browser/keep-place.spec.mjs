// keep-place: he stays where he was (v91). On a phone and an iPad, and each a second time with the
// browser's own scroll anchoring turned off (Safari before 27 has none, and Chromium's would hide a fault):
// 1. Reading Mark 5 at verse 25, showing the Greek keeps verse 25 where it was on the screen, and
//    hiding it does the same (it used to jump to the top of the chapter, then somewhere else).
//    So does reading on by hand to verse 34, or back up to verse 22 with 25 still showing.
// 2. Larger and Smaller text keep the verse; turning the iPad (a new width) keeps it.
// 3. Back to a page after the text size changed on another page comes back to the verse.
// 4. From a chapter, up to the book's chapters and up again to the Scriptures shelf: the book he
//    was reading is marked and in view (it used to open at Genesis), and the book's heading names it.
// Prints numbers only.
import { box, readerTool } from "./helpers.mjs";

const NEAR = 24;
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
// scroll by hand (as a finger would leave it) so verse n sits at a share of the reading height
const putVerse = (page, n, share) => page.evaluate(([n, share]) => {
  const p = document.querySelector(`#reader .doc #p${n}`); if (!p) return;
  const pane = document.querySelector("#reader"); const scrolls = /auto|scroll/.test(getComputedStyle(pane).overflowY);
  const box = scrolls ? pane.getBoundingClientRect() : { top: 0, height: innerHeight };
  const dy = p.getBoundingClientRect().top - (box.top + box.height * share);
  if (scrolls) pane.scrollTop += dy; else scrollBy(0, dy);
}, [n, share]);
// the first verse that begins below the bars at the top
const firstInView = (page) => page.evaluate(() => {
  const pane = document.querySelector("#reader"); const scrolls = /auto|scroll/.test(getComputedStyle(pane).overflowY);
  let top = Math.max(scrolls ? pane.getBoundingClientRect().top : 0, document.querySelector("#reader .reader-bar")?.getBoundingClientRect().bottom || 0);
  const head = document.querySelector("header.bar"); if (!scrolls && head && getComputedStyle(head).position !== "static") top = Math.max(top, head.getBoundingClientRect().bottom);
  const v = [...document.querySelectorAll("#reader .doc p.verse")].find((p) => p.getBoundingClientRect().top >= top - 4);
  return v ? parseInt(v.id.slice(1), 10) : null;
});
const inView = (page, sel) => page.evaluate((sel) => {
  const n = [...document.querySelectorAll(sel)].find((x) => x.offsetParent);
  if (!n) return null;
  const r = n.getBoundingClientRect();
  return { text: n.textContent.trim(), top: Math.round(r.top), seen: r.top >= 0 && r.bottom <= innerHeight };
}, sel);
const greek = (page) => readerTool(page, "Greek", "#reader .reader-bar .orig-btn");
async function size(page, word) {
  const direct = await page.$(`#reader .reader-bar .size-btns button[aria-label="${word} text"]`);
  if (direct && await direct.isVisible()) { await direct.click(); return; }
  // the menu stays open for another step (Larger, Larger): it is opened only when it is shut
  if (await page.evaluate(() => document.querySelector("#reader .size-menu")?.hidden !== false)) await page.click("#reader .reader-bar .size-pop-btn");
  await page.waitForTimeout(300);
  const item = page.locator(`#reader .reader-bar .size-menu [role=menuitem]:has-text("${word} text")`);
  const b = await item.boundingBox();
  if (!b) throw new Error(`no ${word} text in the menu (${await page.evaluate(() => JSON.stringify({ n: document.querySelectorAll(".size-menu").length, hidden: [...document.querySelectorAll(".size-menu")].map((m) => m.hidden), hash: location.hash }))})`);
  await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2);
}

// the menu left open after Larger or Smaller is shut, as his tap on its button would
async function shutMenu(page) { if (await page.evaluate(() => document.querySelector("#reader .size-menu")?.hidden === false)) { await page.click("#reader .reader-bar .size-pop-btn"); await page.waitForTimeout(200); } }

export default async function run(browser, { BASE, PASS }) {
  const errors = [];
  for (const anchoring of [true, false]) for (const viewport of [{ width: 393, height: 852 }, { width: 1180, height: 820 }]) {
    const tag = `${viewport.width}x${viewport.height}${anchoring ? "" : " no-anchor"}`;
    const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, hasTouch: true });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`${tag} pageerror: ${e}`));
    if (!anchoring) await page.addInitScript(() => { addEventListener("DOMContentLoaded", () => { const s = document.createElement("style"); s.textContent = "*{overflow-anchor:none !important}"; document.head.append(s); }); });
    await page.goto(BASE);
    await page.fill("div.setup input", PASS);
    await page.press("div.setup input", "Enter");
    await page.waitForSelector("#homeBody .shelf-grid", { timeout: 120000 });
    await page.evaluate(() => { try { localStorage.removeItem("gospel.orig"); } catch (_) {} });
    const check = (what, n, was, now) => { console.log(`${tag} ${what}: verse ${n} at ${was}, then ${now}`); if (was == null || now == null || Math.abs(now - was) > NEAR) errors.push(`${tag}: ${what} moved verse ${n} from ${was} to ${now}`); };

    // 1. the Greek, shown and hidden
    await openRef(page, "Mark 5:25");
    if (await page.$("#reader .orig")) { await greek(page); await page.waitForTimeout(1200); }
    let was = await topOf(page, 25);
    await greek(page); await page.waitForSelector("#reader .orig .ow", { timeout: 15000 }); await page.waitForTimeout(1200);
    check("Greek shown", 25, was, await topOf(page, 25));
    await greek(page); await page.waitForTimeout(1200);
    if (await page.$("#reader .orig")) errors.push(`${tag}: the Greek did not hide`);
    check("Greek hidden", 25, was, await topOf(page, 25));
    for (const [to, share] of [[34, 0.3], [22, 0.28], [40, 0.45]]) { // read on, back up with 25 still on screen, read near the end
      await putVerse(page, to, share); await page.waitForTimeout(700);
      const n = await firstInView(page); // the verse at the top of what shows stays there (nothing he sees goes off the top)
      was = await topOf(page, n);
      await greek(page); await page.waitForSelector("#reader .orig .ow", { timeout: 15000 }); await page.waitForTimeout(1200);
      check(`read to ${to}, Greek shown`, n, was, await topOf(page, n));
      await greek(page); await page.waitForTimeout(1200);
      check(`read to ${to}, Greek hidden`, n, was, await topOf(page, n));
    }

    // 2. text size, and a turn of the iPad
    await putVerse(page, 30, 0.3); await page.waitForTimeout(700);
    was = await topOf(page, 30);
    await size(page, "Larger"); await page.waitForTimeout(900);
    await size(page, "Larger"); await page.waitForTimeout(900);
    check("text larger twice", 30, was, await topOf(page, 30));
    await size(page, "Smaller"); await page.waitForTimeout(900);
    await size(page, "Smaller"); await page.waitForTimeout(900);
    check("text smaller twice", 30, was, await topOf(page, 30));
    await shutMenu(page);
    if (viewport.width > 1000) {
      await page.setViewportSize({ width: 820, height: 1180 }); await page.waitForTimeout(1200);
      const turned = await topOf(page, 30);
      await page.setViewportSize(viewport); await page.waitForTimeout(1200);
      const back = await topOf(page, 30);
      console.log(`${tag} turned: verse 30 at ${was}, ${turned} upright, ${back} back`);
      if (turned == null || turned < 0 || turned > 1180 - 100) errors.push(`${tag}: turning the iPad put verse 30 off the screen (${turned})`);
      if (back == null || Math.abs(back - was) > 60) errors.push(`${tag}: turning the iPad and back moved verse 30 from ${was} to ${back}`);
    }

    // 3. Back after the text size changed on another page
    await putVerse(page, 30, 0.3); await page.waitForTimeout(700);
    was = await topOf(page, 30);
    await openRef(page, "John 3");
    await size(page, "Larger"); await page.waitForTimeout(600);
    await shutMenu(page);
    await page.goBack(); await page.waitForTimeout(1800);
    if (!(await page.evaluate(() => !!document.querySelector("#reader .doc #p30") && /Mark/.test(document.querySelector("#reader .reader-bar .crumb")?.textContent || "")))) { await page.goBack(); await page.waitForTimeout(1800); }
    check("Back after Larger elsewhere", 30, was, await topOf(page, 30));
    await size(page, "Smaller"); await page.waitForTimeout(600);
    await shutMenu(page);

    // 4. up to the book, up to the shelf: the book he was reading is in view
    for (const [ref, book, ch] of [["Mark 5", "Mark", "5"], ["Alma 32", "Alma", "32"]]) {
      await openRef(page, ref);
      await page.click("#reader .reader-bar .crumb");
      await page.waitForSelector("#homeBody .chapters", { timeout: 15000 });
      await page.waitForTimeout(600);
      const head = await page.evaluate(() => document.querySelector("#homeBody .home-head h2")?.textContent.trim());
      if (head !== book) errors.push(`${tag}: the chapters' heading says "${head}", not ${book}`);
      const c = await inView(page, "#homeBody .chapters button.on");
      console.log(`${tag} ${book} chapters: ${c ? `${c.text} marked, ${c.seen ? "in view" : `out of view at ${c.top}`}` : "none marked"}`);
      if (!c || c.text !== ch) errors.push(`${tag}: ${book}'s chapters do not mark chapter ${ch}`);
      else if (!c.seen) errors.push(`${tag}: ${book} ${ch} is marked but out of view`);
      const up = await page.$("#homeBody .crumbs button");
      const ub = await up.boundingBox();
      if (ub.height < 44) errors.push(`${tag}: the Scriptures button over the chapters is ${Math.round(ub.height)} px tall`);
      await page.touchscreen.tap(ub.x + ub.width / 2, ub.y + ub.height / 2);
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
