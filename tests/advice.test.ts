import assert from "node:assert/strict";
import test from "node:test";
import { adviseOn, notChecked } from "../src/advice.ts";
import type { Item } from "../src/items.ts";
import type { Survey } from "../src/survey.ts";
import { nothing, type Effect } from "../src/try-item.ts";

const button: Item = { kind: "button", name: "Save", area: "page", disabled: false };
const surveyWith = (effect: Partial<Effect>, page = {}): Survey => ({
  address: "https://example.com/",
  pages: [{ path: "/", errors: [], brokenImages: [], ...page }],
  attempts: [{ path: "/", viewport: "computer", item: button, effect: { ...nothing, ...effect } }],
  leftAlone: {},
});
const kinds = (survey: Survey) => adviseOn(survey, false).map(({ kind }) => kind);

test("what Trace could not check is never blamed on the site", () => {
  const survey = surveyWith({ unsure: "Trace could not press it in time" }, { unsure: "it did not let Trace in (HTTP 403)" });
  assert.deepEqual(kinds(survey), []);
  assert.equal(notChecked(survey).length, 2);
});

test("a button that works or reacts to the pointer is fine", () => {
  assert.deepEqual(kinds(surveyWith({ change: "content" })), []);
  assert.deepEqual(kinds(surveyWith({ reactsToPointer: true })), []);
});

test("a dead button is something to look at, a failing one is broken", () => {
  assert.deepEqual(kinds(surveyWith({})), ["look"]);
  assert.deepEqual(kinds(surveyWith({ change: "content", problem: "script error: x is not defined" })), ["broken"]);
});

test("a page that is down is listed once, not for every link to it", () => {
  const down = surveyWith({ opened: "/", problem: "it opens a page that answers with an error (HTTP 404)" }, { failure: "answers with an error (HTTP 404)" });
  assert.deepEqual(kinds(down), ["broken"]);
});
