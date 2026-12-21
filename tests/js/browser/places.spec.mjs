// places: the boxes he keeps at the top of the library. Keep (the pin) puts a page in a box; a
// box opened follows him through that book (his choice, 21 Dec 2026) and stays put when he goes
// to another book; hold a box to rename, move or remove it, and Undo brings it back. Phone and iPad.
import { readerTool } from "./helpers.mjs";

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
    const open = async (uri, pid) => {
      await page.evaluate(async ([uri, pid]) => { const d = await GL.api("doc", { uri }); GL.openDoc(d.id, pid); }, [uri, pid]);
      await page.waitForSelector(`#reader .doc #${pid}`); await page.waitForTimeout(800);
    };
    const tap = async (sel) => {
      const at = await page.evaluate((sel) => { const x = [...document.querySelectorAll(sel)].find((x) => x.offsetWidth); if (!x) return null; const r = x.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2, r.width, r.height]; }, sel);
      if (!at) { errors.push(`${name}: nothing to tap for ${sel}`); return null; }
      await page.touchscreen.tap(at[0], at[1]); await page.waitForTimeout(500); return at;
    };
    const keep = () => readerTool(page, "Keep in your places", "#reader .reader-bar .keep-btn");
    const home = async () => { await tap("#homeBtn"); if (!(await page.isVisible(".sec-places"))) await tap("#homeBtn"); await page.waitForTimeout(300); };
    const boxes = () => page.evaluate(() => [...document.querySelectorAll(".sec-places .place-box")].map((b) => ({ id: b.dataset.place, t: b.querySelector(".pb-t")?.textContent, s: b.querySelector(".pb-s")?.textContent || "" })));

    await open("/scriptures/bofm/alma/32", "p21");
    await keep(); await page.waitForTimeout(300);
    check(/Kept in your places/.test(await page.textContent("#toast")), `${name}: keeping says so`);
    if (await page.isVisible("#reader .reader-bar .keep-btn")) check(await page.getAttribute("#reader .reader-bar .keep-btn", "aria-pressed") === "true", `${name}: the pin shows the page is kept`);
    await open("/scriptures/nt/john/15", "p1");
    await keep();
    await home();
    let b = await boxes();
    check(b.length === 2 && b[0].t === "Alma 32:21" && b[1].t === "John 15:1", `${name}: two boxes, Alma 32 and John 15, and no second box for where he was (${JSON.stringify(b)})`);
    check(b[0].t === "Alma 32:21", `${name}: the Alma box holds verse 21 (${b[0].t})`);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    check(wide <= 0, `${name}: nothing wider than the screen (${wide})`);
    const size = await page.evaluate(() => { const r = document.querySelector(".sec-places .place-box").getBoundingClientRect(); return [r.width, r.height]; });
    check(size[0] >= 100 && size[1] >= 44, `${name}: a box is a real target (${size})`);
    await page.screenshot({ path: `${SHOTS}places-${name}-two.png` });

    // opened from its box, the box follows the chapter turned; another book leaves it where it was
    await tap('.sec-places .place-box[data-place]:not([data-place="last"])');
    await page.waitForSelector("#reader .doc #p21"); await page.waitForTimeout(800);
    await page.evaluate(() => GL.step(1)); await page.waitForSelector('#reader .doc h1, #reader .doc'); await page.waitForTimeout(1200);
    await open("/scriptures/nt/john/3", "p16");
    await home();
    b = await boxes();
    check(b.some((x) => /^Alma 33\b/.test(x.t)) && !b.some((x) => /^Alma 32\b/.test(x.t)), `${name}: the Alma box moved on to Alma 33 with him (${JSON.stringify(b)})`);
    check(b.some((x) => x.id === "last" && x.t === "John 3:16"), `${name}: where he was (John 3) has its own box, not kept (${JSON.stringify(b)})`);
    await page.screenshot({ path: `${SHOTS}places-${name}-moved.png` });

    // hold John 15: Remove, then Undo
    const john = await page.evaluate(() => { const x = [...document.querySelectorAll(".sec-places .place-box")].find((x) => /John 15/.test(x.textContent)); const r = x.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });
    await page.dispatchEvent('.sec-places .place-box:has-text("John 15")', "pointerdown", { button: 0, clientX: john[0], clientY: john[1], pointerType: "touch" });
    await page.waitForTimeout(700);
    await page.dispatchEvent('.sec-places .place-box:has-text("John 15")', "pointerup", { clientX: john[0], clientY: john[1], pointerType: "touch" });
    check(await page.isVisible(".place-menu"), `${name}: holding a box opens its menu`);
    await page.screenshot({ path: `${SHOTS}places-${name}-menu.png` });
    await tap(".place-menu button.danger");
    b = await boxes();
    check(!b.some((x) => /^John 15\b/.test(x.t)), `${name}: Remove takes the box out (${JSON.stringify(b)})`);
    await page.click("#toast button");
    await page.waitForTimeout(300);
    b = await boxes();
    check(b.some((x) => /^John 15\b/.test(x.t)), `${name}: Undo puts it back (${JSON.stringify(b)})`);
    // and the pin on where he was keeps it without opening it
    await tap(".sec-places .pb-keep");
    b = await boxes();
    check(b.length === 3 && b.some((x) => /^John 3\b/.test(x.t) && x.id !== "last"), `${name}: the pin on where he was keeps it (${JSON.stringify(b)})`);
    await ctx.close();
  }
  return errors;
}
