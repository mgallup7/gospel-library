import test from "node:test";
import assert from "node:assert/strict";
import { MAX, keep, live, remove, rename, moveFirst, follow, merge, find, clean, restore } from "../../web/lib/places.js";

const alma = (n, pid = null) => ({ uri: `/scriptures/bofm/alma/${n}`, doc_id: 100 + n, title: `Alma ${n}`, where: "Book of Mormon", pid, verse: pid ? Number(pid.slice(1)) : null, book: "alma" });
const john = (n) => ({ uri: `/scriptures/nt/john/${n}`, doc_id: 500 + n, title: `John ${n}`, where: "New Testament", pid: "p1", verse: 1, book: "john" });

test("keep adds boxes in order, and keeping a kept page moves its box to the verse", () => {
  let r = keep([], alma(31, "p5"), { now: 1, id: "a" });
  r = keep(r.list, john(15), { now: 2, id: "b" });
  assert.deepEqual(live(r.list).map((p) => p.title), ["Alma 31", "John 15"]);
  r = keep(r.list, alma(31, "p9"), { now: 3, id: "c" });
  assert.equal(r.again, true);
  assert.equal(live(r.list).length, 2);
  assert.equal(find(r.list, alma(31).uri).pid, "p9");
});

test("with every box full nothing is kept unless he names the box to give up", () => {
  let list = [];
  for (let i = 1; i <= MAX; i++) list = keep(list, alma(i), { now: i, id: `x${i}` }).list;
  const r = keep(list, john(1), { now: 50, id: "new" });
  assert.equal(r.full, true);
  assert.equal(live(r.list).length, MAX);
  const r2 = keep(list, john(1), { now: 51, id: "new", replace: "x3" });
  const boxes = live(r2.list);
  assert.equal(boxes.length, MAX);
  assert.equal(boxes[2].title, "John 1"); // in the box it replaced
  assert.ok(r2.list.some((p) => p.id === "x3" && p.deleted));
});

test("remove, rename and move to first", () => {
  let list = keep([], alma(31), { now: 1, id: "a" }).list;
  list = keep(list, john(15), { now: 2, id: "b" }).list;
  list = rename(list, "b", "  Sunday talk ", 3);
  list = moveFirst(list, "b", 4);
  assert.deepEqual(live(list).map((p) => p.name || p.title), ["Sunday talk", "Alma 31"]);
  list = remove(list, "a", 5);
  assert.deepEqual(live(list).map((p) => p.id), ["b"]);
  assert.ok(list.find((p) => p.id === "a").deleted);
});

test("a box follows the verse and the chapter while he reads on in that book, and stays when he leaves it", () => {
  let list = keep([], alma(31, "p5"), { now: 1, id: "a" }).list;
  let f = follow(list, "a", alma(31, "p12"), { now: 2 });
  assert.equal(f.moved, "verse");
  f = follow(f.list, "a", alma(33, "p4"), { now: 3 });
  assert.equal(f.moved, "page");
  assert.equal(live(f.list)[0].title, "Alma 33");
  const away = follow(f.list, "a", john(3), { now: 4 });
  assert.equal(away.stop, true);
  assert.equal(live(away.list)[0].title, "Alma 33");
  // turning the chapter crosses into the next book
  const stepped = follow(f.list, "a", { ...alma(1), uri: "/scriptures/bofm/hel/1", title: "Helaman 1", book: "hel" }, { stepped: true, now: 5 });
  assert.equal(live(stepped.list)[0].title, "Helaman 1");
});

test("a box does not walk onto a page that has a box of its own", () => {
  let list = keep([], alma(31), { now: 1, id: "a" }).list;
  list = keep(list, alma(32), { now: 2, id: "b" }).list;
  const f = follow(list, "a", alma(32, "p21"), { now: 3 });
  assert.equal(f.stop, true);
  assert.deepEqual(live(f.list).map((p) => p.title), ["Alma 31", "Alma 32"]);
});

test("two devices merge: the later change of each box wins, a removal travels", () => {
  const ipad = keep([], alma(31), { now: 10, id: "a" }).list;
  let phone = merge([], ipad);
  phone = rename(phone, "a", "Faith", 20);
  const ipad2 = remove(ipad, "a", 15);
  assert.equal(live(merge(ipad2, phone, 40)).length, 1); // the rename came later
  assert.equal(live(merge(ipad2, phone, 40))[0].name, "Faith");
  const ipad3 = remove(ipad, "a", 30);
  assert.equal(live(merge(ipad3, phone, 40)).length, 0);
});

test("clean refuses what is not a place", () => {
  assert.equal(clean({ id: "a" }), null);
  assert.equal(clean({ id: "bad id!", uri: "/x" }), null);
  assert.equal(clean({ id: "a", uri: "/x", pid: "<b>" }).pid, null);
});

test("undo puts the boxes back as they were, and the undo wins on a merge", () => {
  const before = keep([], alma(31, "p5"), { now: 1, id: "a" }).list;
  const after = keep(before, john(15), { now: 2, id: "b" }).list;
  const back = restore(before, after, 3);
  assert.deepEqual(live(back).map((p) => p.id), ["a"]);
  assert.deepEqual(live(merge(after, back, 4)).map((p) => p.id), ["a"]);
  const moved = keep(before, alma(31, "p9"), { now: 5 }).list;
  assert.equal(live(restore(before, moved, 6))[0].pid, "p5");
  assert.equal(live(merge(moved, restore(before, moved, 6), 7))[0].pid, "p5");
});
