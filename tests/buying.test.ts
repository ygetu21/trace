import assert from "node:assert/strict";
import test from "node:test";
import { notChecked } from "../src/advice.ts";
import { checkSite } from "../src/run.ts";
import { serveShop } from "./shop/server.ts";

const order = "fetch('/order', { method: 'POST' })";
const say = "document.querySelector('#message').textContent";
const buttons: Record<string, string> = {
  "Buy a mug": `${order}.catch(() => {})`,
  "Buy a cup": `${order}.catch(() => { ${say} = 'Payment is not available right now.' })`,
  "Buy a plate": "location.href = '/checkout'",
  "Buy a bowl": `fetch('/window').then(() => { ${say} = 'Choose a size' })`,
  "Buy a jug": "",
};
const page = `<!doctype html><html lang="en"><title>Shop</title><h1>Shop</h1><p id="message"></p>
${Object.entries(buttons).map(([name, script]) => `<button onclick="${script}">${name}</button>`).join("")}</html>`;

test("a buy button that hides a failed purchase is reported, and nothing is bought", async () => {
  const site = await serveShop({ "/": page, "/window": "ready", "/checkout": page });
  try {
    const { findings, survey } = await checkSite(site.url, {
      limits: { pages: 1, attempts: 20 },
      signal: AbortSignal.timeout(180_000),
    });
    const reported = findings.filter(({ kind }) => kind !== "missing");
    assert.deepEqual(reported.map(({ title }) => title), ["Buying says nothing when it can't start"]);
    assert.match(reported[0]!.evidence!, /“Buy a mug”/);
    assert.ok(notChecked(survey).some((line) => line.includes("Buy a jug")));
    assert.deepEqual(site.writes, []);
  } finally {
    await site.close();
  }
});
