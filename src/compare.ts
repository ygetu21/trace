import type { Viewport } from "./browser.ts";
import { matchItems, nameKey, type Item } from "./items.ts";
import { pageKey } from "./site.ts";
import type { Attempt, PageRecord, Survey } from "./survey.ts";
import { didSomething, type Effect } from "./try-item.ts";

// "broke" fails the run. "changed" is shown, but may well be on purpose.
export type Verdict = "broke" | "changed";

export interface Change {
  verdict: Verdict;
  was: string;
  now: string;
}

// Something that worked on the old version and looks different on the new one. `path` and
// `viewport` are one place to see it; `places` and `viewports` are all of them.
export interface Difference extends Change {
  about: "page" | "missing" | "attempt";
  // Such as `link “Contact” in the menu`.
  subject: string;
  path: string;
  viewport: Viewport;
  item?: Item;
  places: string[];
  viewports: Viewport[];
}

export interface Comparison {
  differences: Difference[];
  // Pages and items that did not work before and do now.
  fixed: string[];
  // Pages, links, buttons and forms that work on both versions.
  stillWorking: number;
}

export function compareSurveys(before: Survey, after: Survey): Comparison {
  const comparison: Comparison = { differences: [], fixed: [], stillWorking: 0 };
  const found: Difference[] = [];

  for (const oldPage of before.pages) {
    const newPage = after.pages.find((page) => page.path === oldPage.path)!;
    const subject = `page ${oldPage.path}`;
    const change = comparePages(oldPage, newPage);
    if (change) found.push(difference("page", subject, { path: oldPage.path, viewport: "computer" }, change));
    else if (oldPage.failure && !newPage.failure) comparison.fixed.push(subject);
    else if (!oldPage.failure) comparison.stillWorking++;

    // One missing page explains everything that was on it.
    if (!newPage.failure && !newPage.unsure) found.push(...missingItems(oldPage, newPage));
  }

  const isMissing = new Set(found
      .filter((it) => it.about === "missing" && it.verdict === "broke")
      .map((it) => `${it.viewport}|${it.subject}`),
  );
  for (const oldAttempt of before.attempts) {
    const newAttempt = after.attempts.find((attempt) => isSameAttempt(attempt, oldAttempt));
    const subject = describeItem(oldAttempt.item);
    if (!newAttempt || isMissing.has(`${oldAttempt.viewport}|${subject}`)) continue;
    const change = compareEffects(oldAttempt, newAttempt.effect);
    if (change) found.push(difference("attempt", subject, oldAttempt, change));
    else if (didSomething(oldAttempt.effect)) comparison.stillWorking++;
    else if (didSomething(newAttempt.effect)) comparison.fixed.push(subject);
  }

  comparison.differences = groupByPlace(found);
  comparison.fixed = [...new Set(comparison.fixed)];
  return comparison;
}

export function comparePages(before: PageRecord, after: PageRecord): Change | null {
  if (before.failure || before.unsure || after.unsure) return null;
  if (after.failure) return { verdict: "broke", was: "opens", now: after.failure };
  if (!before.errors.length && after.errors.length) {
    return { verdict: "broke", was: "opens without script errors", now: `script error: ${after.errors[0]}` };
  }
  if (!before.admits && after.admits) {
    return { verdict: "broke", was: "loads everything", now: `says “${after.admits.message}”` };
  }
  const newlyBroken = after.brokenImages.filter((name) => !before.brokenImages.includes(name));
  if (newlyBroken.length) {
    return { verdict: "broke", was: "shows its images", now: `broken image: ${newlyBroken.join(", ")}` };
  }
  return null;
}

export function compareEffects(attempt: Attempt, now: Effect): Change | null {
  const was = attempt.effect;
  const { kind } = attempt.item;
  if (!didSomething(was) || now.unsure) return null;
  const change = (verdict: Verdict): Change => ({
    verdict,
    was: describeEffect(was, kind),
    now: describeEffect(now, kind),
  });

  if (!didSomething(now) || (now.problem && !was.problem)) return change("broke");
  if (was.opened && !now.opened) return change("broke");
  if (was.opened && pageKey(was.opened) !== pageKey(now.opened!)) return change("changed");
  if (kind === "form" && was.sent.length && !now.sent.length) return change("broke");

  const nowOffers = now.offers.map(nameKey);
  const lost = was.offers.filter((name) => !nowOffers.includes(nameKey(name)));
  if (lost.length) {
    // As many as before means something was renamed, not removed.
    const verdict = now.offers.length < was.offers.length ? "broke" : "changed";
    const list = lost.map((name) => `“${name}”`).join(", ");
    return { verdict, was: `${kind === "form" ? "asks for" : "shows"} ${list}`, now: `no longer ${kind === "form" ? "asks for" : "shows"} it` };
  }
  if (was.change === "content" && !now.opened && now.change !== "content") return change("broke");
  // A form that sends to the wrong address looks fine to the visitor, but the message is lost.
  if (kind === "form" && was.sent.join() !== now.sent.join()) return change("broke");
  return null;
}

export function describeEffect(effect: Effect, kind: Item["kind"]): string {
  if (effect.problem && !didSomething(effect)) return effect.problem;
  const parts: string[] = [];
  if (effect.opened) parts.push(`opens ${effect.opened}`);
  if (effect.sent.length) parts.push(`sends ${effect.sent.join(", ")}`);
  if (effect.outside) parts.push(...effect.outside);
  if (kind === "button" && effect.offers.length) {
    parts.push(`shows ${effect.offers.slice(0, 5).map((name) => `“${name}”`).join(", ")}`);
  } else if (!parts.length && effect.change === "content") {
    parts.push("changes what the page shows");
  } else if (!parts.length && effect.change === "state") {
    parts.push("changes something small on the page");
  }
  if (effect.problem) parts.push(effect.problem);
  return parts.join("; ") || "does nothing";
}

const areaNames = { menu: " in the menu", footer: " in the footer", page: "" };

export function describeItem({ kind, name, area }: Item): string {
  return `${kind} “${name}”${areaNames[area]}`;
}

function missingItems(before: PageRecord, after: PageRecord): Difference[] {
  if (!before.items || !after.items) return [];
  return (["computer", "phone"] as const).flatMap((viewport) => {
    const oldItems = before.items![viewport];
    const newItems = after.items![viewport];
    const matches = matchItems(oldItems, newItems);
    return oldItems.flatMap((item, index) => {
      const match = matches[index] === null ? null : newItems[matches[index]!]!;
      const change = compareItems(item, match);
      return change ? [difference("missing", describeItem(item), { path: before.path, viewport, item }, change)] : [];
    });
  });
}

export function compareItems(item: Item, match: Item | null): Change | null {
  if (!match) return { verdict: "broke", was: "is there", now: "is gone" };
  if (nameKey(match.name) !== nameKey(item.name)) {
    return { verdict: "changed", was: `is called “${item.name}”`, now: `is called “${match.name}”` };
  }
  if (match.area !== item.area) {
    return { verdict: "changed", was: `is${areaNames[item.area] || " on the page"}`, now: `is${areaNames[match.area] || " on the page"}` };
  }
  if (match.jumpsNowhere && !item.jumpsNowhere) {
    return { verdict: "broke", was: "jumps to a part of the page", now: "jumps to a part that is not there" };
  }
  return null;
}

function difference(
  about: Difference["about"],
  subject: string,
  { path, viewport, item }: { path: string; viewport: Viewport; item?: Item },
  change: Change,
): Difference {
  return { about, subject, path, viewport, ...(item && { item }), ...change, places: [path], viewports: [viewport] };
}

function isSameAttempt(a: Attempt, b: Attempt): boolean {
  return a.path === b.path && a.viewport === b.viewport && a.item === b.item;
}

// A link that is gone from the menu is gone from every page. That is one difference, not twenty.
export function groupByPlace<Item extends Difference>(differences: Item[]): Item[] {
  const groups = new Map<string, Item>();
  for (const next of differences) {
    const key = [next.about, next.subject, next.verdict, next.was, next.now].join("|");
    const group = groups.get(key);
    if (!group) groups.set(key, next);
    else {
      group.places = [...new Set([...group.places, ...next.places])];
      group.viewports = [...new Set([...group.viewports, ...next.viewports])];
    }
  }
  return [...groups.values()];
}
