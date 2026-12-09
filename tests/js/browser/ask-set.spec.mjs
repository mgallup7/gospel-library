// ask-set: a question about a set of talks ("the latest conference, the First Presidency and the
// Twelve only, common themes") is answered by listing that conference and reading those talks
// whole, not by searching for the question's words. A stand-in for api.anthropic.com plays the
// moves a careful reader would make, and the test checks what the tools hand back: the right
// conference, every talk with its speaker's calling, each chosen talk complete, and on the screen
// only the passages the answer quotes (not every paragraph read, and no old talk that happens to
// say "First Presidency").
export default async function run(browser, { BASE, PASS, SHOTS }) {
  const errors = [];
  const check = (c, m) => { if (!c) errors.push(m); };
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 } });
  await ctx.addInitScript(() => { try { localStorage.setItem("gospel.apiKey", JSON.stringify("sk-ant-test-not-a-key")); } catch (_) {} });
  const requests = [];
  const seen = { listing: "", chosen: [], read: [], first: null };
  const sse = (events) => events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
  await ctx.route("https://api.anthropic.com/**", async (route) => {
    const req = route.request();
    const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    const body = JSON.parse(req.postData() || "{}");
    requests.push(body);
    if (!body.stream) return route.fulfill({ status: 200, headers: { ...cors, "content-type": "application/json" }, body: JSON.stringify({ content: [{ type: "text", text: '{"queries":[]}' }] }) });
    const text = (t) => [{ type: "message_start" }, { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }, { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: t } }, { type: "content_block_stop", index: 0 }, { type: "message_delta", delta: { stop_reason: "end_turn" } }, { type: "message_stop" }];
    const tool = (name, input) => [{ type: "message_start" }, { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: `tu_${requests.length}`, name, input: {} } }, { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } }, { type: "content_block_stop", index: 0 }, { type: "message_delta", delta: { stop_reason: "tool_use" } }, { type: "message_stop" }];
    const stream = (events) => route.fulfill({ status: 200, headers: { ...cors, "content-type": "text/event-stream" }, body: sse(events) });
    const results = (body.messages || []).flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === "tool_result").map((b) => String(b.content));
    if (!seen.first) seen.first = body;
    // once, part-way through the reading, the connection is cut: that step should be asked again
    // and the answer still come (Dec 1: one drop on a phone threw away every talk already read)
    if (results.length === 2 && !seen.dropped) { seen.dropped = true; return route.abort("connectionreset"); }
    if (!results.length) return stream(tool("browse", { conference: "latest" }));
    if (results.length === 1) {
      seen.listing = results[0];
      seen.chosen = [...results[0].matchAll(/^- document (\d+): ([^\[\n]*)\[([^\]]*)\]/gm)].filter((m) => /First Presidency|Quorum of the Twelve|President of The Church/.test(m[3])).map((m) => Number(m[1]));
    }
    const done = results.length - 1; // read calls answered so far
    const next = seen.chosen.slice(done * 6, done * 6 + 6);
    if (results.length > 1) seen.read.push(results[results.length - 1]);
    if (next.length) return stream(tool("read", { documents: next }));
    const all = seen.read.join("\n");
    const a = (all.match(/\[(\d+)\] [^\n]*Jesus Christ/) || [])[1], b = [...all.matchAll(/\[(\d+)\] /g)].map((m) => m[1]).pop();
    return stream(text(`This is the October 2026 conference. Two of the talks read end the same way [${a}], and the last paragraph read was [${b}].`));
  });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(`pageerror: ${e}`));
  await page.goto(BASE);
  await page.fill("div.setup input", PASS); await page.press("div.setup input", "Enter");
  await page.waitForSelector("#homeBody .shelf-grid", { timeout: 120000 });
  const have = await page.evaluate(async () => (await GL.api("outline", {})).conferences.length);
  if (!have) { console.log("ask-set: no general conference in this test library; not tried"); await ctx.close(); return errors; }
  await page.click("#askBtn"); await page.waitForSelector(".ask-input", { timeout: 10000 });
  await page.fill(".ask-input", "Looking at just this latest conference can you look at the first presidency and apostles talks only and find common themes, exact common items, etc.");
  await page.click(".ask-go");
  const answered = await page.waitForFunction(() => /October 2026 conference/.test(document.querySelector(".ask-card .ask-a")?.textContent || ""), null, { timeout: 90000 }).catch(() => null);
  check(seen.dropped === true, "the test should have cut the connection once");
  check(!!answered, `the answer should come: ${(await page.textContent(".ask-card").catch(() => "")).replace(/\s+/g, " ").slice(0, 200)}`);
  // what Claude was sent to begin with: the question, no passages from a search of its words, and the browse tool
  const firstUser = [...(seen.first?.messages || [])].reverse().find((m) => m.role === "user");
  const firstText = typeof firstUser?.content === "string" ? firstUser.content : JSON.stringify(firstUser?.content || "");
  check(/Question: Looking at just this latest conference/.test(firstText) && !/Passages already found/.test(firstText), "the question should go to Claude without a first search of its own words");
  check((seen.first?.tools || []).some((t) => t.name === "browse") && /documents/.test(JSON.stringify((seen.first?.tools || []).find((t) => t.name === "read") || {})), "Claude should be given browse, and read by document");
  const sys = (seen.first?.system || []).map((b) => b.text).join("\n");
  // a quote remembered from a named book (Dec 9: "in Jesus the Christ Talmage says Jesus had a priesthood key to rise
  // again" was searched across the whole library by his words, which are not Talmage's): Claude can keep a search
  // inside one book, and is told to look there for the idea in other words
  const tool = (n) => (seen.first?.tools || []).find((t) => t.name === n) || {};
  check(!!tool("search").input_schema?.properties?.book && !!tool("find_all").input_schema?.properties?.book, "search and find_all should take a book to stay inside");
  check(/remembered passage in a named place/.test(sys) && /Look only in the place he names/.test(sys), "Claude should be told how to find a remembered quote in a named book");
  const kept = await page.evaluate(async () => { const r = await GL.api("search", { q: "faith", limit: 20, asTyped: true, edition: "Book of Mormon" }); return { n: (r.hits || []).length, other: (r.hits || []).filter((h) => !/Book of Mormon/.test(h.book_title || "")).length }; });
  check(kept.n > 0 && kept.other === 0, `a search kept to a book should return only that book (${JSON.stringify(kept)})`);
  check(/about a set of documents/.test(sys) && /never by guessing from memory who holds which calling/.test(sys) && /the limit is forty/.test(sys), "the instructions should say how to answer a question about a set of talks");
  // the listing: the latest conference, every talk, each with its speaker's calling
  const rowsListed = [...seen.listing.matchAll(/^- document \d+: /gm)].length;
  check(/^October 2026 general conference \(the latest held on this device\)/.test(seen.listing) && rowsListed >= 30, `browse should list the latest conference whole (${seen.listing.slice(0, 90)}; ${rowsListed} talks)`);
  check(/Dallin H\. Oaks \[President of The Church of Jesus Christ of Latter-day Saints\], "The Gospel of Jesus Christ Is for All", Sunday Morning Session/.test(seen.listing) && /Tamara W\. Runia \[First Counselor in the Young Women General Presidency\]/.test(seen.listing), "each talk should carry its speaker, calling and session");
  check(seen.chosen.length >= 15 && seen.chosen.length <= 18, `the First Presidency and the Twelve can be told from the callings (${seen.chosen.length} talks)`);
  // the reading: every chosen talk came back, complete
  const all = seen.read.join("\n");
  const heads = [...all.matchAll(/^=== Document (\d+): /gm)].map((m) => Number(m[1]));
  check(heads.length === seen.chosen.length && seen.chosen.every((id) => heads.includes(id)), `every chosen talk should be read (${heads.length} of ${seen.chosen.length})`);
  const whole = await page.evaluate(async (id) => { const d = await GL.api("doc", { id }); const h = new DOMParser().parseFromString(d.body_html, "text/html").body; const ps = [...h.querySelectorAll(".body-block p")].filter((p) => p.id && p.textContent.trim()); return { title: d.title, n: ps.length, last: ps[ps.length - 1].textContent.replace(/\s+/g, " ").trim().slice(-60) }; }, seen.chosen[1]);
  check(all.includes(whole.last), `a talk should be read to its last paragraph (${whole.title}: “…${whole.last}”)`);
  check(!/\[…\]/.test(all) && all.length > 60000, `the talks should not be cut short (${all.length} characters, ${/\[…\]/.test(all) ? "with cuts" : "no cuts"})`);
  const labels = [...all.matchAll(/^=== Document \d+: ([^\n]*) ===$/gm)].map((m) => m[1]);
  check(labels.length > 0 && labels.every((l) => /October 2026/.test(l)) && !/Boyd K\. Packer/.test(seen.listing), `every talk read should be from the latest conference (${labels.filter((l) => !/October 2026/.test(l)).slice(0, 2).join("; ") || "all are"})`);
  // on the screen: only what the answer quotes
  await page.waitForTimeout(600);
  // the answer comes first, the passages it rests on under it (Dec 9: eleven long passages above the answer buried it)
  const orderOk = await page.evaluate(() => { const c = [...document.querySelectorAll(".ask-card")].pop(); const a = c?.querySelector(".ask-a"), f = c?.querySelector(".ask-findings-inline"); return !!(a && f && (a.compareDocumentPosition(f) & Node.DOCUMENT_POSITION_FOLLOWING)); });
  check(orderOk, "the answer should come before the list of passages");
  const shown = await page.evaluate(() => ({ cards: document.querySelectorAll(".findings .finding").length, groups: [...document.querySelectorAll(".findings .group-title")].map((g) => g.textContent), speakers: [...document.querySelectorAll(".findings .finding")].map((f) => f.textContent.slice(0, 60)) }));
  check(shown.cards === 2 && /Cited in the answer \(2\)/.test(shown.groups.join()), `the cards should be the passages the answer quotes (${JSON.stringify(shown).slice(0, 300)})`);
  await page.screenshot({ path: SHOTS + "ask-set.png" });
  await ctx.close();
  return errors;
}
