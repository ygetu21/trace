import type { ElementHandle, Frame, Page, Response } from "playwright";
import type { Visit } from "./browser.ts";
import { notForTrace } from "./not-for-trace.ts";
import { findItems, type FoundItems, type Item } from "./items.ts";
import { watchPage, type PageChange } from "./page-changes.ts";
import { screenChange } from "./screen-change.ts";
import { pathIn, type Site } from "./site.ts";
import { buysSomething, tryBuying } from "./try-buying.ts";

// What happened when Trace used an item.
export interface Effect {
  // The page it opened.
  opened?: string;
  // What it gives the visitor: the links and buttons a menu shows, or the fields of a form.
  offers: string[];
  change: PageChange;
  // Requests it tried to send, such as "POST /api/contact". Trace stops them before they leave.
  sent: string[];
  // What it did outside the page, such as "opens the share menu".
  outside?: string[];
  // Pointing at it already does something, so a click may not have to.
  reactsToPointer?: boolean;
  // The button says it opened something, but nothing appeared on the screen.
  opensNothing?: boolean;
  // A buy button could not reach the shop, and the page did not tell the visitor.
  hidesFailure?: boolean;
  // What went wrong on the site: something covers it, or it caused a script error.
  problem?: string;
  // Why Trace could not find out. This says something about Trace, not about the site.
  unsure?: string;
}

export const nothing: Effect = { offers: [], change: "nothing", sent: [] };

const RESULT_TIMEOUT_MS = 1_500;
const OPEN_TIMEOUT_MS = 6_000;
const CONTENT_DELAY_MS = 400;
const SLOW_MENU_MS = 3_000;
const POLL_MS = 100;

export function didSomething(effect: Effect): boolean {
  return Boolean(effect.opened || effect.outside?.length) || effect.change !== "nothing" || effect.sent.length > 0;
}

// Whether a visitor would say it works, even if only pointing at it does something.
export function works(effect: Effect): boolean {
  return !effect.opensNothing && !effect.hidesFailure && (didSomething(effect) || Boolean(effect.reactsToPointer));
}

// `lookClosely` also compares the screen before and after a press. It is slower, and used before
// saying that a button does nothing.
export async function tryItem(
  visit: Visit,
  site: Site,
  found: FoundItems,
  index: number,
  lookClosely = false,
): Promise<Effect> {
  const item = found.items[index]!;
  if (item.disabled) return { ...nothing, problem: "it is switched off" };
  const element = await found.elementOf(index);
  // Leftovers from loading the page or from an item tried before this one.
  visit.errors.length = 0;
  try {
    if (item.kind === "link") return await followLink(visit, site, element);
    if (item.kind === "form") return await sendForm(visit, site, element, item.fields ?? []);
    if (buysSomething(item)) return await tryBuying(visit, () => press(visit, element), nothing);
    return await pressButton(visit, site, found, element, lookClosely);
  } catch (error) {
    return { ...nothing, ...whyNotUsed(error as Error) };
  }
}

async function followLink(visit: Visit, site: Site, element: ElementHandle<Element>): Promise<Effect> {
  const { page } = visit;
  let status = 200;
  // The address can stay the same, when a link such as "Home" leads back to this page.
  let hasOpened = false;
  const noticeOpening = (frame: Frame) => {
    if (frame === page.mainFrame()) hasOpened = true;
  };
  const readStatus = (response: Response) => {
    if (response.request().isNavigationRequest() && response.frame() === page.mainFrame()) status = response.status();
  };
  const watcher = await watchPage(page, element);
  page.on("response", readStatus);
  page.on("framenavigated", noticeOpening);
  try {
    await press(visit, element);
    await waitUntil(page, OPEN_TIMEOUT_MS, async () => hasOpened);
    if (!hasOpened) {
      // Some menu links open a submenu first.
      const change = await watcher.change();
      const { reactsToPointer } = watcher;
      return withError({ ...nothing, change, ...(reactsToPointer && { reactsToPointer }) }, visit);
    }
    await page.waitForLoadState("domcontentloaded").catch(() => {});
  } finally {
    page.off("response", readStatus);
    page.off("framenavigated", noticeOpening);
  }
  // Script errors from here on belong to the page it opened, which is checked by itself.
  const opened = pathIn(site, page.url()) ?? page.url();
  const isDown = status >= 400 && !notForTrace.includes(status);
  return {
    ...nothing,
    opened,
    ...(isDown && { problem: `it opens a page that answers with an error (HTTP ${status})` }),
  };
}

async function pressButton(
  visit: Visit,
  site: Site,
  found: FoundItems,
  element: ElementHandle<Element>,
  lookClosely: boolean,
): Promise<Effect> {
  const { page } = visit;
  const addressBefore = page.url();
  const watcher = await watchPage(page, element);
  const pictures: Buffer[] = [];
  if (lookClosely) {
    pictures.push(await watcher.picture());
    await page.waitForTimeout(400);
    pictures.push(await watcher.picture());
    await watcher.startOver();
  }
  visit.errors.length = 0;
  visit.stoppedRequests.length = 0;
  visit.outsideResults.length = 0;
  // Only judged on a phone: with a mouse, pointing at the button may already have opened its menu.
  const isTouch = await hasTouch(page);
  const wasClosed = (await element.getAttribute("aria-expanded")) === "false";
  await press(visit, element);

  let change = "nothing" as PageChange;
  let firstSignAt = 0;
  const hasLeft = () => page.url().split("#")[0] !== addressBefore.split("#")[0];
  await waitUntil(page, RESULT_TIMEOUT_MS, async () => {
    if (hasLeft()) return true;
    change = await watcher.change();
    if (change === "content") return true;
    // Something happened. Content that comes with it follows shortly after.
    if (!firstSignAt && (change === "state" || visit.stoppedRequests.length || visit.outsideResults.length)) firstSignAt = Date.now();
    return firstSignAt > 0 && Date.now() - firstSignAt > CONTENT_DELAY_MS;
  }).catch((error: Error) => {
    // The page was replaced while Trace was looking at it, which hasLeft() reports below.
    if (!/context was destroyed|navigation/i.test(error.message)) throw error;
  });

  if (hasLeft()) {
    const opened = pathIn(site, page.url()) ?? page.url();
    return withError({ opened, offers: [], change: "nothing", sent: sentBy(visit, site) }, visit);
  }
  const saysItOpened = isTouch && wasClosed && (await element.getAttribute("aria-expanded")) === "true";
  if (lookClosely && saysItOpened && change === "state") {
    // What it opens may still be loading.
    await waitUntil(page, SLOW_MENU_MS, async () => (change = await watcher.change()) === "content");
  }
  const outside = [...new Set(visit.outsideResults)];
  const hasOtherResult = outside.length > 0 || visit.stoppedRequests.length > 0;
  let opensNothing = saysItOpened && change === "state" && !hasOtherResult;
  if (lookClosely && !hasOtherResult && (change === "nothing" || opensNothing)) {
    const screen = await screenChange(page, pictures as [Buffer, Buffer], await watcher.picture());
    if (screen === "keeps moving") {
      return withError({ ...nothing, unsure: "the page keeps moving, so Trace could not tell" }, visit);
    }
    if (screen === "changed") {
      change = "state";
      opensNothing = false;
    }
  }
  const offers = await namesRevealed(page, site, found.items);
  if (offers.length) opensNothing = false;
  const { reactsToPointer } = watcher;
  return withError({ offers, change, sent: sentBy(visit, site), ...(outside.length && { outside }), ...(reactsToPointer && { reactsToPointer }), ...(opensNothing && { opensNothing }) }, visit);
}

async function sendForm(
  visit: Visit,
  site: Site,
  form: ElementHandle<Element>,
  fields: string[],
): Promise<Effect> {
  // From here on nothing leaves the browser, so the sample text never reaches the site.
  visit.stopAllRequests();
  await fillFields(form);
  const submit = await form.$("[type=submit], button:not([type])");
  if (!submit) return { ...nothing, unsure: "Trace found no button that sends it" };

  const watcher = await watchPage(visit.page, submit);
  visit.errors.length = 0;
  visit.stoppedRequests.length = 0;
  visit.outsideResults.length = 0;
  await press(visit, submit);
  await waitUntil(visit.page, RESULT_TIMEOUT_MS, async () => visit.stoppedRequests.length > 0);
  const outside = [...new Set(visit.outsideResults)];
  const sent = sentBy(visit, site);
  return withError({ offers: fields, change: await watcher.change(), sent, ...(outside.length && { outside }) }, visit);
}

const sampleValues: Record<string, string> = {
  email: "visitor@example.com",
  url: "https://example.com",
  tel: "6145550123",
  number: "1",
  date: "2027-01-15",
  time: "10:00",
};

async function fillFields(form: ElementHandle<Element>): Promise<void> {
  for (const field of await form.$$("input, textarea, select")) {
    if (!(await field.isVisible()) || !(await field.isEnabled())) continue;
    const { tag, type } = await field.evaluate((element) => ({
      tag: element.tagName,
      type: element.getAttribute("type")?.toLowerCase() ?? "text",
    }));
    if (tag === "SELECT") await field.selectOption({ index: 1 }).catch(() => {});
    else if (type === "checkbox" || type === "radio") await field.check().catch(() => {});
    else if (!["submit", "button", "reset", "image", "range", "color"].includes(type)) {
      await field.fill(sampleValues[type] ?? "Just checking that this form works.");
    }
  }
}

async function namesRevealed(page: Page, site: Site, before: Item[]): Promise<string[]> {
  const count = (items: Item[], name: string) => items.filter((item) => item.name === name).length;
  const after = (await findItems(page, site)).items;
  const names = [...new Set(after.map((item) => item.name))];
  return names.filter((name) => count(after, name) > count(before, name));
}

function sentBy(visit: Visit, site: Site): string[] {
  const requests = visit.stoppedRequests.map((request) => {
    const [method = "", address = ""] = request.split(" ");
    return `${method} ${pathIn(site, address) ?? address}`;
  });
  return [...new Set(requests)];
}

function withError(effect: Effect, visit: Visit): Effect {
  const [error] = visit.errors;
  return error && !visit.hasInterfered() ? { ...effect, problem: `script error: ${error}` } : effect;
}

function whyNotUsed(error: Error): Pick<Effect, "problem" | "unsure"> {
  if (isCovered(error)) return { problem: "something on the page is covering it" };
  return { unsure: "Trace could not press it in time" };
}

function hasTouch(page: Page): Promise<boolean> {
  return page.evaluate(() => navigator.maxTouchPoints > 0);
}

// Presses an item the way a visitor on this kind of screen would.
async function press({ page }: Visit, element: ElementHandle<Element>): Promise<void> {
  const isTouch = await hasTouch(page);
  const options = { timeout: 3_000, noWaitAfter: true };
  try {
    await (isTouch ? element.tap(options) : element.click(options));
  } catch (error) {
    // Playwright can miss on a page that is wider than the phone, or under a bar that stays on top.
    if (!isCovered(error as Error) || !(await isOnTop(element))) throw error;
    await element.evaluate((node) => (node as HTMLElement).click());
  }
}

function isCovered(error: Error): boolean {
  return /intercepts pointer events/.test(error.message);
}

// Whether a visitor who scrolls to it can press it.
function isOnTop(element: ElementHandle<Element>): Promise<boolean> {
  return element.evaluate((node) => {
    node.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    // A link that runs over two lines has two boxes.
    return [...node.getClientRects()].some(({ x, y, width, height }) =>
      node.contains(document.elementFromPoint(x + width / 2, y + height / 2)),
    );
  });
}

// Presses another button of the same group, such as another filter or tab. The item may be the choice
// that is already on, and then it only does something after another one was chosen.
export async function pressNeighbor(visit: Visit, element: ElementHandle<Element>): Promise<boolean> {
  const handle = await element.evaluateHandle((node) => {
    for (let group = node.parentElement, up = 0; group && up < 2; group = group.parentElement, up += 1) {
      const others = [...group.querySelectorAll(node.tagName)].filter(
        (other) => other !== node && other.className === node.className && other.checkVisibility(),
      );
      if (others[0]) return others[0];
    }
    // The chosen one often looks different, so a direct sibling will do too.
    const sibling = node.nextElementSibling ?? node.previousElementSibling;
    return sibling?.tagName === node.tagName ? sibling : null;
  });
  const neighbor = handle.asElement() as ElementHandle<Element> | null;
  if (!neighbor) return false;
  const addressBefore = visit.page.url();
  await press(visit, neighbor).catch(() => {});
  await visit.page.waitForTimeout(600);
  return visit.page.url() === addressBefore;
}

async function waitUntil(page: Page, timeoutMs: number, isDone: () => Promise<boolean>): Promise<boolean> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await isDone()) return true;
    await page.waitForTimeout(POLL_MS);
  }
  return isDone();
}
