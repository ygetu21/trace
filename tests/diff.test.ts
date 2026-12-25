import assert from "node:assert/strict";
import test from "node:test";
import { diffSites } from "../src/run.ts";
import { brokenShop } from "./shop/breakages.ts";
import { shop } from "./shop/pages.ts";
import { serveShop } from "./shop/server.ts";

// The whole tool in a real browser, once. `npm run score` tries every version of the shop.
test("diff finds what broke, stays quiet about the rest and never sends anything", async () => {
  const before = await serveShop(shop);
  const after = await serveShop({
    ...shop,
    "/contact": brokenShop("the form does not send")["/contact"]!,
    "/products/blue": brokenShop("a button is gone")["/products/blue"]!,
  });
  try {
    const result = await diffSites(before.url, after.url, {
      limits: { pages: 10, attempts: 250 },
      signal: AbortSignal.timeout(180_000),
      withPictures: true,
    });
    assert.deepEqual(result.differences.map(({ subject, now }) => `${subject}: ${now}`).sort(), [
      "button “Save for later”: is gone",
      "form “Send message”: does nothing",
    ]);
    assert(result.differences.every(({ pictures }) => pictures));
    assert(result.before.attempts.some(({ effect }) => effect.sent.includes("POST /api/contact")));
    assert.deepEqual([...before.writes, ...after.writes], []);
  } finally {
    await before.close();
    await after.close();
  }
});
