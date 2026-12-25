import assert from "node:assert/strict";
import test from "node:test";
import { checkSite } from "../src/run.ts";
import { serveShop } from "./shop/server.ts";

const page = (content: string) => `<!doctype html><html lang="en"><title>Shop</title><h1>Shop</h1>${content}</html>`;

test("a page that keeps opening itself again does not stop the check", async () => {
  const restless = page(`<button>Dead</button><script>setInterval(() => location.reload(), 700)</script>`);
  // Too fast to ever be read.
  const frantic = page(`<button>Dead</button><script>setTimeout(() => location.reload(), 50)</script>`);
  const home = page(`<a href="/restless">Restless</a> <a href="/frantic">Frantic</a> <a href="/gone">Old page</a>`);
  const site = await serveShop({ "/": home, "/restless": restless, "/frantic": frantic });
  try {
    const { findings } = await checkSite(site.url, {
      limits: { pages: 4, attempts: 20 },
      signal: AbortSignal.timeout(180_000),
    });
    const broken = findings.filter(({ kind }) => kind === "broken").map(({ title }) => title);
    assert.deepEqual(broken, ["The page /gone answers with an error (HTTP 404)"]);
  } finally {
    await site.close();
  }
});
