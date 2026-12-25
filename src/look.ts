import type { Page } from "playwright";
import { readFacts } from "./basics.ts";
import type { OpenSite, Viewport, Visit } from "./browser.ts";
import type { Item } from "./items.ts";
import { takePicture } from "./pictures.ts";
import { withPage } from "./survey.ts";

// What a visitor sees on one page. This is what the AI gets to think about.
export interface PageLook {
  path: string;
  title: string;
  description: string;
  computer: ScreenLook;
  phone: ScreenLook;
}

export interface ScreenLook {
  // How many screens a visitor scrolls through to reach the end.
  screens: number;
  text: string;
  // The links, buttons and forms a visitor can use at this size.
  items: Item[];
  // One picture per screen, from the top down.
  pictures: Buffer[];
}

// Enough to judge a page. More would make every check slower and use more of the person's AI plan.
const MAX_PICTURES = 5;
const MAX_TEXT = 20_000;
// Many pages only show a part once it is scrolled into view.
const REVEAL_MS = 400;

export async function lookAtPage(open: OpenSite, path: string): Promise<PageLook> {
  const lookAt = (viewport: Viewport) =>
    withPage(open, path, viewport, async ({ found }, visit) => ({
      facts: await readFacts(visit.page),
      screen: await lookAtScreen(visit, found.items),
    }));
  const [computer, phone] = await Promise.all([lookAt("computer"), lookAt("phone")]);
  const { title, description } = computer.facts;
  return { path, title, description, computer: computer.screen, phone: phone.screen };
}

async function lookAtScreen(visit: Visit, items: Item[]): Promise<ScreenLook> {
  const { page } = visit;
  const screens = await page.evaluate(() => Math.ceil(document.documentElement.scrollHeight / window.innerHeight));

  const pictures: Buffer[] = [];
  for (let screen = 0; screen < Math.min(screens, MAX_PICTURES); screen += 1) {
    await page.evaluate((at) => window.scrollTo({ top: at * window.innerHeight, behavior: "instant" }), screen);
    await page.waitForTimeout(REVEAL_MS);
    const picture = await takePicture(visit);
    if (picture) pictures.push(picture);
  }

  return { screens, text: await readText(page), items, pictures };
}

export async function readText(page: Page): Promise<string> {
  return shorten(await page.evaluate(() => document.body.innerText));
}

export function shorten(text: string): string {
  const tidy = text.replace(/\n\s*\n+/g, "\n").trim();
  // Without this note, the AI would call everything after the cut missing.
  return tidy.length > MAX_TEXT ? `${tidy.slice(0, MAX_TEXT)}\n(It goes on. Trace stopped reading here.)` : tidy;
}
