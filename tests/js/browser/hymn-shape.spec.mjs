// hymn-shape: a census of how the hymns are marked up, printed as tag and class names and counts
// only (no words), so the spacing of verses, choruses and the notes can be set for every hymn.
export default async function run(browser, { BASE, PASS }) {
  const errors = [];
  const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, hasTouch: true });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(`pageerror: ${e}`));
  await page.goto(BASE);
  await page.fill("div.setup input", PASS); await page.press("div.setup input", "Enter");
  await page.waitForSelector("#homeBody .shelf-grid", { timeout: 120000 });
  const out = await page.evaluate(async () => {
    const { hymns } = await GL.api("hymns", {});
    const sig = (x) => x.nodeType === 1 ? x.tagName.toLowerCase() + (x.className ? "." + String(x.className).trim().split(/\s+/).join(".") : "") : null;
    const kids = (x) => [...x.children].map(sig);
    const squash = (a) => { const r = []; for (const s of a) { const l = r[r.length - 1]; if (l && l[0] === s) l[1]++; else r.push([s, 1]); } return r.map(([s, n]) => n > 1 ? `${s}x${n}` : s).join(" "); };
    const patterns = {};
    const add = (k, num) => { (patterns[k] ||= { n: 0, ex: [] }).n++; if (patterns[k].ex.length < 4) patterns[k].ex.push(num); };
    for (const h of hymns) {
      const d = await GL.api("doc", { id: h.id });
      const dom = new DOMParser().parseFromString(`<div id="r">${d.body_html || ""}</div>`, "text/html");
      const r = dom.getElementById("r");
      const num = h.subtitle || h.number || h.id;
      const fig = r.querySelector("figure.music");
      if (!fig) { add("NOFIG body: " + squash(kids(r.querySelector(".body-block") || r)), num); continue; }
      add("FIG: " + squash(kids(fig)), num);
      const poetry = fig.querySelector(".poetry");
      if (poetry) {
        add("POETRY: " + squash(kids(poetry)), num);
        for (const b of poetry.children) add("BLOCK " + sig(b) + ": " + squash(kids(b).map((s) => s.replace(/#.*/, ""))), num);
        let n = fig.nextElementSibling; const after = []; while (n) { after.push(sig(n)); n = n.nextElementSibling; }
        add("AFTERFIG: " + squash(after), num);
        const bb = fig.parentElement; add("FIGPARENT: " + sig(bb) + " > " + squash(kids(bb)), num);
      }
    }
    return Object.entries(patterns).sort((a, b) => b[1].n - a[1].n).map(([k, v]) => `${v.n}\t${k.slice(0, 400)}\t[${v.ex.join(",")}]`);
  });
  console.log(`hymn-shape: ${out.length} patterns`);
  for (const l of out.slice(0, 120)) console.log("  " + l);
  await ctx.close();
  return errors;
}
