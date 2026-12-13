// orig-line: the line read across above the Hebrew and Greek tiles, and the Hebrew's right-to-left
// cue (v89). On a phone and an iPad: every verse block has its line, the line fits the screen and
// reads left to right, the Hebrew has its cue and its first word on the right, the Greek has no cue,
// and a tile still opens its word sheet. Prints counts only.
import { box, readerTool } from "./helpers.mjs";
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
    for (const [ref, lang] of [["Isaiah 53", "he"], ["John 1", "gr"]]) {
      await box(page, ref); await page.press("#q", "Enter");
      await page.waitForTimeout(800);
      const jump = await page.$("#list .jump"); if (jump && await jump.isVisible()) await jump.click();
      await page.waitForSelector("#reader .doc", { timeout: 15000 });
      await page.waitForTimeout(600);
      if (!(await page.$("#reader .orig .ow"))) await readerTool(page, lang === "he" ? "Hebrew" : "Greek", "#reader .reader-bar .orig-btn");
      await page.waitForSelector("#reader .orig .ow", { timeout: 15000 });
      await page.waitForTimeout(400);
      const r = await page.evaluate((lang) => {
        const blocks = [...document.querySelectorAll("#reader .orig")];
        const out = { blocks: blocks.length, lines: 0, short: 0, wide: 0, rtlLine: 0, cues: 0, order: 0, pageWide: document.querySelector("#reader .doc").scrollWidth > document.querySelector("#reader .doc").clientWidth + 1 };
        for (const b of blocks) {
          const line = b.querySelector(":scope > .orig-line");
          if (line) {
            out.lines++;
            if (line.textContent.trim().length < 3) out.short++;
            if (line.scrollWidth > line.clientWidth + 1 || line.getBoundingClientRect().right > b.getBoundingClientRect().right + 1) out.wide++;
            if (getComputedStyle(line).direction !== "ltr") out.rtlLine++;
            // the line sits above the tiles
            const tile = b.querySelector(".ow");
            if (tile && line.getBoundingClientRect().bottom > tile.getBoundingClientRect().top + 1) out.wide++;
          }
          if (b.querySelector(":scope > .orig-cue")) out.cues++;
          const tiles = [...b.querySelectorAll(".ow")];
          if (tiles.length > 1) {
            const a = tiles[0].getBoundingClientRect(), z = tiles[1].getBoundingClientRect();
            if (Math.abs(a.top - z.top) < 2 && (lang === "he" ? a.left > z.left : a.left < z.left)) out.order++;
            else if (Math.abs(a.top - z.top) >= 2) out.order++;
          }
        }
        return out;
      }, lang);
      console.log(`${tag} ${lang}: ${r.blocks} verses, ${r.lines} lines, ${r.cues} cues`);
      if (!r.blocks) errors.push(`${tag} ${lang}: no verse blocks`);
      if (r.lines !== r.blocks) errors.push(`${tag} ${lang}: ${r.blocks - r.lines} verses without a line`);
      if (r.short) errors.push(`${tag} ${lang}: ${r.short} empty lines`);
      if (r.wide) errors.push(`${tag} ${lang}: ${r.wide} lines wider than their block or under the tiles`);
      if (r.rtlLine) errors.push(`${tag} ${lang}: ${r.rtlLine} lines not left to right`);
      if (lang === "he" && r.cues !== r.blocks) errors.push(`${tag} he: ${r.blocks - r.cues} verses without the right-to-left cue`);
      if (lang === "gr" && r.cues) errors.push(`${tag} gr: ${r.cues} cues on the Greek`);
      if (r.order !== r.blocks) errors.push(`${tag} ${lang}: ${r.blocks - r.order} verses with the words in the wrong direction`);
      if (r.pageWide) errors.push(`${tag} ${lang}: the page is wider than the screen`);
      // a tile still opens its word sheet
      const tile = page.locator("#reader .orig .ow").nth(1);
      await tile.scrollIntoViewIfNeeded();
      const bb = await tile.boundingBox();
      await page.touchscreen.tap(bb.x + bb.width / 2, bb.y + bb.height / 2);
      try { await page.waitForSelector("#sheet:not([hidden]) .ow-head", { timeout: 5000 }); }
      catch (_) { errors.push(`${tag} ${lang}: a tile tap did not open the word sheet`); }
      await page.waitForTimeout(400);
      const close = await page.$("#sheet:not([hidden]) .close");
      if (close) await close.click();
      await page.waitForTimeout(400);
    }
    await ctx.close();
  }
  return errors;
}
