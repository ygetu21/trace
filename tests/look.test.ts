import assert from "node:assert/strict";
import test from "node:test";
import { openSite } from "../src/browser.ts";
import { lookAtPage } from "../src/look.ts";
import { shop } from "./shop/pages.ts";
import { serveShop } from "./shop/server.ts";

test("a look shows what a visitor has at each size", async () => {
  const server = await serveShop(shop);
  const site = await openSite(server.url, AbortSignal.timeout(30_000));
  try {
    const look = await lookAtPage(site, "/");
    const menuNames = (size: "computer" | "phone") =>
      look[size].items.filter(({ area }) => area === "menu").map(({ name }) => name);

    assert.equal(look.title, "Mugs made by hand");
    assert.match(look.computer.text, /shipped every week/);
    // On a phone the menu links are behind a button, which is what the AI has to be able to notice.
    assert.deepEqual(menuNames("computer"), ["Mug Shop", "Products", "About", "Help", "Contact"]);
    assert.deepEqual(menuNames("phone"), ["Mug Shop", "Menu"]);
    assert.equal(look.phone.pictures.length, look.phone.screens);
  } finally {
    await site.close();
    await server.close();
  }
});
