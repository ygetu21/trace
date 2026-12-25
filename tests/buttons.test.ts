import assert from "node:assert/strict";
import test from "node:test";
import { checkSite } from "../src/run.ts";
import { serveShop } from "./shop/server.ts";

// Each of these works without changing the page's text, which once made Trace call them dead.
const workingButtons: Record<string, string> = {
  share: "navigator.share({ url: '/' })",
  copy: "navigator.clipboard.writeText('x')",
  print: "print()",
  message: "alert('hello')",
  "new tab": "window.open('/')",
  sound: "new Audio('data:audio/wav;base64,UklGRiQAAABXQVZF').play().catch(() => {})",
  drawing: "document.querySelector('canvas').getContext('2d').fillRect(0, 0, 60, 60)",
  color: "document.styleSheets[0].insertRule('#box { background: blue }', 1)",
};
const deadButtons: Record<string, string> = { "dead one": "", "dead two": "void 0" };

const buttons = Object.entries({ ...workingButtons, ...deadButtons })
  .map(([name, script]) => `<p><button onclick="${script}">${name}</button></p>`)
  .join("");
const page = `<!doctype html><html lang="en"><title>Buttons</title>
<style>#box { width: 60px; height: 60px; background: red }</style>
<div id="box"></div><canvas width="60" height="60"></canvas>${buttons}
<p><span id="clock"></span> <span>Pushed around by the clock</span></p>
<script>setInterval(() => { document.querySelector("#clock").textContent = "1".repeat(Date.now() % 9); }, 100)</script></html>`;

test("only the buttons that really do nothing are reported", async () => {
  const site = await serveShop({ "/": page });
  try {
    const { findings } = await checkSite(site.url, {
      limits: { pages: 1, attempts: 60 },
      signal: AbortSignal.timeout(180_000),
    });
    const reported = findings.filter(({ kind }) => kind !== "missing").map(({ title }) => title);
    assert.deepEqual(reported.sort(), [
      "The button “dead one” seems to do nothing",
      "The button “dead two” seems to do nothing",
    ]);
  } finally {
    await site.close();
  }
});
