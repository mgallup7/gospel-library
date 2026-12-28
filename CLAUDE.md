# Working on this app: handoff and specification

This file is for an AI assistant (or a person) picking the project up in a new session.
It records what the app is, how it is built and shipped, the owner's standing rules, what
was learned the hard way, and what is open. The README covers setup and the nightly sync;
this file covers how to work on it. It was written on 10 December 2026 at web version v85,
app build 147. Keep it current: when a rule, a procedure or the open list changes, change
it here in the same commit.

The repo is public. Nothing in it, including this file, names the owner, his work, his
email or his Apple team. He is "the owner" below.

## 1. What it is and who uses it

A personal gospel library: the scriptures (with Hebrew and Greek word data), general
conference, manuals and books (Jesus the Christ, Gospel Principles, Saints, Teachings of
Presidents, Preach My Gospel, the General Handbook, Come, Follow Me), hymns, study helps
(Topical Guide, Bible Dictionary) and the Joseph Smith Papers, copied nightly from the
Church's site, sealed with a passphrase, and held offline on the device.

One user. He uses it only by touch, on an iPad and an iPhone, as an installed app from
TestFlight (a WKWebView wrapper) and as the same web app at the GitHub Pages address. An
Android build is produced from the same code for a family member. He prepares talks and
trainings from it: searching, reading, chasing footnotes and cross-references, collecting
passages on a deck, presenting, and asking Claude questions over the library.

The standard is the best current iPad apps (Apple Books, Notes, Freeform, the Church's own
Gospel Library, Logos), not a good web page. Design and workflow lead.

## 2. How it is put together

- `gospel_library/` (Python): fetches and parses the Church site (`parse.py`), stores it
  (`db.py`, class `Store`, SQLite), builds meaning vectors (`embed.py`), Hebrew and Greek
  word data (`originals.py`), and seals the bundle the devices download. Commands in
  `__main__.py`: `sync`, `bundle`, `embed`, `originals`, `rebuild`, `seed`, `serve`,
  `search`, `discover`. Shelves are listed in `config.py`.
- `web/` (the app, plain JavaScript modules, no framework, no build step):
  - `index.html`, `app.css`, `app.js` (about 5,300 lines: navigation, history and the
    trail, the reader, footnote pop-up, search list, hymns, full screen, list divider,
    keep-awake, the `window.GL` API other modules use).
  - `engine.js`: a worker holding sqlite-wasm with FTS5. `GL.api(method, params)` calls it
    (`search`, `matches`, `doc`, `browse`, `outline`, `hymns`, `resolve`, and more).
  - `semantic.js`, `model-worker.js`: search by meaning (an ONNX model, 35 MB).
  - `ask.js`: asking Claude (section 7). `deck.js`: the deck, board, Present, PowerPoint.
    `beside.js`: Split, the second pane on an iPad. `original.js`: Hebrew and Greek tiles
    and the lexicon sheet. `marks.js`, `studies.js`: highlights, notes, his own study
    pages. `sync.js`: his marks and studies sealed to a private repo with a token held
    only on the device. `touch.js`: gestures. `sw.js`: the service worker.
  - `lib/`: `query.js` (query parsing and the `SCOPES` map), `scriptures.js` (reference
    parsing; mirrored from Python and checked against `tests/fixtures/parsers.json`),
    `markdown.js` (renders answers and checks every quotation against the passages).
- `native/`: Capacitor 8. `native/ios/App/App/SceneDelegate.swift` holds
  `LibraryViewController` (a `CAPBridgeViewController`) and a `WindowsPlugin` with methods
  `open`, `current`, `remember`, `awake`, `chrome`, `side` (the Duo column, section 4). `native/android/` is the Android shell.
- `.github/workflows/`:
  - `sync.yml`: nightly, and by hand. Fetches, bundles and publishes the Pages site.
  - `native.yml`: on any push to `main` touching `web/**` or `native/**`. Builds Android
    (artifact `library-android`), runs the iOS simulator check, uploads to TestFlight.
  - `webkit.yml`: runs named browser tests in WebKit against the published library, with
    the web files of the branch it is run on (section 5).
  - `slice.yml`: exports a sealed slice of the real library to a `test-slice*` branch.
  - `recover.yml`: restores saved state from the last published copy. `probe.yml`: one-off
    probes.
  - `count.yml`: by hand. How often words appear in a collection (inputs `collections`,
    `words`, and `pages`: page addresses to fetch with `bin/fetch-pages.py` in place of
    reading the table of contents, from the content API or else the page itself): runs
    `bin/count-words.py`, prints numbers only (the word itself, its verb forms, its whole
    family, per page by address). Dispatch it with the same REST call as `sync.yml`
    (section 4).

## 3. The owner's standing rules

These hold until he says otherwise.

Writing to him:
- No em dashes. No AI-sounding prose. Plain words, the result first, short.
- Tell him what changed in his words, not in file names. Give a short device checklist
  and say plainly what was not tested.
- For gospel questions, anchor in the original languages (Hebrew, Greek, Aramaic) first.
- Ask before generating `.md` files outside this repo.

Secrets and privacy:
- Never paste or print a real Anthropic API key (they start `sk-ant-`) or the sync token
  (`github_pat_...`). The API key lives only in the device's storage (`gospel.apiKey`) and
  is sent only to api.anthropic.com. Tests use the fake `sk-ant-test-not-a-key`.
- Repository secrets (`LIBRARY_PASSPHRASE`, `APPLE_TEAM_ID`, `ASC_KEY_ID`,
  `ASC_ISSUER_ID`, `ASC_KEY_P8`, `ANDROID_SIGNING`) are never pasted into chat or printed
  in a log.
- No personal particulars in any file here. His standing instructions for Ask and his
  private writing skills live only on his devices and never go into this repo or through
  a build log.
- Library text is never published in the clear from this repo. Test slices are sealed;
  CI logs print numbers and test names, not page text; no screenshots as CI artifacts.
- No letters are written from the app.

Working:
- Do not work on his computer. Builds and automation run from GitHub.
- Deleting anything on GitHub (a branch, a run, a release) needs his yes first. He has
  decided to keep the `test-slice` branches; do not ask again.
- Do not spawn subagents unless he asks. "The panel" on this app means the review panel
  (section 8), which he does ask for by name.
- A change to how the app is laid out or navigated goes to him as a choice first, with
  the recommended option stated. Fixes to things that are broken do not wait.

## 4. Shipping

1. Work on a side branch when the work is unfinished; commit and push as you go.
2. Any change under `web/` bumps the service worker's `SHELL` name in `web/sw.js`
   (`gospel-shell-vNN`), and `tests/js/browser/shell.spec.mjs` must carry the same name.
   The version he hears about is that number (v85).
3. Run before merging: `node --test tests/js/*.test.mjs`, `python3 -m pytest -q
   tests/test_library.py`, and the browser tests that touch what changed (section 5).
   Pushing a work branch that touches `web/` starts the regression suite in WebKit by
   itself (`webkit.yml`, `@suite`); it must be green before merging. On `main`,
   `native.yml` runs the unit tests and the same suite first, and a failure stops
   TestFlight and the Android file (about 30 minutes added to a ship).
4. Merge to `main` and push. That starts `native.yml` by itself. Start the website
   publish by hand:
   `gh api -X POST repos/OWNER/REPO/actions/workflows/sync.yml/dispatches -f ref=main -f "inputs[jsp_minutes]=1" -f "inputs[embed_minutes]=1"`
   (`gh workflow run` has not worked from the assistant's environment; the REST call does.)
5. Wait for both runs of that commit to finish before the next push to `main` (a newer
   push cancels the build in flight). Read the build number from the `native.yml` log
   (`build number NNN`).
6. Tell him the build number only after allowing for Apple's processing: an accepted
   upload takes 5 to 20 minutes to appear in TestFlight. The Android file is the
   `library-android` artifact on the run's page (he needs to be signed in to GitHub).
7. A failed `sync.yml` means the website did not update even if the app build succeeded.
   Read the failed step; do not report "shipped" until both are green.

The 89 books added to Books and manuals on 18 Dec 2026 (about 5,600 pages) come in over the
first night or two after they ship; that many pages added is expected then, not lost state.

Ship small, one piece at a time. Anything that changes how the library loads, updates or
stores data ships alone and he confirms it on a device before the next piece. A sync that
takes hours or reports thousands of pages added has lost its saved state: stop and run
`recover.yml` before anything else.

Commits are made as `git -c user.name="Claude" -c user.email="noreply@anthropic.com"
commit`, with the session's own attribution trailers.

Known limits of the native shell: Capacitor's view controller does not allow overriding
`prefersStatusBarHidden` or `prefersHomeIndicatorAutoHidden` (compile error); the status
bar is hidden with `setStatusBarVisible(_:)` and the home indicator stays. The iOS jobs run on
GitHub's `xcode-27` machines (newest Xcode there, 27.2 on 17 Dec 2026): an app built with an
older SDK runs on the iPhone Duo in a compatibility box (an iPhone mini's 375-point shape,
letterboxed), and Apple requires the 27 SDK from April 2027.

The iPhone Duo (foldable, Oct 2026): front screen 466 x 678 points, open screen 669 x 951
(both 3x; measured from his screenshots, 28 Dec 2026). Apple's "Designing for iPhone Duo" (Vertical controls): on the front screen
and on the open screen on its side, the toolbar and the tab bar stand in one column on the
trailing edge, under the Dynamic Island and status bar (84 points; `safe-area-inset-right`, top
inset 0): Back first, then actions, then the overflow menu, then the tabs, with a space between the bars. The open screen
upright keeps horizontal bars. The owner asked for this exactly (27 Dec 2026). `Side` in `app.js`
sets `body.side` when one side inset is 44 or more, the other under 2 and the top under 2 (an
iPhone on its side has both sides; upright Duo has a top inset), `--col-w`, and `--side-top` (`Side.head`): a table measured on his Duo, 172 on the front screen and 120 on
the open screen on its side (the clock's group ends at 151 and 98 there; Apple's drawing leaves 19 pt
before Back), pushed lower if iOS 27.1's occlusion reserved regions reach further (their frames include Apple's margin; the Duo simulator's front screen reports the column's head region as 0 to 174, so 174 there) (native
`columnReport`, read by `Windows.side` and pushed as the window event `glside` from a `ColumnProbe`
that UIKit re-lays out when a region changes, such as a Live Activity). One number cannot serve both
poses: 108 sat under the clock on the front screen (v95). `statusBarFrame` is useless there (2 pt).
The safe area also arrives after start, so `Side` watches a probe with a ResizeObserver. Controls
stand on the clock's axis, 35 pt in from the column's inner edge; 22 pt between toolbar and tabs. In that mode
the reader bar is `position: fixed` in the column (`fitReaderBar` sets `col-tight` instead of the
width levels; `sideTitle` moves the crumb to a `.side-title` line over the page), `#tabs` follow the
toolbar down the column (`--side-tool`, `Side.stack`; he found them too low at the foot, 27 Dec), the Aa menu becomes the ellipsis overflow and opens beside the column, sheets
and toasts stop at `--col-w`, and the bar never steps aside (touch.js). `main` is padded by
`--safe-right` and resets it to 0 inside the panes. The simulator cannot be unfolded from the
command line, so only the front screen is checked in CI (native.yml fails if the page does not
report `side: right` there; it prints the `GL-SIDE` line with the status bar frame).

## 5. Testing, and why passing is not enough

The hard lesson of this project: a change can pass every test and still fail on his
devices. It has happened with a new kind of frame for study pages, a delta that dropped
book contents, a rail button seated on an event the app's web view never delivered, the
keyboard shortcut bar, and a page dropped to its foot by a finger's leftover momentum. So:

- Every report to him says what could not be checked without the device.
- Use only long-supported web APIs in loading, update and storage paths.
- Reproduce before fixing where possible; when it cannot be reproduced, say the fix is
  aimed at the most likely cause, not a proven one.

Layers:
- Unit: `node --test tests/js/*.test.mjs` (also parses every web file as a module and
  checks the shell file list) and `pytest tests/test_library.py`.
- Browser: `tests/js/browser/run.mjs [names...]`, about 76 specs, driven by Playwright.
  Env: `PLAYWRIGHT` (path to playwright's `index.mjs`), `GOSPEL_TEST_URL`,
  `GOSPEL_TEST_PASS`, `GOSPEL_BROWSER` (`chromium` default, or `webkit`),
  `GOSPEL_VERBOSE`. Specs fill `div.setup input` with the passphrase and wait for
  `#homeBody .shelf-grid`. Use `hasTouch` and real `page.touchscreen.tap`. Viewports:
  393x852 (iPhone), 1180x820 and 820x1180 (iPad).
- The test library and the regression suite. `page-kinds` walks every collection in the
  library, keeps about 53 pages that between them hold every kind of block (each
  collection; verses, footnotes, hymns with and without a chorus or closing note, poetry,
  pictures, tables, lists, quotations, headings; and every distinct tag and class seen in
  a 216-page sample) and opens each on a phone and an iPad, light and dark (Playwright's
  `emulateMedia`). Rules: nothing wider than the screen, no block over the one before,
  even spacing in runs of one kind, contrast 3:1 or more, text 10 px or more, no hidden
  words, no broken picture, a footnote tap opens the pop-up. It first plants one fault of
  each kind and fails if a rule misses it. Faults judged not worth failing a ship sit in
  its `KNOWN` list and are printed every run. `tests/js/browser/suite.txt` lists the
  specs that must pass (`run.mjs @suite`): on 13 Dec 2026 the 27 of 73 that passed in
  WebKit against the real library. Repair a failing spec, then add it there. In the suite
  a failed spec gets one retry; passing then prints it as flaky (`stage`, `undo-more` and
  `websearch` each failed once on 13 Dec), failing twice fails the run.
- WebKit on GitHub: `webkit.yml` (input `specs`, default `@suite`) runs specs in Safari's engine on a Mac
  against the real published library. It is the closest thing to the devices available
  without them. It does not reproduce real-finger behaviour (momentum, the system
  keyboard). Several older specs fail there for test reasons (`reader`, `trail`,
  `reload-place`, `hymns` (the pad never shows), the same on `main`); compare against a `main` run before blaming a
  change.
- iPhone Duo: `native.yml` starts the app on the Duo simulator too and fails if the page is
  375 points wide (the compatibility box) or does not take the column (`side`); the check line
  carries `vw`, `vh`, `sw`, `sh`, `dpr`, `safe` [top, right, bottom, left] and `side`. The `duo`
  spec (in the suite) sets those insets through the `--safe-*` variables before the app starts
  (a style planted on `document.documentElement` in an init script: the app reads the safe area
  as it boots), and checks the column (Back and four tabs inside it, in order, 44 pt, below
  `--side-top`; the menu opens on screen), that nothing else sits in it, that upright takes no
  column, and that folding keeps the verse in view.
- iOS simulator: `native.yml` reads a `GL-NATIVE-CHECK {...}` line the app logs at start
  and fails the build if `fullRail` is not true. Extend that line for native-only checks.
  The three simulator steps run under `.github/scripts/bounded.sh` (25, 30, 25 minutes; the
  owner chose this on 19 Dec 2026): a step still starting its simulator when time runs out passes
  with a warning and the later ones are skipped, so a slow GitHub Mac does not block TestFlight.
  A check that runs and fails still fails the `ios` job. TestFlight waits only on the unit tests
  and the WebKit suite, not on `ios`, which runs alongside (the owner's choice, 19 Dec 2026):
  read its result and look for that warning before saying a build was checked on the simulator.

A local test bench (the assistant's scratch space is wiped between sessions, so expect to
rebuild it):
1. Make a key pair: `openssl genrsa -out key.pem 3072; openssl rsa -in key.pem -pubout`.
   Keep `key.pem` out of the repo. Put the public half in `slice.yml` (the `BEGIN PUBLIC
   KEY` block), merge that to `main`.
   (The key need not be on `main`: dispatch `slice.yml` with `ref` set to a work branch that carries
   the new public key, as on 18 Dec. Fetch the sealed files through the git blobs API
   (`gh api repos/OWNER/REPO/git/blobs/SHA --jq .content | base64 -d`): the contents API's raw
   download came back altered once.)
2. Dispatch `slice.yml` with `collections` (for example `scriptures study-helps hymns`,
   `general-conference` with `since_year`, or `manuals`) and `branch` (must be
   `test-slice` or `test-slice-*`). Existing slice branches were sealed with a key that
   no longer exists; re-run the job to refresh them.
3. Unseal: `openssl pkeyutl -decrypt -inkey key.pem -in k.enc -out k -pkeyopt
   rsa_padding_mode:oaep`, then `openssl enc -d -aes-256-ctr -pbkdf2 -pass file:k -in
   slice.enc -out slice.sqlite.gz`, then gunzip.
4. Load: `PYTHONPATH=. python3 tests/tools/load_slice.py slice.sqlite SRC [--append]`.
   Word data: `GOSPEL_LIBRARY_DATA=SRC python -m gospel_library originals`.
5. Bundle and serve: `GOSPEL_LIBRARY_DATA=SRC LIBRARY_PASSPHRASE="correct horse battery
   staple test" python3 -m gospel_library bundle --out SITE/data`, copy `web/` into
   `SITE`, add `SITE/vendor/ort` (from `npm pack onnxruntime-web`) and a stub `model/`,
   then `python3 -m http.server` in `SITE`.
6. A stand-in for the model: `tests/tools/stub_model.py`. Ask specs stub
   `api.anthropic.com` by intercepting the request.

Tests that fail on the bench for reasons that predate recent work (written for an older,
smaller test library): `findline`, `fix-a`, `footnote-chase`, `footnote-entry`, `links`,
`meaning-kept`, `nav3`, `panel2`, `papers-cite`, `studies-and-links`. `shell`,
`deck-link-undo` (about one run in four) and a footnote swipe are flaky. None has been
repaired; doing so is open work.

What cannot be tested by the assistant at all: the real model's answers in Ask (the key is
on his device only), the system keyboard, real-finger scrolling, TestFlight itself.

## 6. Feature map (where things are)

- History and Back: `push`, `rememberScroll`, `keepPlace`, `openOverlay`, the popstate
  restore in `app.js`. The Back button in the reader bar is `.trail-back`
  (`trailButton`, `backLabel`).
- Placing a page: `holdPlace(aim)`, `offsetFor(target)`, `releasePlace` (v84). A place is
  written and re-written until the page settles: about 1.6 s after a finger drag, 0.45 s
  otherwise, ending at the first touch outside a pop-up. `focusParagraph` lands the verse
  a quarter of the way down and washes it for two seconds (`.arrived`). `renderDoc`
  toggles the pane's overflow to stop a leftover flick. Anything else that scrolls the
  reader by script within that window must call `GL.releasePlace()`, and a test that
  scrolls by script straight after opening a page must wait about 600 ms.
- Footnote pop-up: `.fn-page`, `.fn-chip`, `.peek-row .primary` (Open), `keepNote`,
  `resumeNote` (the page's own note returns after Back), `hideNote`. He likes the paging
  between references; do not redesign it.
- Search within a place: `state.within = {k, v, name}`, `placeOf`, `withinParam`, URL
  `in=` and `inn=`, engine `keepWithin`.
- Hymns: engine `hymns()`; `hymnPad` (number pad), today's hymns (`hymnToday`,
  `hymnChips`), `Awake` (screen kept on for hymns and while Claude works).
- Full screen: `Full` in `app.js` (`body.fs`, `.fs-out`, `.fs-btn` on the phone,
  `.fs-rail` in the iPad rail), native `chrome({hidden})`.
- List divider: `.ld-div`, CSS var `--list-w`, store `listWidth`.
- A shelf under headings: `browseCollection` reads `web/lib/shelf-groups.js`, written by
  `bin/gen-web-data.py` from a collection's `groups` in `config.py` (Books and manuals:
  Books, Teachings of Presidents, Church history, Institute, Seminary, Come, Follow Me earlier
  years, Missionary lessons, Gospel Doctrine, older manuals), with the headings as chips
  (`.shelf-jump`). Add a book in `config.py`, run `bin/gen-web-data.py`, bump the shell.
- Your places (v93): the boxes at the top of the library. `placesSection`, `Places`, `keepBtn`,
  `followReading`, `openPlace` in `app.js`; rules in `web/lib/places.js` (up to 10, keep, follow,
  merge, restore for Undo). Keep is the bookmark in the reader bar (in the Aa menu on a phone);
  the first box is the automatic "where you were" with its own Keep. A box opened follows him
  while he reads that book or turns the chapter (his choice, 21 Dec 2026); another book or a search
  leaves it. Hold a box: Rename, Move to first, Remove (with Undo). Synced as the list `places`
  beside `marks`. Tests `places.test.mjs`, browser spec `places`.
- Split: `beside.js` (look, Swap, linked scrolling `parallel`/`follow`, the list over the
  pane, per-side text size).
- Keyboard on iOS: `keyboardCame`, `covered(by:)`, and a `contentOffset` observer in
  `SceneDelegate.swift`. Coverage under 160 pt is the shortcut bar, not a keyboard.

## 7. Ask (Claude over the library)

`web/ask.js`. The system prompt is assembled from `CORE`, `TOOLS_GUIDE`, the mode, an
honest inventory of what the device holds, his standing instructions (kept on the device),
his skills and remembered notes. Tools: `search`, `find_all`, `browse`, `read` (up to six
whole documents), `original`, `lexicon`, `my_notes`, `remember`. `MAX_TOOL_CALLS = 40`.
Stall wait five minutes. A dropped connection retries that step up to three times
(`DROP_WAITS`) and waits for the app to be on screen again.

What he expects, and what `TOOLS_GUIDE` now says:
- Decide what kind of question it is. A question about a set of documents ("the last
  conference's First Presidency and apostles' talks") is answered by `browse` and whole
  `read`s, never by searching for the question's words and never from memory of who holds
  which calling.
- A remembered passage in a named place ("in Jesus the Christ Talmage says...") is looked
  for inside that book (`book:` on `search` and `find_all`, scope `books`), by the idea in
  several wordings, and the answer says plainly when his remembered word is not the
  author's.
- The answer comes first, in one to three sentences; then only the sentences that prove
  it, with chapter and heading; then anything that changes how he would use it. Two to
  five passages cited, not eleven. The answer is drawn above the passage cards; long
  cards fold to four lines; uncited passages wait behind "Also found along the way".
- His measure is the assistant's own answers in chat. When Ask does worse than that, the
  cause has been the tools or the instructions each time, not the model.

## 8. The review panel

He asks for "the panel" on a feature or the whole app. It is a set of independent
reviewers run in parallel (touch-first design, every-tap workflow, interaction and
platform, practitioner; for a full review also engineering, QA, performance, undo, links,
Ask, security, newcomer), each given a written brief with his words verbatim, the code
paths, how to run the bench, and the rules: do not change files, cite file and line, say
what to keep, rank by what it does for his week, mark what needs the device, under 800 to
900 words, no em dashes. The assistant then consolidates, checks each claim against the
code before fixing, fixes what is broken, and brings navigation changes to him as choices.

## 9. State on 10 December 2026

Shipped: web v96 (28 Dec 2026): the column's head per pose (table plus iOS reserved regions), controls on the clock's axis, after the panel (platform, design, QA) measured his screenshots; the `duo` spec now checks against the measured clock, not the app's own number. Before that, web v95 (27 Dec 2026): the column's tabs raised to follow the toolbar (or the clock) instead of the foot, and the column begins at 108 px, after his Duo screenshot. Before that, web v94, TestFlight build 167 (27 Dec 2026): the iPhone Duo's side column, as Apple designs it (his ask,
"follow it exactly from apple"), after a five-lens panel (design, interaction, workflow,
platform, QA, held to Apple's Duo HIG). Also from the panel: the place kept when unfolding right
after a jump (`holdPlace` takes the place as it ends), the reader bar no longer stepping aside on
the app's own scroll to a verse (`GL.placing` in touch.js), Filters and the toast kept out of the
strip, a bare Back and the footnote arrows 44 pt. Not built, his choice if he wants it: list and
page side by side on the open screen upright (Mail does this); Close and Open of the footnote
pop-up in the column; even column counts for Your places on the open screen.

Before that: web v93 (21 Dec 2026): Your places. Up to ten small boxes at the top of the library,
each a page he kept with the bookmark in the reader bar, beside the automatic "where you were"
(two boxes wide). A box reads as one reference (Alma 31:5), three across on a phone and the Duo.
A box opened follows him through that book (his choice); hold a box to rename, move or remove.
Synced with his marks. Waiting on him: press and hold with a real finger, sync between his devices,
the open Duo screens.

Before that: web v91 (18 Dec 2026): he stays where he was. Places are kept as a verse and its
height, not pixels (`takePlace`, `aimAt`, `keepVerse` in `app.js`; `rememberScroll` saves
`scroll.verse`), so Greek/Hebrew on or off, text size, turning the iPad and Back all keep the verse
(the first verse that begins in view, or the arrival verse while it is near the quarter line). On the
phone a search typed over a page keeps the page's place (`showList` marks `leavingScroll.covered`).
The Scriptures shelf opens at the book read last (`scriptureBook` in the store, `bringIntoList`), a
book's chapters mark and show the chapter, the heading names the book. 44 pt targets for book chips,
the crumb, tiles, the Greek switch. Test `keep-place` (in the suite) runs each case on a phone and an
iPad, and again with `overflow-anchor: none` injected: Chromium's own scroll anchoring hides a broken
keeper, and Safari has it only from 27. The panel report (18 Dec) is a Claude Doc; its backlog and
four layout choices (Back's label on Bible pages on the phone, edge swipe in the installed app, the
iPad's list folding upright, the footnote reopening over the phone's tab bar) wait on him.

Before that: web v90 (17 Dec 2026): the iPhone Duo version: built with Xcode 27 so it fills
both screens, words and buttons kept clear of the Duo's right-hand strip (`duo` spec), every
orientation on the iPhone. `tokenizers` held below 1.0 (1.0 dropped `BertWordPieceTokenizer`
and broke the unit tests).

Before that: web v89 (13 Dec 2026): a word-for-word line above each verse's Hebrew and Greek tiles
(`literalLine` in `web/lib/step.js`, test `orig-line`) and a right-to-left cue on the Hebrew.

Recent work, newest first: the Hebrew and Greek line read across, built from STEP's glosses (pronoun
endings moved before the noun, <notes> dropped, supplied words in italics, pauses from the Hebrew
accents), and the `stage` test repaired (it tapped faded controls; v89); the test library (`page-kinds`) and the regression suite, which now block a build; pages no longer pushed sideways on a phone by long links or wide Papers tables, footnote markers at least 10 px (v88, found by `page-kinds`); hymns spaced evenly, a gap after every verse and chorus, [Chorus]
on its words, the newer book's note set apart (v87, checked by `hymn-spacing`); one Back per
page in a footnote chase (v86); Ask answers first with folded passages and can search inside a
named book (v85); footnote journey fixes, `holdPlace`, the WebKit job (v84); a dropped
connection loses one step not the answer, screen held on while Claude works (v83); Ask
browse tool and whole-talk reading, 40 steps (v81); Split look and behaviours, linked
scrolling, per-side text size (v78 to v80); full screen and the list divider (v77); hymn
number pad, today's hymns, keep-awake (v75, v76); search kept to the place tapped in the
tree (v74).

Waiting on him to confirm on a device:
- That Open from a footnote now lands on the verse and Back returns to the place (v84).
  The fault could not be reproduced off the device; the fix targets leftover scroll
  momentum. If it persists: was it on Open or on Back, iPad or iPhone.
- The white band above the keyboard's shortcut bar when typing in Ask (v81).
- Ask's answer to the Talmage question and to the conference-commonalities question with
  the real model.

Waiting on his decision (from the footnote panel, not built):
1. One Back per page: three references deep takes six Backs today because each Back
   first reopens the pop-up. Proposed: reopen it only on the page where the chase began.
2. A "Back to Alma 32:13" control from the second hop, and Back naming the verse.
3. "Open beside" as the main button on an iPad in landscape.

The site's new frame (found 14 Dec, repaired 18 Dec 2026): the Church moved the Gospel Library
to a new web frame. The content API answers 404 for every page and pages carry no
`window.__INITIAL_STATE__`, so the sync brought nothing new in and set re-checked pages aside
as gone. Each page still holds its original payload (meta, body, footnotes) in its React data
(`self.__next_f.push`); `fetch.payload_from_page` reads it, puts back the footnote letters
the new frame moved into `data-value`, and the fetcher stops asking the API after three such
pages. On its first run the sync looks again, once, at what the old reader set aside (meta key
`revived-after-new-frame`). Library listings (`/study/books-and-lessons` and so on) carry no
payload; `bin/survey-library.py` (the probe job with url `survey`) walks them by their links
and lists the books the library lacks.

Open work not asked for yet: repair the 44 specs that fail in WebKit against the real
library (most were written for the old bench and Chromium) and add them to `suite.txt`;
the flaky ones (`phone-reach` also fails on main: Alma 32 never opens); a Back the thumb can reach on the phone, or
the edge swipe (`allowsBackForwardNavigationGestures` is not turned on natively); keep
the old page on screen while the next one loads, in place of "Opening…".
