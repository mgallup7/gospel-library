// shelf-groups: Books and manuals lists its books under headings (config.py "groups"), with the
// headings as chips above the list. A chip brings its heading to the top; nothing is wider than
// the screen; every book shows once. Phone and iPad. Prints numbers and headings only.
export default async function run(browser, { BASE, PASS }) {
  const errors = [];
  const check = (c, m) => { if (!c) errors.push(m); };
  for (const [name, viewport] of [["iphone", { width: 393, height: 852 }], ["ipad", { width: 1180, height: 820 }]]) {
    const ctx = await browser.newContext({ viewport, hasTouch: true });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`${name} pageerror: ${e}`));
    await page.goto(BASE);
    await page.fill("div.setup input", PASS); await page.press("div.setup input", "Enter");
    await page.waitForSelector("#homeBody .shelf-grid", { timeout: 120000 });
    const held = await page.evaluate(async () => (await GL.api("browse", { collection: "manuals" })).books.filter((b) => b.docs > 0).length);
    const tile = page.locator(".shelf-tile", { hasText: "Books and manuals" }).first();
    await tile.scrollIntoViewIfNeeded();
    await page.touchscreen.tap(...(await tile.boundingBox().then((b) => [b.x + b.width / 2, b.y + b.height / 2])));
    await page.waitForSelector(".toc-row:not(.section)", { timeout: 30000 });
    await page.waitForTimeout(400);
    const m = await page.evaluate(() => {
      const heads = [...document.querySelectorAll(".toc-row.section")].filter((h) => h.offsetParent).map((h) => h.textContent.trim());
      const chips = [...document.querySelectorAll(".shelf-jump .chip")].filter((c) => c.offsetParent).map((c) => c.textContent.trim());
      const rows = [...document.querySelectorAll(".toc-row:not(.section)")].filter((r) => r.offsetParent);
      const wide = [...document.querySelectorAll(".shelf-jump, .toc-row")].filter((e) => e.offsetParent && e.getBoundingClientRect().right > innerWidth + 1).length;
      const small = [...document.querySelectorAll(".shelf-jump .chip")].filter((c) => c.offsetParent && c.getBoundingClientRect().height < 44).length;
      return { heads, chips, rows: rows.length, titles: rows.map((r) => r.querySelector(".t").textContent), wide, small };
    });
    console.log(`  ${name}: ${m.rows} books under ${m.heads.length} headings (${m.heads.join(" | ")}); ${held} held`);
    check(m.heads.length >= 2 && m.heads[0] === "Books", `${name}: headings ${m.heads.join(", ")}`);
    check(JSON.stringify(m.chips) === JSON.stringify(m.heads), `${name}: chips ${m.chips.length} for ${m.heads.length} headings`);
    check(m.rows === held, `${name}: ${m.rows} rows for ${held} books held`);
    check(new Set(m.titles).size === m.titles.length, `${name}: a title shows twice`);
    check(m.wide === 0, `${name}: ${m.wide} rows wider than the screen`);
    check(m.small === 0, `${name}: ${m.small} chips under 44 px tall`);
    // the last heading's chip brings it to the top of what scrolls
    const last = page.locator(".shelf-jump .chip").last();
    await page.touchscreen.tap(...(await last.boundingBox().then((b) => [b.x + b.width / 2, b.y + b.height / 2])));
    await page.waitForTimeout(600);
    const top = await page.evaluate((h) => {
      const head = [...document.querySelectorAll(".toc-row.section")].find((x) => x.textContent.trim() === h);
      const r = head.getBoundingClientRect();
      return { top: Math.round(r.top), seen: r.top >= 0 && r.bottom <= innerHeight };
    }, m.heads[m.heads.length - 1]);
    check(top.seen, `${name}: the last heading is not on screen after its chip (top ${top.top})`);
    await ctx.close();
  }
  return errors;
}
