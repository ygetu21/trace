import type { Page } from "playwright";
import type { Visit } from "./browser.ts";
import type { Item } from "./items.ts";
import type { Effect } from "./try-item.ts";

const buying = /\b(buy|pay|purchase|checkout|check out)\b/i;
const ANSWER_MS = 3_000;

export function buysSomething({ kind, name }: Item): boolean {
  return kind === "button" && buying.test(name);
}

// Presses a buy button. The request that would start a purchase is stopped, as every request that
// changes something is, and so is moving on to a payment page. That is also what a visitor gets when
// the payment service is down, and then the page should say something.
export async function tryBuying(visit: Visit, press: () => Promise<void>, nothing: Effect): Promise<Effect> {
  const { page } = visit;
  visit.stayHere();
  const addressBefore = page.url();
  const before = await visibleLines(page);
  await page.waitForTimeout(ANSWER_MS);
  if (hasNewLine(before, await visibleLines(page))) {
    return { ...nothing, unsure: "the page keeps changing by itself, so Trace could not tell" };
  }

  visit.stoppedRequests.length = 0;
  visit.outsideResults.length = 0;
  await press();
  await page.waitForTimeout(ANSWER_MS);

  const sent = [...new Set(visit.stoppedRequests)];
  // A stopped GET is the browser on its way to another page, such as a payment page.
  const isLeaving = page.url() !== addressBefore || sent.some((request) => request.startsWith("GET "));
  const outside = [...new Set(visit.outsideResults)];
  const saysSomething = isLeaving || outside.length > 0 || hasNewLine(before, await visibleLines(page));
  if (!sent.length && !saysSomething) return { ...nothing, unsure: "Trace could not see what buying does here" };
  return {
    ...nothing,
    sent,
    change: saysSomething ? "content" : "nothing",
    ...(outside.length && { outside }),
    ...(!saysSomething && { hidesFailure: true }),
  };
}

function visibleLines(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    // Form messages are not always part of the page's text.
    const messages = [...document.querySelectorAll<HTMLInputElement>("input:invalid")].map((field) => field.validationMessage);
    return [...document.body.innerText.split("\n"), ...messages].map((line) => line.trim()).filter(Boolean);
  });
}

function hasNewLine(before: string[], after: string[]): boolean {
  const known = new Set(before);
  return after.some((line) => !known.has(line));
}
