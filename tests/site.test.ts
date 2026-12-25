import assert from "node:assert/strict";
import test from "node:test";
import { pageKey, pathIn, siteAt, urlIn, withProtocol } from "../src/site.ts";
import { escapeHtml } from "../src/web-report.ts";

test("a page has the same path on both versions, also when one lives in a folder", () => {
  const live = siteAt("https://example.com/shop/");
  const local = siteAt("http://localhost:3000/");
  const path = pathIn(live, "https://example.com/shop/about?tab=2");
  assert.equal(path, "/about?tab=2");
  assert.equal(urlIn(local, path!), "http://localhost:3000/about?tab=2");
});

test("other sites and folders are not part of the site", () => {
  const site = siteAt("https://example.com/shop/");
  assert.equal(pathIn(site, "https://example.com/blog/"), null);
  assert.equal(pathIn(site, "https://other.com/shop/"), null);
});

test("a closing slash does not make another page", () => {
  assert.equal(pageKey("/about/"), pageKey("/about"));
  assert.equal(pageKey("/"), "/");
});

test("text from a visited site cannot become HTML in the report", () => {
  assert.equal(escapeHtml(`<img src=x onerror="a()">`), "&lt;img src=x onerror=&quot;a()&quot;&gt;");
});

test("an address may leave out https://, and this computer gets http://", () => {
  assert.equal(withProtocol("mysite.com"), "https://mysite.com");
  assert.equal(withProtocol(" localhost:3000/shop "), "http://localhost:3000/shop");
  assert.equal(withProtocol("http://mysite.com"), "http://mysite.com");
});
