import assert from "node:assert/strict";
import test from "node:test";
import { compareEffects, compareItems, comparePages } from "../src/compare.ts";
import { matchItems, type Item } from "../src/items.ts";
import type { Effect } from "../src/try-item.ts";

const item = (kind: Item["kind"], name: string, more: Partial<Item> = {}): Item => ({
  kind,
  name,
  area: "page",
  disabled: false,
  ...more,
});
const effect = (more: Partial<Effect> = {}): Effect => ({ offers: [], change: "nothing", sent: [], ...more });
const verdict = (kind: Item["kind"], was: Effect, now: Effect) =>
  compareEffects({ path: "/", viewport: "computer", item: item(kind, "Test"), effect: was }, now)?.verdict;

test("a link gone from the menu is not confused with the same link in the footer", () => {
  const menu = item("link", "Contact", { area: "menu", to: "/contact" });
  const footer = item("link", "Contact", { area: "footer", to: "/contact" });
  assert.deepEqual(matchItems([menu, footer], [footer]), [null, 0]);
});

test("changing counts and letter case do not make an item new", () => {
  assert.deepEqual(matchItems([item("button", "3 likes")], [item("button", "12 Likes")]), [0]);
});

test("a renamed link is a change, a missing one is broken", () => {
  const old = item("link", "Contact", { to: "/contact" });
  const renamed = item("link", "Get in touch", { to: "/contact" });
  assert.deepEqual(matchItems([old], [renamed]), [0]);
  assert.equal(compareItems(old, renamed)?.verdict, "changed");
  assert.equal(compareItems(old, null)?.verdict, "broke");
});

test("only something that worked before can stop working", () => {
  assert.equal(verdict("button", effect({ change: "content" }), effect()), "broke");
  assert.equal(verdict("button", effect(), effect()), undefined);
  assert.equal(verdict("button", effect(), effect({ change: "content" })), undefined);
});

test("a link that opens another page is a change", () => {
  assert.equal(verdict("link", effect({ opened: "/about" }), effect({ opened: "/about/" })), undefined);
  assert.equal(verdict("link", effect({ opened: "/about" }), effect({ opened: "/team" })), "changed");
});

test("a menu that shows less is broken, one with a renamed link is changed", () => {
  const was = effect({ change: "state", offers: ["Help", "Contact"] });
  assert.equal(verdict("button", was, effect({ change: "state", offers: ["Help"] })), "broke");
  assert.equal(verdict("button", was, effect({ change: "state", offers: ["Help", "Write"] })), "changed");
});

test("a form must keep sending to the same address", () => {
  const was = effect({ sent: ["POST /api/contact"] });
  assert.equal(verdict("form", was, effect({ sent: ["POST /api/contact"] })), undefined);
  assert.equal(verdict("form", was, effect({ sent: ["POST /api/other"] })), "broke");
  assert.equal(verdict("form", was, effect({ change: "content" })), "broke");
});

test("a page is only compared when it worked before", () => {
  const good = { path: "/", errors: [], brokenImages: [] };
  assert.equal(comparePages(good, { ...good, failure: "comes up empty" })?.verdict, "broke");
  assert.equal(comparePages(good, { ...good, errors: ["x is not defined"] })?.verdict, "broke");
  assert.equal(comparePages({ ...good, failure: "does not load" }, good), null);
});
