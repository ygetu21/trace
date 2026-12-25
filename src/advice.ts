import type { PageFacts } from "./basics.ts";
import type { OpenSite, Viewport } from "./browser.ts";
import { describeItem } from "./compare.ts";
import type { Item } from "./items.ts";
import { markElement, takePicture } from "./pictures.ts";
import { pageKey } from "./site.ts";
import { findAgain, withPage, type PageRecord, type Survey } from "./survey.ts";
import { works, type Effect } from "./try-item.ts";

// "broken" was seen failing. "look" may be fine, but a person should check. "missing" works
// without it, but most sites should have it.
export type FindingKind = "broken" | "look" | "missing";

export interface Finding {
  kind: FindingKind;
  title: string;
  // Why it matters, in words anyone can follow.
  why: string;
  fix: string;
  // What Trace did and saw, so a person can judge it.
  evidence?: string;
  pages: string[];
  // One place to take a picture of it.
  spot?: { path: string; viewport: Viewport; item?: Item };
  picture?: string;
}

const starterTitles = /^(vite( \+ .*)?|vite app|create next app|react app|lovable( app| generated project)?|my app|document|untitled|home)$/i;
const MAX_PICTURES = 12;
const MAX_NAMES = 5;

// What the site does with an address that does not exist. Null when it answers with an error, as it should.
export type MissingPage = "says so" | "shows a page" | null;

export function adviseOn(survey: Survey, missingPage: MissingPage): Finding[] {
  const findings = [...brokenPages(survey), ...itemsToLookAt(survey), ...missingBasics(survey.pages)];
  if (missingPage === "shows a page") {
    findings.push({
      kind: "missing",
      title: "Wrong addresses don't say “not found”",
      why: "An address that does not exist is answered as if it were a real page, so search engines may list pages you don't have.",
      fix: "Answer unknown addresses with a “page not found” page and HTTP status 404.",
      pages: [],
    });
  }
  if (missingPage === "says so") {
    findings.push({
      kind: "missing",
      title: "The “not found” page counts as a real page",
      why: "Visitors see the right message, but the answer says that all is well (HTTP 200). Search engines may then list pages you don't have.",
      fix: "Answer unknown addresses with HTTP status 404. The page itself can stay the same.",
      pages: [],
    });
  }
  return findings;
}

function brokenPages({ pages }: Survey): Finding[] {
  return pages.flatMap((page): Finding[] => {
    const spot = { path: page.path, viewport: "computer" as const };
    const about = { kind: "broken" as const, pages: [page.path], spot };
    if (page.failure) {
      return [{
        ...about,
        title: `The page ${page.path} ${page.failure}`,
        evidence: "Trace opened it twice, with the same result.",
        why: "Your site links to this page, so visitors end up here.",
        fix: "Bring the page back, or change the links that lead to it.",
      }];
    }
    const findings: Finding[] = [];
    if (page.admits) {
      const { message, request } = page.admits;
      findings.push({
        ...about,
        title: `Something does not load on ${page.path}`,
        evidence: `Both times, the page said: “${message}”`,
        why: "Visitors don't get what they came to this page for.",
        fix: `The page asked for ${request.address}, and that ${request.reason}. Fix that request.`,
      });
    }
    if (page.errors.length) {
      findings.push({
        ...about,
        title: `A script fails on ${page.path}`,
        evidence: "The same error came up both times Trace opened the page.",
        why: "The page still opens, but part of it may not work.",
        fix: `Find and fix this error: ${page.errors[0]}`,
      });
    }
    if (page.brokenImages.length) {
      findings.push({
        ...about,
        title: `A picture does not load on ${page.path}`,
        evidence: "It was missing both times Trace opened the page.",
        why: "Visitors see an empty space or a broken picture icon.",
        fix: `Check the file and address of: ${page.brokenImages.join(", ")}`,
      });
    }
    return findings;
  });
}

function itemsToLookAt({ attempts, pages }: Survey): Finding[] {
  const findings: Finding[] = [];
  const brokenPaths = new Set(pages.filter((page) => page.failure).map((page) => pageKey(page.path)));
  for (const { item, effect, path, viewport } of attempts) {
    // A page that is down is listed by itself, not once for every link that leads to it.
    if (effect.opened && brokenPaths.has(pageKey(effect.opened))) continue;
    if (effect.unsure || (works(effect) && !effect.problem)) continue;
    findings.push({
      kind: effect.problem && !effect.problem.startsWith("something") ? "broken" : "look",
      // One shop often has many of these with the same cause.
      title: effect.hidesFailure
        ? "Buying says nothing when it can't start"
        : `The ${describeItem(item)} ${whatHappened(effect)}`,
      why:
        item.kind === "form"
          ? "Trace filled it in and pressed the button, but nothing was sent and no message appeared. If that also happens to visitors, their messages are lost."
          : effect.hidesFailure
            ? "A visitor who is ready to pay sees nothing happen and may leave. It can happen when they are signed out or your payment service is down."
            : "Visitors who press it may think your site is broken.",
      evidence: effect.hidesFailure
        ? `Trace pressed the ${describeItem(item)} twice and stopped the request, so nothing was bought. The page showed no message.`
        : `Trace tried it more than once at ${viewport} size${effect.problem ? "" : ", and the page stayed the same"}.`,
      fix: effect.hidesFailure
        ? "Show a message when the request fails, and send signed-out visitors to sign in."
        : effect.opened
        ? "Change the link, or bring back the page it opens."
        : "Try it yourself. If it should do something, connect it. If it shouldn't, make it look like plain text.",
      pages: [path],
      spot: { path, viewport, item },
    });
  }
  for (const { path, items } of pages) {
    for (const item of items?.computer ?? []) {
      if (!item.jumpsNowhere) continue;
      findings.push({
        kind: "broken",
        title: `The ${describeItem(item)} jumps to a part of the page that isn't there`,
        why: "Visitors press it and stay where they are.",
        fix: "Give the part it should jump to the matching id, or change the link.",
        pages: [path],
        spot: { path, viewport: "computer", item },
      });
    }
  }
  return mergeByTitle(findings);
}

function whatHappened({ problem, opensNothing }: Effect): string {
  if (problem) return `did not work: ${problem}`;
  return opensNothing ? "says it opened something, but nothing appeared" : "seems to do nothing";
}

type Rule = Omit<Finding, "kind" | "pages"> & {
  applies: (page: Required<PageRecord>) => boolean;
  // Exactly what it is about, so a person can find it.
  details?: (facts: PageFacts) => string[];
  kind?: FindingKind;
};

const rules: Rule[] = [
  {
    title: "Some links point to your own computer",
    why: "They work for you and for nobody else.",
    fix: "Replace the localhost addresses with your site's real address.",
    kind: "broken",
    applies: ({ facts }) => facts.computer.linksToThisComputer.length > 0,
  },
  {
    title: "There is still placeholder text",
    why: "“Lorem ipsum” tells visitors the site isn't finished.",
    fix: "Replace the placeholder text with your own.",
    kind: "broken",
    applies: ({ facts }) => facts.computer.placeholderText !== null,
  },
  {
    title: "The page is wider than a phone screen",
    why: "People on phones have to scroll sideways.",
    fix: "Find the element that is too wide at 390 pixels and let it shrink or wrap.",
    kind: "broken",
    applies: ({ facts }) => !facts.phone.fitsPhone,
  },
  {
    title: "The page title is missing or still the starter one",
    why: "It is the name people see in the browser tab and in search results.",
    fix: "Give every page its own short title.",
    applies: ({ facts }) => !facts.computer.title || starterTitles.test(facts.computer.title),
  },
  {
    title: "There is no description for search engines",
    why: "Search engines often show it under your link.",
    fix: "Add a meta description of one or two sentences.",
    applies: ({ facts }) => !facts.computer.description,
  },
  {
    title: "There is no picture for shared links",
    why: "When someone shares your site in a message or post, the preview has no picture.",
    fix: "Add an og:image of 1200 by 630 pixels.",
    applies: ({ facts }) => !facts.computer.hasShareImage,
  },
  {
    title: "The browser tab has no icon",
    why: "Your site is harder to spot among other tabs.",
    fix: "Add an icon with <link rel=\"icon\">.",
    applies: ({ facts }) => !facts.computer.hasIcon,
  },
  {
    title: "The page doesn't say which language it is in",
    why: "Screen readers use it to pronounce the words correctly.",
    fix: "Add it to the html tag, such as <html lang=\"en\">.",
    applies: ({ facts }) => !facts.computer.language,
  },
  {
    title: "Some pictures have no description",
    why: "People who can't see the picture don't know what it shows.",
    fix: "Add alt text to each picture, or alt=\"\" if it is only decoration.",
    details: (facts) => facts.imagesWithoutText,
    applies: ({ facts }) => facts.computer.imagesWithoutText.length > 0,
  },
  {
    title: "Some form fields have no label of their own",
    why: "Screen readers can only guess what they are for, and words next to a field are not connected to it.",
    fix: "Give each one its own label, or an aria-label.",
    details: (facts) => facts.fieldsWithoutLabel,
    applies: ({ facts }) => facts.computer.fieldsWithoutLabel.length > 0,
  },
];

function missingBasics(pages: PageRecord[]): Finding[] {
  const readable = pages.filter((page): page is Required<PageRecord> => Boolean(page.facts) && !page.failure);
  return rules.flatMap(({ applies, details, kind = "missing", ...text }) => {
    const matching = readable.filter(applies);
    if (!matching.length) return [];
    const names = details ? [...new Set(matching.flatMap(({ facts }) => details(facts.computer)))] : [];
    const hidden = names.length - MAX_NAMES;
    const list = names.slice(0, MAX_NAMES).join(", ") + (hidden > 0 ? ` and ${hidden} more` : "");
    return [{ kind, ...text, ...(list && { evidence: `Found: ${list}.` }), pages: matching.map((page) => page.path) }];
  });
}

function mergeByTitle(findings: Finding[]): Finding[] {
  const merged = new Map<string, Finding>();
  for (const finding of findings) {
    const known = merged.get(finding.title);
    if (known) known.pages = [...new Set([...known.pages, ...finding.pages])];
    else merged.set(finding.title, finding);
  }
  return [...merged.values()];
}

export async function addPictures(open: OpenSite, findings: Finding[]): Promise<void> {
  const withSpot = findings.filter((finding) => finding.spot).slice(0, MAX_PICTURES);
  await Promise.all(
    withSpot.map(async (finding) => {
      const { path, viewport, item } = finding.spot!;
      const picture = await withPage(open, path, viewport, async ({ found }, visit) => {
        const index = item ? findAgain(item, found.items) : null;
        if (index !== null) await markElement(await found.elementOf(index));
        return takePicture(visit);
      }, "long");
      if (picture) finding.picture = `data:image/jpeg;base64,${picture.toString("base64")}`;
    }),
  );
}

// Opens an address that nobody made.
export async function openMissingPage(open: OpenSite): Promise<MissingPage> {
  // Asked at the top of the site, because one folder can have its own rules.
  const wholeSite = { ...open, site: { origin: open.site.origin, base: "/" } };
  return withPage(wholeSite, "/trace-page-that-does-not-exist", "computer", async ({ record }, { page }) => {
    if (record.failure || record.unsure) return null;
    const text = `${await page.title()} ${await page.evaluate(() => document.body.innerText)}`;
    return /\b404\b|not found|(does ?n[o'’]t|does not) exist|can(no|[’'])t (be found|find)/i.test(text) ? "says so" : "shows a page";
  });
}

// What Trace could not find out. It is listed apart, because it is not a problem with the site.
export function notChecked({ pages, attempts }: Survey): string[] {
  const list = [
    ...pages.filter((page) => page.unsure).map((page) => `page ${page.path}: ${page.unsure}`),
    ...attempts.filter(({ effect }) => effect.unsure).map(({ item, path, effect }) => `${describeItem(item)} on ${path}: ${effect.unsure}`),
  ];
  return [...new Set(list)];
}
