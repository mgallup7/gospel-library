// hymns: a Sunday by number. From the Library to hymn 2, then 169, 85 and 152 and one from the
// newer book, by the number pad and today's chips, never the search box and never a long scroll.
export default async function run(browser, { BASE, PASS, SHOTS }) {
  const errors = [];
  const check = (c, m) => { if (!c) errors.push(m); };
  for (const [name, viewport] of [["iphone", { width: 393, height: 852 }], ["ipad", { width: 1180, height: 820 }], ["ipadp", { width: 820, height: 1180 }]]) {
    const ctx = await browser.newContext({ viewport, hasTouch: true });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`${name} pageerror: ${e}`));
    // a stand-in for the screen lock, to count what is asked for and what is let go
    await page.addInitScript(() => {
      window.__wl = { asked: 0, held: 0 };
      Object.defineProperty(navigator, "wakeLock", { configurable: true, value: { request: async () => { window.__wl.asked++; window.__wl.held++; let gone = false; return { release: async () => { if (!gone) { gone = true; window.__wl.held--; } }, addEventListener() {} }; } } });
    });
    const awake = () => page.evaluate(() => ({ ...window.__wl }));
    await page.goto(BASE);
    await page.fill("div.setup input", PASS); await page.press("div.setup input", "Enter");
    await page.waitForSelector("#homeBody .shelf-grid", { timeout: 120000 });
    const have = await page.evaluate(async () => (await GL.api("hymns", {})).hymns.length);
    if (!have) { console.log("hymns: no hymns in this test library; not tried"); await ctx.close(); return errors; }
    const tapEl = async (sel, text = null) => {
      const at = await page.evaluate(([sel, text]) => { const x = [...document.querySelectorAll(sel)].find((x) => x.offsetWidth && (text === null || x.textContent.trim() === text)); if (!x) return null; const r = x.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2, r.width, r.height, x.disabled]; }, [sel, text]);
      if (!at) { errors.push(`${name}: nothing to tap for ${sel} ${text ?? ""}`); return null; }
      await page.touchscreen.tap(at[0], at[1]); await page.waitForTimeout(350); return at;
    };
    const dial = async (digits, scope) => { for (const k of digits) await tapEl(`${scope} .hp-key`, k); };
    const st = () => page.evaluate(() => ({
      hash: decodeURIComponent(location.hash), depth: history.state?.n ?? -1, focus: document.activeElement?.tagName,
      title: document.querySelector("#reader:not([hidden]) .doc h1")?.textContent || null,
      crumb: document.querySelector("#reader:not([hidden]) .reader-bar .crumb")?.textContent || null,
      // the pad in the sheet when one is up, else the one on the Hymns screen; the chips under the hymn when one is open, else the Today row
      padNum: (document.querySelector("#sheet:not([hidden]) .hp-num") || document.querySelector(".hymn-dock .hp-num"))?.textContent || "", padName: (document.querySelector("#sheet:not([hidden]) .hp-name") || document.querySelector(".hymn-dock .hp-name"))?.textContent || "",
      chips: [...document.querySelectorAll(document.querySelector("#reader:not([hidden]) .hymn-bar") ? "#reader .hymn-bar .hymn-chip" : ".hymn-today .hymn-chip")].filter((x) => x.offsetWidth).map((c) => c.textContent + (c.classList.contains("on") ? "*" : "")),
      sheet: !document.querySelector("#sheet").hidden, kb: document.activeElement?.tagName === "INPUT",
      scrollX: document.documentElement.scrollWidth - innerWidth,
    }));
    // the Library, then Hymns: one screen, the pad at its foot, no book to choose first
    await tapEl("#homeBody .shelf-grid button, #homeBody .shelf-grid a, #homeBody button", null).catch(() => {});
    await page.goto(BASE + "#hymns"); await page.waitForSelector(".hymn-dock .hp-keys", { timeout: 15000 }); await page.waitForTimeout(600);
    const pad = await page.evaluate(() => { const d = document.querySelector(".hymn-dock").getBoundingClientRect(), k = document.querySelector(".hymn-dock .hp-key").getBoundingClientRect(); const tabs = document.querySelector("#tabs").getBoundingClientRect(); const narrow = innerWidth < 760;
      return { bottomGap: Math.round((narrow ? tabs.top : innerHeight) - d.bottom), keyH: Math.round(k.height), keyW: Math.round(k.width), keys: document.querySelectorAll(".hymn-dock .hp-key").length, books: [...document.querySelectorAll(".toc-row.hymn-book")].map((b) => b.textContent), zero: [...document.querySelectorAll(".hymn-dock .hp-key")].find((x) => x.textContent === "0").disabled, open: document.querySelector(".hymn-dock .hp-open").disabled }; });
    check(pad.keys === 12 && pad.keyH >= 56 && pad.keyW >= 88, `${name}: the pad has twelve keys a thumb can hit (${JSON.stringify(pad)})`);
    check(Math.abs(pad.bottomGap) <= 2, `${name}: the pad sits on the bottom of the screen, above the tabs (gap ${pad.bottomGap})`);
    check(pad.books.length === 2 && /1 to 341/.test(pad.books[0]) && /1001 to 12\d\d/.test(pad.books[1]), `${name}: the two books are rows with their numbers (${JSON.stringify(pad.books)})`);
    check(pad.zero && pad.open, `${name}: before a digit, 0 and Open are off`);
    await page.screenshot({ path: `${SHOTS}hymns-${name}-1-screen.png` });
    // 2
    await dial("2", ".hymn-dock");
    let s = await st();
    check(s.padNum === "2" && /The Spirit of God/.test(s.padName) && !s.kb, `${name}: a digit shows the hymn it names, and no keyboard (${s.padNum} ${s.padName})`);
    await tapEl(".hymn-dock .hp-open");
    await page.waitForSelector("#reader:not([hidden]) .doc h1"); await page.waitForTimeout(500);
    s = await st();
    check(s.title === "The Spirit of God" && /^2 · The Spirit of God/.test(s.crumb || ""), `${name}: Open opens hymn 2, its number in the bar (${s.title}; ${s.crumb})`);
    check(s.chips.join() === "2*", `${name}: it joins today's hymns under the hymn (${s.chips})`);
    let w = await awake();
    check(w.held === 1, `${name}: an open hymn holds the screen awake (${JSON.stringify(w)})`);
    const d0 = s.depth;
    const bar = await page.evaluate(() => { const b = document.querySelector("#reader .hymn-bar").getBoundingClientRect(), n = document.querySelector("#reader .hymn-number").getBoundingClientRect(), tabs = document.querySelector("#tabs").getBoundingClientRect(); return { gap: Math.round((innerWidth < 760 ? tabs.top : innerHeight) - b.bottom), numH: Math.round(n.height), numW: Math.round(n.width) }; });
    check(Math.abs(bar.gap) <= 2 && bar.numH >= 44, `${name}: the bar under the hymn rides at the bottom with a Number button (${JSON.stringify(bar)})`);
    // 169 from inside the hymn: Number, digits, Open
    await tapEl("#reader .hymn-number");
    await page.waitForSelector("#sheet:not([hidden]) .hp-keys"); await page.waitForTimeout(400);
    s = await st();
    check(s.sheet && !s.kb, `${name}: Number raises the pad over the hymn, no keyboard`);
    await dial("169", "#sheet");
    s = await st();
    check(s.padNum === "169" && /As Now We Take the Sacrament/.test(s.padName), `${name}: 169 is named on the pad (${s.padName})`);
    const dead = await page.evaluate(() => [...document.querySelectorAll("#sheet .hp-key")].filter((k) => /^\d$/.test(k.textContent) && !k.disabled).map((k) => k.textContent));
    check(dead.length === 0, `${name}: after 169 no digit leads to a hymn, so none is live (${dead})`);
    await page.screenshot({ path: `${SHOTS}hymns-${name}-2-pad.png` });
    await tapEl("#sheet .hp-open"); await page.waitForTimeout(1200);
    s = await st();
    check(s.title === "As Now We Take the Sacrament" && !s.sheet && s.chips.join() === "2,169*", `${name}: hymn 169 opens in its place (${s.title}; sheet ${s.sheet}; ${s.chips})`);
    check(s.depth === d0, `${name}: and history did not grow (${d0} to ${s.depth})`);
    // line up 85 and 152 ahead, then one tap each
    await tapEl("#reader .hymn-number"); await page.waitForSelector("#sheet:not([hidden]) .hp-keys"); await page.waitForTimeout(300);
    await dial("85", "#sheet"); await tapEl("#sheet .hp-add");
    await dial("152", "#sheet"); await tapEl("#sheet .hp-add");
    await dial("86", "#sheet");
    s = await st();
    check(/no words in this app/.test(s.padName), `${name}: a hymn held without its words says so before it is opened (${s.padName})`);
    await page.goBack(); await page.waitForTimeout(600);
    s = await st();
    check(!s.sheet && s.title === "As Now We Take the Sacrament" && s.chips.join() === "2,169*,85,152", `${name}: Back closes the pad and stays on the hymn, the two lined up (${s.sheet}; ${s.title}; ${s.chips})`);
    await tapEl("#reader .hymn-chip", "85"); await page.waitForTimeout(900);
    s = await st();
    check(s.title === "How Firm a Foundation" && s.chips.join() === "2,169,85*,152" && s.depth === d0, `${name}: a chip opens its hymn in one tap, in place (${s.title}; ${s.chips}; depth ${s.depth})`);
    await tapEl("#reader .hymn-chip", "152"); await page.waitForTimeout(900);
    s = await st();
    check(s.title === "God Be with You Till We Meet Again", `${name}: and the next (${s.title})`);
    w = await awake();
    check(w.held === 1, `${name}: four hymns on, the screen is held once, not four times (${JSON.stringify(w)})`);
    // on the page: the lines of a verse sit close, the verses stand apart, the number is large
    const lay = await page.evaluate(() => {
      const st = [...document.querySelectorAll("#reader .doc figure.music .stanza")];
      const l = [...st[0].querySelectorAll("p.line")].map((x) => x.getBoundingClientRect());
      const within = l[1].top - l[0].bottom, between = st[1].getBoundingClientRect().top - st[0].querySelector("p.line:last-child").getBoundingClientRect().bottom;
      return { within: Math.round(within), between: Math.round(between), line: Math.round(l[0].height), num: parseFloat(getComputedStyle(document.querySelector("#reader .doc .song-number")).fontSize), body: parseFloat(getComputedStyle(document.querySelector("#reader .doc")).fontSize) };
    });
    check(lay.within <= 4 && lay.between >= lay.line * 0.6 && lay.num >= lay.body * 1.6, `${name}: a hymn's verses stand apart and its number is large (${JSON.stringify(lay)})`);
    await page.evaluate(() => (document.scrollingElement || document.documentElement).scrollTo(0, 99999)); await page.waitForTimeout(400);
    await page.screenshot({ path: `${SHOTS}hymns-${name}-3-hymn.png` });
    check((await st()).scrollX <= 0, `${name}: nothing makes the hymn slide sideways`);
    // the newer book by its number alone
    await tapEl("#reader .hymn-number"); await page.waitForSelector("#sheet:not([hidden]) .hp-keys"); await page.waitForTimeout(300);
    await dial("1001", "#sheet"); await tapEl("#sheet .hp-open"); await page.waitForTimeout(1200);
    s = await st();
    check(/hymns-for-home-and-church|doc=/.test(s.hash) && s.title && s.chips.slice(-1)[0] === "1001*" && s.depth === d0, `${name}: 1001 opens from the other book with no book to choose (${s.title}; ${s.chips}; ${s.hash})`);
    // Back: one step to the Hymns screen, today's hymns there
    await page.goBack(); await page.waitForTimeout(900);
    s = await st();
    if (name === "iphone") check(/^#hymns$/.test(s.hash) && s.chips.join() === "2,169,85,152,1001", `${name}: Back from the fifth hymn is one step to the Hymns screen (${s.hash}; ${s.chips})`);
    else check(/^#hymns$/.test(s.hash), `${name}: Back from the fifth hymn is one step to the Hymns screen (${s.hash})`);
    w = await awake();
    if (name === "iphone") check(w.held === 0, `${name}: leaving the hymn lets the screen go (${JSON.stringify(w)})`);
    // a chapter of scripture does not hold it
    await page.evaluate(async () => { const d = await GL.api("doc", { uri: "/scriptures/bofm/alma/32" }); if (d) GL.openDoc(d.id); });
    await page.waitForTimeout(1200);
    w = await awake();
    check(w.held === 0, `${name}: a chapter of scripture does not hold the screen (${JSON.stringify(w)})`);
    // the list still opens a hymn, by title, and marks it for today
    await page.goto(BASE + "#hymns?b.bookUri=/manual/hymns"); await page.waitForSelector(".toc-row.hymn"); await page.waitForTimeout(500);
    const row = await page.evaluate(() => { const r = document.querySelector('.toc-row.hymn[aria-label^="Hymn 3,"]'); return { label: r?.getAttribute("aria-label"), bar: !!document.querySelector("#list .hymn-bar .hymn-number")?.offsetWidth, size: parseFloat(getComputedStyle(r.querySelector(".s")).fontSize) }; });
    const bare = await page.evaluate(() => [...document.querySelectorAll(".toc-row.hymn")].filter((r) => r.querySelector(".hymn-bare")).map((r) => r.querySelector(".s").textContent));
    check(bare.join() === "86,219,299", `${name}: the hymns held without their words say so in the list (${bare})`);
    check(row.label === "Hymn 3, Now Let Us Rejoice" && row.bar && row.size >= 16, `${name}: a list row says its number, and the list has the Number button too (${JSON.stringify(row)})`);
    // a reload keeps today's hymns; Clear empties them
    await page.goto(BASE + "#hymns"); await page.reload(); await page.waitForSelector(".hymn-dock .hp-keys", { timeout: 30000 }); await page.waitForTimeout(700);
    s = await st();
    check(s.chips.join() === "2,169,85,152,1001", `${name}: today's hymns are still there after a reload (${s.chips})`);
    await tapEl(".hymn-today .text-btn", "Clear");
    check(await page.evaluate(() => document.querySelector(".hymn-today").hidden), `${name}: Clear empties today's hymns`);
    // yesterday's are gone on their own
    await page.evaluate(() => { const k = Object.keys(localStorage).find((k) => /hymnsToday/.test(k)); localStorage.setItem(k, JSON.stringify({ day: "2020-01-01", list: [{ n: 5, sung: true }] })); });
    await page.reload(); await page.waitForSelector(".hymn-dock .hp-keys", { timeout: 30000 }); await page.waitForTimeout(500);
    check(await page.evaluate(() => document.querySelector(".hymn-today").hidden), `${name}: yesterday's hymns do not carry into today`);
    await ctx.close();
  }
  return errors;
}
