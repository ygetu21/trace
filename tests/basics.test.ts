import assert from "node:assert/strict";
import test from "node:test";
import { checkSite } from "../src/run.ts";
import { serveShop } from "./shop/server.ts";

// The first label names the <output> and not the slider, which is easy to miss when reading the code.
const page = `<!doctype html><html lang="en"><title>Fields</title>
<label>Patterns <output>256</output> <input type="range"></label>
<label>Name <input type="text"></label>
<input type="email" aria-label="Email">
<a href="https://example.com/one">One</a> <a href="https://example.com/one">Again</a>
<a href="mailto:someone@example.com">Write</a></html>`;

test("an unnamed field is described, and links to other sites are listed as not tried", async () => {
  const site = await serveShop({ "/": page });
  try {
    const { findings, survey } = await checkSite(site.url, {
      limits: { pages: 1, attempts: 10 },
      signal: AbortSignal.timeout(60_000),
    });
    const finding = findings.find(({ title }) => title === "Some form fields have no label of their own");
    assert.equal(finding?.evidence, "Found: slider “Patterns 256” (the label around it names something else).");
    assert.equal(survey.leftAlone["links to other sites"], 1);
  } finally {
    await site.close();
  }
});
