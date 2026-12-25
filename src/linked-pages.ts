import type { Page } from "playwright";
import type { OpenSite } from "./browser.ts";
import type { Item } from "./items.ts";
import { readText, shorten, type PageLook } from "./look.ts";
import { readPdf } from "./pdf.ts";
import { pageKey, urlIn } from "./site.ts";
import { aFile, inParallel, opensSafely, withPage } from "./survey.ts";

// The text of the site's own pages that one page links to. The AI needs it to notice when two pages
// disagree, and to see that something it misses is only a click away.
export interface LinkedPages {
  read: LinkedPage[];
  // What a visitor could open but Trace did not read. Nothing in there may be called missing.
  notRead: NotRead[];
  outside: OutsideLink[];
}

// A link to another site. Only its title is read, to see whether it leads to the right place.
export interface OutsideLink {
  name: string;
  address: string;
  title: string;
}

interface NotRead {
  path: string;
  reason: string;
}

export interface LinkedPage {
  path: string;
  // Where the link ended up, when that is another address, such as a login page.
  leadsTo?: string;
  title: string;
  text: string;
}

// Enough for the pages of a small site. Every page makes the review slower and uses more of the
// person's AI plan.
const MAX_PAGES = 15;
const MAX_TEXT = 120_000;
const MAX_OUTSIDE_LINKS = 10;
const OUTSIDE_TIMEOUT_MS = 10_000;
const MAX_PDF_BYTES = 5_000_000;
const PDF_TIMEOUT_MS = 15_000;

export async function readLinkedPages(open: OpenSite, look: PageLook): Promise<LinkedPages> {
  const links = linksToFollow(look);
  const [pages, outside] = await Promise.all([
    inParallel(links.slice(0, MAX_PAGES), (path) => readLink(open, look.path, path)),
    inParallel(linksToOtherSites(look).slice(0, MAX_OUTSIDE_LINKS), (link) => readTitle(open, link)),
  ]);
  const read: LinkedPage[] = [];
  const tooMuch: NotRead[] = [];
  let length = 0;
  for (const page of pages.filter((page) => "text" in page)) {
    length += page.text.length;
    if (length <= MAX_TEXT) read.push(page);
    else tooMuch.push({ path: page.path, reason: "past the limit" });
  }
  return {
    read,
    notRead: [
      ...pages.filter((page) => "reason" in page),
      ...tooMuch,
      ...links.slice(MAX_PAGES).map((path) => ({ path, reason: "past the limit" })),
    ],
    outside: outside.filter((link) => link !== null),
  };
}

function linksToOtherSites({ computer, phone }: PageLook): Omit<OutsideLink, "title">[] {
  const byAddress = new Map<string, string>();
  for (const { to, name } of [...computer.items, ...phone.items]) {
    if (to && /^https?:/.test(to) && !byAddress.has(to)) byAddress.set(to, name);
  }
  return [...byAddress].map(([address, name]) => ({ address, name }));
}

// Null when the other site does not answer or does not let Trace in, which says nothing about the link.
async function readTitle(open: OpenSite, link: Omit<OutsideLink, "title">): Promise<OutsideLink | null> {
  const visit = await open.newVisit("computer");
  try {
    const response = await visit.page.goto(link.address, { timeout: OUTSIDE_TIMEOUT_MS, waitUntil: "domcontentloaded" });
    const title = (await visit.page.title()).trim().slice(0, 200);
    return response?.ok() && title ? { ...link, title } : null;
  } catch {
    return null;
  } finally {
    await visit.close();
  }
}

// The menu and footer hold the pages a site finds important, such as prices and terms, so they come
// before links in the text.
export function linksToFollow({ path, computer, phone }: PageLook): string[] {
  const items = [...computer.items, ...phone.items].filter(opensSafely);
  const inOrder = [...items.filter(({ area }) => area !== "page"), ...items.filter(({ area }) => area === "page")];
  const paths = new Set(inOrder.map(withoutJump));
  paths.delete(pageKey(path));
  return [...paths];
}

function withoutJump({ to }: Item): string {
  return pageKey(to!.split("#")[0]!);
}

async function readLink(open: OpenSite, from: string, path: string): Promise<LinkedPage | NotRead> {
  const page = await readPage(open, path);
  const isFile = "reason" in page && page.reason === aFile;
  return (isFile && (await readLinkedPdf(open, from, path))) || page;
}

async function readPage(open: OpenSite, path: string): Promise<LinkedPage | NotRead> {
  // A page that is still loading would look like it misses things, so it gets the longest wait.
  return withPage(
    open,
    path,
    "computer",
    async ({ record }, { page }) => {
      const reason = record.failure ?? record.unsure;
      if (reason) return { path, reason };
      const leadsTo = page.url();
      const hasMoved = leadsTo.split("#")[0] !== urlIn(open.site, path);
      return { path, ...(hasMoved && { leadsTo }), title: await page.title(), text: await readText(page) };
    },
    "long",
  );
}

// The site's own page fetches the file, so the request passes the same network checks as any other.
// Returns null when it is another kind of file or the site does not let its pages fetch it.
async function readLinkedPdf(open: OpenSite, from: string, path: string): Promise<LinkedPage | NotRead | null> {
  const file = await withPage(open, from, "computer", (_, { page }) => fetchPdf(page, urlIn(open.site, path)));
  if (!file) return null;
  try {
    const text = await readPdf(new Uint8Array(Buffer.from(file, "base64")));
    return text ? { path, title: "a PDF file", text: shorten(text) } : { path, reason: "it is a PDF without text" };
  } catch (error) {
    return { path, reason: `the PDF could not be read (${(error as Error).message})` };
  }
}

function fetchPdf(page: Page, address: string): Promise<string | null> {
  return page.evaluate(
    async ({ address, maxBytes, timeout }) => {
      try {
        const response = await fetch(address, { signal: AbortSignal.timeout(timeout) });
        const isPdf = response.ok && response.headers.get("content-type")?.includes("application/pdf");
        if (!isPdf || Number(response.headers.get("content-length")) > maxBytes) return null;
        const file = await response.blob();
        if (file.size > maxBytes) return null;
        return await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve((reader.result as string).split(",")[1] ?? "");
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(file);
        });
      } catch {
        return null;
      }
    },
    { address, maxBytes: MAX_PDF_BYTES, timeout: PDF_TIMEOUT_MS },
  );
}
