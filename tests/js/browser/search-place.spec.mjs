// search-place: the search box searches where you are. A shelf's button keeps a search to that
// shelf; inside a book of scripture (or a manual, a year of conference, a series of the Papers)
// it is kept to that book, says so, and offers the way back out.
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
    const tap = async (re, within = "#homeBody") => {
      const at = await page.evaluate(([re, within]) => { const x = [...document.querySelectorAll(`${within} a, ${within} button`)].find((x) => new RegExp(re).test(x.textContent.trim()) && x.offsetWidth); if (!x) return null; x.scrollIntoView({ block: "center" }); const r = x.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }, [re, within]);
      if (!at) return false;
      await page.touchscreen.tap(at[0], at[1]); await page.waitForTimeout(900); return true;
    };
    const st = () => page.evaluate(() => ({
      hash: decodeURIComponent(location.hash), ph: document.querySelector("#q").placeholder, on: document.querySelector(".scopes button.on")?.textContent,
      place: document.querySelector(".place-line span")?.textContent || null, widen: document.querySelector(".widen-place")?.textContent || null,
      widenH: Math.round(document.querySelector(".widen-place")?.getBoundingClientRect().height || 0),
      refs: [...document.querySelectorAll(".best, .hit")].map((h) => h.matches(".best") ? (h.textContent.match(/(?:[1-4] )?[A-Z][A-Za-z&]+(?: of [A-Z][a-z]+)? \d+:\d+/) || [h.textContent.trim().slice(0, 30)])[0] : h.textContent.trim().slice(0, 30)),
      groups: [...document.querySelectorAll(".group-title")].map((g) => g.textContent.trim().slice(0, 30)),
    }));
    const search = async (q, enter = true) => { await page.fill("#q", q); if (enter) await page.press("#q", "Enter"); await page.waitForTimeout(enter ? 2500 : 1800); };
    // the shelf: its button keeps the search to it
    check(await tap("^Scriptures"), `${name}: the Scriptures shelf opens`);
    let s = await st();
    check(/scriptures/.test(s.ph) && !s.place, `${name}: in the shelf the box says where it searches (${s.ph})`);
    // deeper: a book
    check(await tap("^Alma$"), `${name}: Alma opens from the shelf`);
    s = await st();
    check(s.ph === "Search Alma…", `${name}: inside Alma the box says so (${s.ph})`);
    for (const enter of [false, true]) {
      await search("charity", enter);
      s = await st();
      check(s.refs.length > 0 && s.refs.every((r) => /^Alma \d/.test(r)), `${name}: ${enter ? "a search" : "typing"} inside Alma finds only Alma (${JSON.stringify(s.refs.slice(0, 6))})`);
      check(s.place === "Only in Alma" && /^Search all of the scriptures$/.test(s.widen || "") && /in=book:alma/.test(s.hash), `${name}: and says so, with the way out (${s.place}; ${s.widen}; ${s.hash})`);
      check(!s.groups.some((g) => /study helps/i.test(g)), `${name}: nothing from another shelf rides along (${JSON.stringify(s.groups)})`);
    }
    await page.screenshot({ path: `${SHOTS}search-place-${name}.png` });
    // a reload keeps the place
    await page.reload(); await page.waitForFunction(() => window.GL?.ready, null, { timeout: 30000 }); await page.waitForTimeout(2500);
    s = await st();
    check(s.place === "Only in Alma" && s.refs.length > 0 && s.refs.every((r) => /^Alma \d/.test(r)), `${name}: a reload keeps the search in Alma (${s.place}; ${JSON.stringify(s.refs.slice(0, 4))})`);
    // a question in words stays inside too
    await search("what is faith");
    s = await st();
    check(s.refs.length > 0 && s.refs.every((r) => /^Alma \d/.test(r)), `${name}: a question asked inside Alma is answered from Alma (${JSON.stringify(s.refs.slice(0, 6))})`);
    // the way out
    await search("charity");
    const w = await page.evaluate(() => { const r = document.querySelector(".widen-place").getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });
    await page.touchscreen.tap(w[0], w[1]); await page.waitForTimeout(2500);
    s = await st();
    check(!s.place && s.refs.some((r) => !/^Alma \d/.test(r)) && !/in=/.test(s.hash) && /scope=scriptures/.test(s.hash) && /scriptures/.test(s.ph), `${name}: Search all of the scriptures widens it to the shelf (${s.ph}; ${s.hash}; ${JSON.stringify(s.refs.slice(0, 4))})`);
    // emptying the box goes back to the book, and the next search is inside it again
    await page.fill("#q", ""); await page.waitForTimeout(1200);
    // another shelf's button over results leaves the book
    await page.goto(BASE + "#scriptures?b.book=alma"); await page.waitForTimeout(1500);
    s = await st();
    check(s.ph === "Search Alma…", `${name}: back in the book, the box is the book's again (${s.ph})`);
    await search("charity");
    if (await page.isVisible('.scopes button[data-scope="all"]')) {
      await page.click('.scopes button[data-scope="all"]'); await page.waitForTimeout(2500);
      s = await st();
      check(!s.place && !/in=/.test(s.hash) && s.on === "All", `${name}: tapping All over the results searches everything (${s.hash})`);
    }
    // the Library clears it
    await page.goto(BASE + "#scriptures?b.book=alma"); await page.waitForTimeout(1200);
    await page.evaluate(() => { location.hash = "#"; }); await page.waitForTimeout(1200);
    s = await st();
    check(!/Alma/.test(s.ph), `${name}: back at the Library the box is the whole library's (${s.ph})`);
    // a manual, when the library holds one
    const book = await page.evaluate(async () => { const d = await GL.api("browse", { collection: "preach-my-gospel" }).catch(() => null); const b = d?.books?.find((x) => x.docs > 0); return b ? { uri: b.uri, title: b.title } : null; });
    if (book) {
      const r = await page.evaluate(async (uri) => { const a = await GL.api("search", { q: "faith", scope: "all", within: { bookUri: uri }, limit: 40 }); return { inBook: a.hits.map((h) => h.collection) }; }, book.uri);
      check(r.inBook.length > 0 && r.inBook.every((c) => c === "preach-my-gospel"), `${name}: a search kept to a manual finds only that manual (${JSON.stringify(r)})`);
    } else console.log("search-place: no manual in this test library; the manual case was not tried");
    await ctx.close();
  }
  return errors;
}
