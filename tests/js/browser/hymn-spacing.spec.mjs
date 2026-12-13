// hymn-spacing: every verse and every chorus stands apart by the same clear gap, a chorus's
// "[Chorus]" sits close on its words, and the note under a hymn of the newer book is set apart
// from the last line. Tried on hymns of both books, with and without a chorus. Prints numbers only.
export default async function run(browser, { BASE, PASS, SHOTS }) {
  const errors = [];
  const check = (c, m) => { if (!c) errors.push(m); };
  for (const [name, viewport] of [["iphone", { width: 393, height: 852 }], ["ipad", { width: 1180, height: 820 }]]) {
    const ctx = await browser.newContext({ viewport, hasTouch: true });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`${name} pageerror: ${e}`));
    await page.goto(BASE);
    await page.fill("div.setup input", PASS); await page.press("div.setup input", "Enter");
    await page.waitForSelector("#homeBody .shelf-grid", { timeout: 120000 });
    // a few of each kind: a chorus, no chorus, a note after the words, verses printed below the music
    const picks = await page.evaluate(async () => {
      const { hymns } = await GL.api("hymns", {});
      const kinds = { chorus: [], plain: [], note: [], below: [] };
      const want = new Set([2, 1211]);
      const out = [];
      for (const h of hymns) {
        const d = await GL.api("doc", { id: h.id });
        const r = new DOMParser().parseFromString(`<div>${d.body_html || ""}</div>`, "text/html");
        const poetry = r.querySelector("figure.music > .poetry");
        if (!poetry) continue;
        const kind = r.querySelector("figure.music > .poetry ~ p") ? "note" : poetry.querySelector(".verses-below-the-music") ? "below" : poetry.querySelector(".chorus") ? "chorus" : "plain";
        if (want.has(h.n) || kinds[kind].length < 3) { kinds[kind].push(h.id); out.push({ id: h.id, num: h.n, kind, below: !!poetry.querySelector(".verses-below-the-music") }); }
      }
      return out;
    });
    check(picks.some((p) => p.kind === "chorus") && picks.some((p) => p.kind === "note") && picks.some((p) => p.kind === "plain"), `${name}: hymns of each kind to try (${picks.map((p) => p.kind).join()})`);
    for (const p of picks) {
      await page.evaluate((id) => GL.openDoc(id), p.id);
      await page.waitForSelector("#reader:not([hidden]) .doc figure.music .poetry"); await page.waitForTimeout(500);
      const m = await page.evaluate(() => {
        const fig = document.querySelector("#reader .doc figure.music");
        const line = parseFloat(getComputedStyle(fig.querySelector(".poetry p.line")).lineHeight);
        const blocks = [...fig.querySelectorAll(".poetry .stanza, .poetry .chorus")];
        const gaps = [];
        for (let i = 1; i < blocks.length; i++) {
          const lines = blocks[i - 1].querySelectorAll("p.line");
          gaps.push(Math.round(blocks[i].firstElementChild.getBoundingClientRect().top - lines[lines.length - 1].getBoundingClientRect().bottom));
        }
        const label = [...fig.querySelectorAll(".chorus > p.label")].map((l) => Math.round(l.nextElementSibling.getBoundingClientRect().top - l.getBoundingClientRect().bottom));
        const note = fig.querySelector(".poetry ~ p");
        const lastLine = [...fig.querySelectorAll(".poetry p.line")].pop();
        const noteGap = note ? Math.round(note.getBoundingClientRect().top - lastLine.getBoundingClientRect().bottom) : null;
        return { line: Math.round(line), gaps, label, noteGap };
      });
      const tag = `${name} hymn ${p.num} (${p.kind})`;
      const below = p.below ? 1 : 0; // the rule before the verses below the music adds one larger gap
      const usual = m.gaps.slice().sort((a, b) => a - b)[0];
      check(m.gaps.every((g) => g >= m.line * 0.6), `${tag}: a clear gap before every verse and chorus (${JSON.stringify(m)})`);
      check(m.gaps.filter((g) => Math.abs(g - usual) > 2).length <= below, `${tag}: the gaps are even (${JSON.stringify(m.gaps)})`);
      check(m.label.every((g) => g <= 4), `${tag}: [Chorus] sits on its words (${JSON.stringify(m.label)})`);
      if (m.noteGap !== null) check(m.noteGap >= m.line * 0.8, `${tag}: the note stands apart from the last line (${m.noteGap}, line ${m.line})`);
    }
    await ctx.close();
  }
  return errors;
}
