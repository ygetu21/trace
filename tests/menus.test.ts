import assert from "node:assert/strict";
import test from "node:test";
import { checkSite } from "../src/run.ts";
import { serveShop } from "./shop/server.ts";

// Every button says it opened. The panels are how real menus show themselves, or fail to.
const styles = `
[data-panel] { background: gold; width: 80px; height: 40px }
[data-panel=plain], [data-panel=broken] { display: none }
[data-panel=plain].open { display: block }
[data-panel=faded] { opacity: 0 }
[data-panel=faded].open { opacity: 1 }
[data-panel=sliding] { position: fixed; top: 0; right: 0; transform: translateX(100%) }
[data-panel=sliding].open { transform: none }
[data-panel="off screen"] { position: fixed; top: 0; left: -500px }`;

const slow = `setTimeout(() => { document.querySelector("#slow").textContent = "Here at last"; }, 2000)`;
const names = ["plain", "faded", "sliding", "slow", "broken", "off screen"];
const buttons = names
  .map((name) => `<p><button aria-expanded="false" data-opens="${name}">${name}</button></p><div data-panel="${name}">${name === "slow" ? "" : "Panel"}</div>`)
  .join("");
const page = `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><title>Menus</title>
<style>${styles}</style>${buttons}<p id="slow"></p>
<script>
  for (const button of document.querySelectorAll("[data-opens]")) button.addEventListener("click", () => {
    const name = button.dataset.opens;
    const isOpen = document.querySelector('[data-panel="' + name + '"]').classList.toggle("open");
    button.setAttribute("aria-expanded", isOpen);
    if (name === "slow") ${slow};
  });
</script></html>`;

test("a menu that says it opened but shows nothing is reported, and working menus are not", async () => {
  const site = await serveShop({ "/": page });
  try {
    const { findings } = await checkSite(site.url, {
      limits: { pages: 1, attempts: 60 },
      signal: AbortSignal.timeout(180_000),
    });
    const reported = findings.filter(({ kind }) => kind !== "missing").map(({ title }) => title);
    assert.deepEqual(reported.sort(), [
      "The button “broken” says it opened something, but nothing appeared",
      "The button “off screen” says it opened something, but nothing appeared",
    ]);
  } finally {
    await site.close();
  }
});
