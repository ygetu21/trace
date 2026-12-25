import type { Page } from "playwright";
import { readFacts, type PageFacts } from "./basics.ts";
import { isWebPage, type FailedRead, type OpenSite, type Viewport, type Visit } from "./browser.ts";
import { findItems, matchItems, nameKey, type FoundItems, type Item } from "./items.ts";
import { notForTrace } from "./not-for-trace.ts";
import { pageKey, pathIn, urlIn, type Site } from "./site.ts";
import { buysSomething } from "./try-buying.ts";
import { didSomething, nothing, pressNeighbor, tryItem, works, type Effect } from "./try-item.ts";

export interface PageRecord {
  path: string;
  // Why a visitor cannot read the page: it answers with an error or stays empty.
  failure?: string;
  // Why Trace could not look at the page, such as a login or a block on automated visits.
  unsure?: string;
  errors: string[];
  brokenImages: string[];
  // The page tells the visitor that something did not load, and Trace saw the request that failed.
  admits?: { message: string; request: FailedRead };
  // What can be used on the page. Missing for pages that were only opened.
  items?: Record<Viewport, Item[]>;
  facts?: Record<Viewport, PageFacts>;
}

export interface Attempt {
  path: string;
  viewport: Viewport;
  item: Item;
  effect: Effect;
}

export interface Survey {
  address: string;
  pages: PageRecord[];
  attempts: Attempt[];
  // Things that were found but not used, by reason.
  leftAlone: Record<string, number>;
}

export interface SurveyLimits {
  // Pages whose links, buttons and forms are all tried.
  pages: number;
  // Links, buttons and forms tried in total.
  attempts: number;
  // How long to go on trying new things. A heavy site can need minutes for what others do in seconds.
  seconds?: number;
}

export interface LoadedPage {
  record: PageRecord;
  found: FoundItems;
}

// Why Trace could not look at a page, when the link opens a file.
export const aFile = "it is a file, not a page";

// More pages at once finish no sooner on a heavy site, and each one is slower to become usable.
const VISITS_AT_ONCE = 4;
const CALM_VISITS_AT_ONCE = 2;
const PAGE_TIMEOUT_MS = 20_000;
// Many pages only draw their buttons after they have loaded.
const APPEAR_TIMEOUT_MS = 4_000;
const allViewports: Viewport[] = ["computer", "phone"];
// Requests that change something are stopped, but these could also work through a plain link.
const riskyNames = /\b(delete|remove|unsubscribe|buy|pay|purchase|checkout|log ?out|sign ?out)\b/i;

// Goes through a site from its start page and records what works.
export async function surveySite(
  open: OpenSite,
  limits: SurveyLimits,
  onProgress: (message: string) => void = () => {},
): Promise<Survey> {
  const survey: Survey = { address: open.startUrl, pages: [], attempts: [], leftAlone: {} };
  const leaveAlone = (reason: string, count = 1) => {
    if (count > 0) survey.leftAlone[reason] = (survey.leftAlone[reason] ?? 0) + count;
  };

  const startPath = pathIn(open.site, open.startUrl)!;
  const known = new Set([pageKey(startPath)]);
  let queue = [startPath];
  while (queue.length && survey.pages.length < limits.pages) {
    const batch = queue.splice(0, limits.pages - survey.pages.length);
    const records = await inParallel(batch, (path) => explorePage(open, path));
    survey.pages.push(...records);
    onProgress(`Read ${survey.pages.length} pages`);
    for (const link of records.flatMap(plainLinks)) {
      const path = ownPage(link);
      if (!path || known.has(path)) continue;
      known.add(path);
      queue.push(path);
    }
  }
  // The pages that did not fit are only opened, which still finds dead links.
  const openOnly = queue.slice(0, limits.pages * 3);
  leaveAlone("pages past the limit", queue.length - openOnly.length);
  survey.pages.push(...(await inParallel(openOnly, (path) => openPage(open, path))));

  const outsideLinks = survey.pages
    .flatMap(({ items }) => (items ? allViewports.flatMap((viewport) => items[viewport]) : []))
    .filter((item) => /^https?:/.test(item.to ?? ""));
  leaveAlone("links to other sites", new Set(outsideLinks.map((link) => link.to)).size);

  const plan = planAttempts(survey.pages, leaveAlone);
  leaveAlone("past the limit", plan.length - limits.attempts);
  const chosen = plan.slice(0, limits.attempts);
  survey.attempts = await tryAll(open, chosen, onProgress, limits.seconds);
  leaveAlone("out of time", chosen.length - survey.attempts.length);
  return survey;
}

// Looks again at everything that did not work, one or two at a time so nothing is rushed. A problem
// only stays when it shows up both times. When the two looks disagree, the site gets the benefit.
export async function confirmProblems(open: OpenSite, survey: Survey, seconds = Infinity): Promise<Survey> {
  const isTimeUp = timer(seconds);
  const pages = await inParallel(
    survey.pages,
    async (page) => {
      if (!page.failure && !page.admits && !page.errors.length && !page.brokenImages.length) return page;
      const again = await openPage(open, page.path, "long");
      const { failure: _, admits, ...rest } = page;
      return {
        ...rest,
        ...(page.failure && again.failure && { failure: again.failure }),
        ...(admits && admits.message === again.admits?.message && { admits }),
        errors: page.errors.filter((error) => again.errors.includes(error)),
        brokenImages: page.brokenImages.filter((name) => again.brokenImages.includes(name)),
      };
    },
    CALM_VISITS_AT_ONCE,
  );
  const attempts = await inParallel(
    survey.attempts,
    async (attempt) => {
      if (works(attempt.effect) && !attempt.effect.problem) return attempt;
      if (isTimeUp()) return { ...attempt, effect: { ...nothing, unsure: "there was no time to try it twice" } };
      return { ...attempt, effect: await tryCalmly(open, attempt) };
    },
    CALM_VISITS_AT_ONCE,
  );
  return { ...survey, pages, attempts };
}

async function tryCalmly(open: OpenSite, attempt: PlannedAttempt): Promise<Effect> {
  const effect = await useItem(open, attempt, "long");
  if (works(effect) || effect.problem || effect.unsure || attempt.item.kind !== "button") return effect;

  const afterNeighbor = await useItem(open, attempt, "long", true);
  if (works(afterNeighbor)) return afterNeighbor;
  return attempt.item.isSelected ? { ...effect, unsure: "it is already selected" } : effect;
}

// Does everything from an earlier survey again, on another version of the site.
export async function repeatSurvey(open: OpenSite, earlier: Survey): Promise<Survey> {
  const pages = await inParallel(earlier.pages, (page) =>
    page.items ? explorePage(open, page.path) : openPage(open, page.path),
  );
  const failed = new Set(pages.filter((page) => page.failure).map((page) => page.path));
  const attempts = await tryAll(
    open,
    earlier.attempts.filter((attempt) => !failed.has(attempt.path)),
  );
  return { address: open.startUrl, pages, attempts, leftAlone: {} };
}

async function explorePage(open: OpenSite, path: string): Promise<PageRecord> {
  return readItems(open, path).catch((error: Error) => leftOpen(path, error));
}

async function readItems(open: OpenSite, path: string): Promise<PageRecord> {
  const explore = (viewport: Viewport) =>
    withPage(
      open,
      path,
      viewport,
      async ({ record, found }, { page }) => ({ record, items: found.items, facts: await readFacts(page) }),
      // Everything else builds on this look, so the page gets time to draw.
      "calm",
    );
  const [computer, phone] = await Promise.all([explore("computer"), explore("phone")]);
  return {
    ...computer.record,
    items: { computer: computer.items, phone: phone.items },
    facts: { computer: computer.facts, phone: phone.facts },
  };
}

async function openPage(open: OpenSite, path: string, wait?: Wait): Promise<PageRecord> {
  return withPage(open, path, "computer", async ({ record }) => record, wait).catch((error: Error) => leftOpen(path, error));
}

const keepsMoving = "the page opened another one by itself";

// A page that never stays still long enough to read says nothing about whether it works.
function leftOpen(path: string, error: Error): PageRecord {
  if (!movedOn(error)) throw error;
  return { path, unsure: keepsMoving, errors: [], brokenImages: [] };
}

// How long a page gets to become ready after it has loaded. Buttons can show up before the script
// that makes them work, so anything that seems not to work is tried again with the longest wait.
const waits = { short: 200, normal: 800, calm: 2_500, long: 2_500 } as const;
// Large videos can keep a page loading for half a minute after a visitor can use it, so pictures and
// the like only get this long.
const extrasTimeouts = { short: 1_000, normal: 4_000, calm: 3_000, long: 10_000 } as const;
export type Wait = keyof typeof waits;

// Opens a page in a clean visit.
export async function withPage<Result>(
  open: OpenSite,
  path: string,
  viewport: Viewport,
  use: (loaded: LoadedPage, visit: Visit) => Promise<Result>,
  wait: Wait = "normal",
): Promise<Result> {
  const look = async (pause: Wait) => {
    const visit = await open.newVisit(viewport);
    try {
      const record = await loadPage(visit, open.site, path, pause);
      const found = await findItems(visit.page, open.site);
      return await use({ record, found }, visit);
    } finally {
      await visit.close();
    }
  };
  // With more time, the page has moved on before Trace looks.
  return look(wait).catch((error: Error) => {
    if (movedOn(error)) return look("long");
    throw error;
  });
}

// Some pages open another one by themselves, which can happen while Trace is reading them.
export function movedOn(error: Error): boolean {
  return /context was destroyed|because of a navigation|frame was detached/i.test(error.message);
}

async function loadPage(visit: Visit, site: Site, path: string, wait: Wait): Promise<PageRecord> {
  return openAndRead(visit, site, path, wait).catch((error: Error) => {
    if (movedOn(error)) return openAndRead(visit, site, path, "long");
    throw error;
  });
}

async function openAndRead(visit: Visit, site: Site, path: string, wait: Wait): Promise<PageRecord> {
  const { page, errors } = visit;
  let failure: string | undefined;
  let unsure: string | undefined;
  try {
    const response = await page.goto(urlIn(site, path), { timeout: PAGE_TIMEOUT_MS, waitUntil: "domcontentloaded" });
    const status = response?.status() ?? 0;
    if (notForTrace.includes(status)) unsure = `it did not let Trace in (HTTP ${status})`;
    else if (status >= 400) failure = `answers with an error (HTTP ${status})`;
    // The browser shows a PDF in a viewer of its own, which looks like an empty page from here.
    else if (response && !isWebPage(response)) unsure = aFile;
  } catch (error) {
    if (/ERR_ABORTED|Download is starting/.test((error as Error).message)) unsure = aFile;
    else failure = `did not load within ${PAGE_TIMEOUT_MS / 1000} seconds`;
  }
  await page.waitForLoadState("load", { timeout: extrasTimeouts[wait] }).catch(() => {});
  await page.waitForTimeout(waits[wait]);

  const { isBlank, brokenImages } = await page.evaluate(() => ({
    isBlank: !document.body?.innerText.trim() && !document.querySelector("img, svg, canvas, video, iframe"),
    brokenImages: [...document.images]
      .filter((image) => image.complete && image.src && image.naturalWidth === 0 && image.checkVisibility())
      .map((image) => {
        const address = new URL(image.src);
        // Some sites resize pictures through an address like /image?url=/photos/cat.jpg.
        const file = address.searchParams.get("url") ?? address.pathname;
        return image.alt || file.split("/").pop() || "unnamed image";
      }),
  }));
  if (!failure && !unsure && isBlank) failure = "comes up empty";
  const [request] = visit.failedReads;
  const message = request && !failure && !unsure ? await failureMessage(page) : null;
  return {
    path,
    ...(failure && { failure }),
    ...(unsure && { unsure }),
    errors: visit.hasInterfered() ? [] : [...errors],
    brokenImages,
    ...(request && message && { admits: { message, request } }),
  };
}

// The words a page uses to say that something did not load, if it does.
function failureMessage(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const failed =
      /\b(could ?n[o'’]t|cannot|can[’']t|unable to|failed to|error) (be )?(load|fetch|retriev|display)|something went wrong|an error occurred/i;
    const [smallest] = [...document.querySelectorAll<HTMLElement>("body *")]
      .filter((element) => element.checkVisibility() && failed.test(element.innerText ?? ""))
      .sort((a, b) => a.innerText.length - b.innerText.length);
    const text = smallest?.innerText.replace(/\s+/g, " ").trim() ?? "";
    // A long text is an article about errors, not a message.
    return text && text.length <= 200 ? text : null;
  });
}

type PlannedAttempt = Omit<Attempt, "effect">;

// Items tried one after another in the same visit.
const ITEMS_PER_VISIT = 8;

async function tryAll(
  open: OpenSite,
  plan: PlannedAttempt[],
  onProgress: (message: string) => void = () => {},
  seconds = Infinity,
): Promise<Attempt[]> {
  const isTimeUp = timer(seconds);
  const groups = new Map<string, PlannedAttempt[][]>();
  for (const attempt of plan) {
    // Trying a form or a buy button stops all requests, so nothing else can be tried after it.
    const isLast = attempt.item.kind === "form" || buysSomething(attempt.item);
    const key = isLast ? `alone ${groups.size}` : `${attempt.viewport} ${attempt.path}`;
    const chunks = groups.get(key) ?? [];
    const last = chunks.at(-1);
    if (last && last.length < ITEMS_PER_VISIT) last.push(attempt);
    else chunks.push([attempt]);
    groups.set(key, chunks);
  }

  let doneCount = 0;
  const results = await inParallel([...groups.values()].flat(), async (attempts) => {
    if (isTimeUp()) return [];
    const done = await tryInOneVisit(open, attempts, isTimeUp);
    doneCount += done.length;
    onProgress(`Tried ${doneCount} of ${plan.length} links, buttons and forms`);
    return done;
  });
  return results.flat();
}

async function tryInOneVisit(open: OpenSite, attempts: PlannedAttempt[], isTimeUp: () => boolean): Promise<Attempt[]> {
  const { path, viewport } = attempts[0]!;
  const done: Attempt[] = [];
  let visit = await open.newVisit(viewport);
  try {
    await loadPage(visit, open.site, path, "normal");
    for (const attempt of attempts) {
      const effect = await tryOnPage(visit, open.site, attempt.item);
      done.push({ ...attempt, effect });
      if (isTimeUp()) break;
      // Start clean again, so one button cannot change what the next one does. A new visit, because
      // a heavy page that is still loading can block the next one in the same tab for many seconds.
      if (attempt !== attempts.at(-1) && (didSomething(effect) || effect.problem || effect.unsure)) {
        await visit.close();
        visit = await open.newVisit(viewport);
        await loadPage(visit, open.site, path, "short");
      }
    }
    return done;
  } catch (error) {
    if (!movedOn(error as Error)) throw error;
    const rest = attempts.slice(done.length);
    return [...done, ...rest.map((attempt) => ({ ...attempt, effect: { ...nothing, unsure: keepsMoving } }))];
  } finally {
    await visit.close();
  }
}

async function tryOnPage(visit: Visit, site: Site, item: Item, lookClosely = false): Promise<Effect> {
  try {
    const { found, index } = await waitForItem(visit.page, site, item);
    if (index === null) return { ...nothing, unsure: "it was not there when Trace came back" };
    return await tryItem(visit, site, found, index, lookClosely);
  } catch (error) {
    if (movedOn(error as Error)) return { ...nothing, unsure: keepsMoving };
    throw error;
  }
}

async function waitForItem(page: Page, site: Site, item: Item): Promise<{ found: FoundItems; index: number | null }> {
  const end = Date.now() + APPEAR_TIMEOUT_MS;
  while (true) {
    const found = await findItems(page, site);
    const index = findAgain(item, found.items);
    if (index !== null || Date.now() > end) return { found, index };
    await page.waitForTimeout(200);
  }
}

// Tries one item in a visit of its own.
async function useItem(
  open: OpenSite,
  { path, viewport, item }: PlannedAttempt,
  wait: Wait,
  neighborFirst = false,
): Promise<Effect> {
  const visit = await open.newVisit(viewport);
  try {
    await loadPage(visit, open.site, path, wait);
    if (neighborFirst) {
      const found = await findItems(visit.page, open.site);
      const index = findAgain(item, found.items);
      if (index === null || !(await pressNeighbor(visit, await found.elementOf(index)))) return nothing;
    }
    return await tryOnPage(visit, open.site, item, true);
  } catch (error) {
    if (movedOn(error as Error)) return { ...nothing, unsure: keepsMoving };
    throw error;
  } finally {
    await visit.close();
  }
}

export function findAgain(item: Item, items: Item[]): number | null {
  return matchItems([item], items)[0] ?? null;
}

function planAttempts(
  pages: PageRecord[],
  leaveAlone: (reason: string) => void,
): PlannedAttempt[] {
  const plan: PlannedAttempt[] = [];
  const planned = new Set<string>();
  for (const { path, items } of pages) {
    if (!items) continue;
    for (const viewport of allViewports) {
      for (const item of items[viewport]) {
        // The menu and footer are the same on every page, so they are tried once.
        const isRepeated = item.kind === "link" || item.area !== "page";
        const key = [viewport, item.kind, item.area, nameKey(item.name), item.to, isRepeated ? "" : path].join("|");
        if (planned.has(key)) {
          if (!isRepeated && item.kind === "button") leaveAlone("repeats of a button already tried");
          continue;
        }
        planned.add(key);

        if (item.disabled) continue;
        if (item.kind === "link" && !ownPage(item)) continue;
        if (item.isPrivate) leaveAlone("forms with a password, card or file");
        else if (item.kind !== "form" && riskyNames.test(item.name) && !buysSomething(item)) leaveAlone("risky names like “Delete” or “Pay”");
        else if (item.kind !== "link" || pageKey(path) !== item.to) plan.push({ path, viewport, item });
      }
    }
  }
  return plan;
}

function plainLinks({ items }: PageRecord): Item[] {
  if (!items) return [];
  return allViewports.flatMap((viewport) => items[viewport]).filter((item) => ownPage(item));
}

// The page of this site a link opens, or null for links Trace does not follow: other sites, files, new
// tabs, jumps within a page, and addresses with a query, which can do more than open a page.
function ownPage(item: Item): string | null {
  const isFile = /\.(?!html?$|php$|aspx?$)[a-z0-9]{2,5}$/i.test(item.to ?? "");
  return item.isPlain && !isFile && !item.to?.includes("#") && opensSafely(item) ? item.to! : null;
}

// Whether a link stays on this site and only opens something. An address with a query can do more.
export function opensSafely({ to, name }: Item): boolean {
  return Boolean(to?.startsWith("/")) && !to!.includes("?") && !riskyNames.test(name);
}

function timer(seconds: number): () => boolean {
  const end = Date.now() + seconds * 1000;
  return () => Date.now() > end;
}

export async function inParallel<Input, Output>(
  inputs: Input[],
  run: (input: Input) => Promise<Output>,
  atOnce = VISITS_AT_ONCE,
): Promise<Output[]> {
  const outputs: Output[] = [];
  let next = 0;
  const worker = async () => {
    while (next < inputs.length) {
      const index = next++;
      outputs[index] = await run(inputs[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(atOnce, inputs.length) }, worker));
  return outputs;
}
