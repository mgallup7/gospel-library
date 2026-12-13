// The browser tests: the app, served with a library, driven by Playwright at iPad and
// phone sizes. They need a running copy to point at:
//   1. a working database with a few books in it (python -m gospel_library sync --minutes 5 fetches one,
//      or copy data/library.sqlite from a machine that has it), and a passphrase;
//   2. the site built beside it: cp -R web/. site/ && python -m gospel_library bundle --out site/data;
//   3. a static server on it: (cd site && python3 -m http.server 8790).
// Then: GOSPEL_TEST_URL=http://127.0.0.1:8790/ GOSPEL_TEST_PASS="…" node tests/js/browser/run.mjs [spec…]
// Screenshots land in tests/js/browser/shots/ (ignored by git). Playwright comes from PLAYWRIGHT
// (a path to its index.mjs) or from node_modules.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const BASE = process.env.GOSPEL_TEST_URL || "http://127.0.0.1:8790/";
const PASS = process.env.GOSPEL_TEST_PASS || "correct horse battery staple test";
const SHOTS = path.join(here, "shots") + "/";
fs.mkdirSync(SHOTS, { recursive: true });
const pw = process.env.PLAYWRIGHT ? pathToFileURL(process.env.PLAYWRIGHT).href : "playwright";
const engines = await import(pw);
// GOSPEL_BROWSER=webkit runs the same tests in Safari's engine (the WebKit job on GitHub does):
// the iPad and iPhone apps are WebKit, and it scrolls and lays out differently from Chromium
const engineName = process.env.GOSPEL_BROWSER || "chromium";
const chromium = engines[engineName];

// "@suite" stands for the tests named in suite.txt: the ones that must pass before a ship
// (by exact name: "stage" in the suite is not "deck-stage")
const args = process.argv.slice(2);
const exact = new Set(args.includes("@suite") ? fs.readFileSync(path.join(here, "suite.txt"), "utf8").split("\n").map((l) => l.replace(/#.*/, "").trim()).filter(Boolean).map((n) => `${n}.spec.mjs`) : []);
const wanted = args.filter((w) => w !== "@suite");
const specs = fs.readdirSync(here).filter((f) => f.endsWith(".spec.mjs") && ((!wanted.length && !exact.size) || exact.has(f) || wanted.some((w) => f.includes(w)))).sort();
for (const n of exact) if (!fs.existsSync(path.join(here, n))) { console.log(`suite.txt names ${n}, which does not exist`); process.exit(1); }
const browser = await chromium.launch();
let failed = 0, flaky = 0;
const once = async (f) => {
  let errors;
  try { errors = await (await import(pathToFileURL(path.join(here, f)).href + `?t=${Date.now()}`)).default(browser, { BASE, PASS, SHOTS }); }
  catch (err) { errors = [`aborted: ${err.message.replace(/\u001b\[\d+m/g, "").split("\n").filter(Boolean).slice(0, 4).join(" | ")}`]; }
  return (errors || []).filter((e) => !/ERR_TUNNEL_CONNECTION_FAILED|NoModificationAllowedError|removeVfs|another tab/.test(e)); // the sandbox cannot reach the web; a reload can race the old worker for the storage
};
for (const f of specs) {
  const name = f.replace(/\.spec\.mjs$/, "");
  const t0 = Date.now();
  let real = await once(f);
  // in the suite a test that fails is tried once more: passing the second time marks it flaky (printed,
  // to be repaired), failing twice fails the run
  if (real.length && exact.has(f)) {
    const again = await once(f);
    if (!again.length) { flaky++; console.log(`~ ${name} failed once, passed on a second try (flaky):`); for (const e of real) console.log(`    ${e}`); real = []; continue; }
    real = again;
  }
  if (real.length) { failed++; console.log(`✗ ${name} (${((Date.now() - t0) / 1000).toFixed(0)} s)`); for (const e of real) console.log(`    ${e}`); }
  else console.log(`✓ ${name} (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
}
if (flaky) console.log(`${flaky} flaky`);
await browser.close();
console.log(failed ? `${failed} of ${specs.length} failed` : `all ${specs.length} passed`);
process.exit(failed ? 1 : 0);
