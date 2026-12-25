import assert from "node:assert/strict";
import test from "node:test";
import { openSite } from "../src/browser.ts";
import type { Item } from "../src/items.ts";
import { linksToFollow, readLinkedPages } from "../src/linked-pages.ts";
import { lookAtPage, type PageLook, type ScreenLook } from "../src/look.ts";
import { shop } from "./shop/pages.ts";
import { serveShop } from "./shop/server.ts";

const link = (to: string, area: Item["area"] = "page", name = to): Item => ({ kind: "link", name, area, to, disabled: false });
const screen = (...items: Item[]): ScreenLook => ({ screens: 1, text: "", items, pictures: [] });
const lookWith = (computer: Item[], phone: Item[] = []): PageLook => ({
  path: "/",
  title: "",
  description: "",
  computer: screen(...computer),
  phone: screen(...phone),
});

test("menu and footer pages come first, and each page is read once", () => {
  const look = lookWith([link("/blog/1"), link("/pricing", "menu"), link("/#top", "menu"), link("/terms#refunds", "footer")], [
    link("/pricing"),
    link("/phone-only"),
  ]);
  assert.deepEqual(linksToFollow(look), ["/pricing", "/terms", "/blog/1", "/phone-only"]);
});

test("other sites, addresses with a query and risky links are not followed", () => {
  const look = lookWith([link("https://example.com/"), link("/cart?add=1"), link("/account", "page", "Delete account")]);
  assert.deepEqual(linksToFollow(look), []);
});

const pdf = `%PDF-1.4
1 0 obj <</Type/Catalog/Pages 2 0 R>> endobj
2 0 obj <</Type/Pages/Kids[3 0 R]/Count 1>> endobj
3 0 obj <</Type/Page/Parent 2 0 R/MediaBox[0 0 300 300]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>> endobj
4 0 obj <</Length 47>> stream
BT /F1 12 Tf 20 200 Td (Wash by hand only) Tj ET
endstream endobj
5 0 obj <</Type/Font/Subtype/Type1/BaseFont/Helvetica>> endobj
trailer <</Root 1 0 R>>
%%EOF`;

test("linked pages are read, and what could not be read is named", async () => {
  const start = shop["/"]!.replace("</main>", '<a href="/gone">Old page</a> <a href="/guide.pdf">Guide</a> <a href="/damaged.pdf">Damaged</a></main>');
  const server = await serveShop({ ...shop, "/": start, "/guide.pdf": pdf, "/damaged.pdf": "not a PDF" });
  const site = await openSite(server.url, AbortSignal.timeout(60_000));
  try {
    const { read, notRead } = await readLinkedPages(site, await lookAtPage(site, "/"));
    const paths = read.map(({ path }) => path);
    for (const path of ["/products", "/about", "/help", "/contact"]) assert.ok(paths.includes(path), path);
    assert.ok(read.every(({ text }) => text.length > 0));
    assert.equal(read.find(({ path }) => path === "/guide.pdf")?.text, "Wash by hand only");
    assert.deepEqual(notRead, [
      { path: "/gone", reason: "answers with an error (HTTP 404)" },
      { path: "/damaged.pdf", reason: "the PDF could not be read (Invalid PDF structure.)" },
    ]);
  } finally {
    await site.close();
    await server.close();
  }
});
