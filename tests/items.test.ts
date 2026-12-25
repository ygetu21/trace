import assert from "node:assert/strict";
import test from "node:test";
import { openSite } from "../src/browser.ts";
import { lookAtPage } from "../src/look.ts";
import { serveShop } from "./shop/server.ts";

const picture = (alt: string) => `<img src="data:," width="40" height="40" alt="${alt}">`;
const page = `<!doctype html><html lang="en"><title>Shop</title>
<a href="/app">${picture("Download our app")}<span> (opens in a new tab)</span></a>
<a href="/logo">${picture("Our shop")}</a>
<a href="/mugs">${picture("Mugs")} Mugs</a>
<a href="/cups">${picture("")} Cups</a></html>`;

test("a link is named after its picture and its text together", async () => {
  const shop = await serveShop({ "/": page });
  const site = await openSite(shop.url, AbortSignal.timeout(30_000));
  try {
    const { computer } = await lookAtPage(site, "/");
    assert.deepEqual(computer.items.map(({ name }) => name), [
      "Download our app (opens in a new tab)",
      "Our shop",
      "Mugs",
      "Cups",
    ]);
  } finally {
    await site.close();
    await shop.close();
  }
});
