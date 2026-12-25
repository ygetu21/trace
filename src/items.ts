import type { ElementHandle, Page } from "playwright";
import { pageKey, pathIn, type Site } from "./site.ts";

export type Area = "menu" | "page" | "footer";

// Something a visitor can use: a link, a button or a form.
export interface Item {
  kind: "link" | "button" | "form";
  name: string;
  area: Area;
  disabled: boolean;
  // Buttons only: the choice that is on right now, such as the open tab. Pressing it changes nothing.
  isSelected?: boolean;
  // Links only: a path for the site's own pages, otherwise the full address.
  to?: string;
  // Links only: it opens in the same tab. Trace does not follow downloads and new tabs.
  isPlain?: boolean;
  // Links only: it jumps to a part of this page that does not exist.
  jumpsNowhere?: boolean;
  // Forms only.
  fields?: string[];
  // Forms only: asks for a password, card or file, so Trace leaves it alone.
  isPrivate?: boolean;
}

export interface FoundItems {
  items: Item[];
  elementOf(index: number): Promise<ElementHandle<Element>>;
}

const MAX_ITEMS = 300;

// Everything a visitor can use on the page right now.
export async function findItems(page: Page, site: Site): Promise<FoundItems> {
  const found = await page.evaluateHandle(collectInPage, MAX_ITEMS);
  const items: Item[] = await found.evaluate((result) => result.items);
  return {
    items: items.map((item) => (item.to ? { ...item, to: destination(site, item.to) } : item)),
    elementOf: async (index) => {
      const handle = await found.evaluateHandle((result, at) => result.elements[at]!, index);
      return handle.asElement() as ElementHandle<Element>;
    },
  };
}

function destination(site: Site, address: string): string {
  const path = pathIn(site, address);
  return path === null ? address : pageKey(path) + new URL(address).hash;
}

// Counts change by themselves ("3 likes"), so numbers and letter case don't make it another item.
export function nameKey(name: string): string {
  return name.toLowerCase().replace(/\d+/g, "0");
}

// Finds each old item among the new ones. Returns the new item's index for every old item, or null
// for an old item that is gone. Better matches are made first, and each new item is used only once,
// so a "Contact" link missing from the menu is not confused with the one in the footer.
export function matchItems(before: Item[], after: Item[]): (number | null)[] {
  const matches: (number | null)[] = before.map(() => null);
  const isTaken = new Set<number>();
  const sameName = (a: Item, b: Item) => nameKey(a.name) === nameKey(b.name);
  const sameFields = (a: Item, b: Item) => a.fields?.join("|") === b.fields?.join("|");

  const rules: ((a: Item, b: Item) => boolean)[] = [
    (a, b) => a.area === b.area && sameName(a, b) && a.to === b.to,
    (a, b) => a.area === b.area && sameName(a, b),
    // Renamed: it still leads to the same place.
    (a, b) => a.area === b.area && a.kind === "link" && a.to === b.to,
    (a, b) => a.area === b.area && a.kind === "form" && sameFields(a, b),
    // Moved to another part of the page.
    (a, b) => sameName(a, b) && a.to === b.to,
  ];
  for (const isMatch of rules) {
    before.forEach((item, index) => {
      if (matches[index] !== null) return;
      const found = after.findIndex(
        (candidate, at) => !isTaken.has(at) && candidate.kind === item.kind && isMatch(item, candidate),
      );
      if (found === -1) return;
      matches[index] = found;
      isTaken.add(found);
    });
  }
  return matches;
}

// Runs inside the visited page.
function collectInPage(maxItems: number) {
  const linkOrButton =
    "a[href], button, summary, input[type=button], [role=button], [role=tab], [role=switch], [role=menuitem]";
  const selected =
    "[aria-pressed=true], [aria-selected=true], [aria-checked=true], [aria-current]:not([aria-current=false]), [data-state=active], [data-state=on]";
  const privateFields =
    "input[type=password], input[type=file], input[autocomplete^=cc-], input[autocomplete=one-time-code]";

  // Site text ends up in a terminal, so control characters are dropped.
  const clean = (text: string | null | undefined) =>
    (text ?? "").replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 80);

  const canBeUsed = (element: Element) => {
    const box = element.getBoundingClientRect();
    return (
      box.width > 1 &&
      box.height > 1 &&
      element.checkVisibility({ visibilityProperty: true }) &&
      getComputedStyle(element).pointerEvents !== "none" &&
      !element.closest("[inert], [aria-hidden=true]")
    );
  };

  // A picture's description is part of what a link says, also when there is text next to it.
  const contentOf = (element: Element) => {
    const text = clean((element as HTMLElement).innerText);
    const pictures = [...element.querySelectorAll("img[alt]")].map((picture) => clean(picture.getAttribute("alt")));
    return clean([...new Set(pictures)].filter((name) => !text.includes(name)).concat(text).join(" "));
  };

  const nameOf = (element: Element) => {
    const labelledBy = (element.getAttribute("aria-labelledby") ?? "")
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent ?? "")
      .join(" ");
    return (
      clean(element.getAttribute("aria-label")) ||
      clean(labelledBy) ||
      contentOf(element) ||
      clean((element as HTMLInputElement).value) ||
      clean(element.getAttribute("title"))
    );
  };

  const areaOf = (element: Element): "menu" | "page" | "footer" => {
    if (element.closest("footer")) return "footer";
    return element.closest("header, nav") ? "menu" : "page";
  };

  const fieldName = (field: Element) => {
    const labels = (field as HTMLInputElement).labels;
    return (
      clean(field.getAttribute("aria-label")) ||
      clean(labels?.[0]?.innerText) ||
      clean(field.getAttribute("placeholder")) ||
      clean(field.getAttribute("name"))
    );
  };

  const jumpsNowhere = (link: HTMLAnchorElement) => {
    const isOnThisPage = link.href.split("#")[0] === location.href.split("#")[0];
    // "#top" always works, and "#/page" is how some sites write their page addresses.
    if (!isOnThisPage || !/^#[^/]/.test(link.hash) || link.hash === "#top") return false;
    const id = decodeURIComponent(link.hash.slice(1));
    return !document.getElementById(id) && !document.getElementsByName(id).length;
  };

  const items = [];
  const elements: Element[] = [];

  for (const element of document.querySelectorAll(linkOrButton)) {
    if (items.length >= maxItems) break;
    if (!canBeUsed(element)) continue;
    // A form's own buttons are tried as part of the form.
    const type = element.getAttribute("type");
    if (element.closest("form") && element.tagName !== "A" && type !== "button") continue;

    const isLink = element instanceof HTMLAnchorElement && element.getAttribute("href") !== "#";
    items.push({
      kind: isLink ? ("link" as const) : ("button" as const),
      name: nameOf(element) || (isLink ? element.pathname : "unnamed button"),
      area: areaOf(element),
      disabled: element.matches(":disabled, [aria-disabled=true]"),
      ...(element.matches(selected) && { isSelected: true }),
      ...(isLink && {
        to: element.href,
        isPlain: !element.download && ["", "_self"].includes(element.target),
        jumpsNowhere: jumpsNowhere(element),
      }),
    });
    elements.push(element);
  }

  for (const form of document.querySelectorAll("form")) {
    if (items.length >= maxItems) break;
    if (!canBeUsed(form)) continue;
    const fields = [...form.querySelectorAll("input, select, textarea")].filter(
      (field) => canBeUsed(field) && !field.matches("[type=submit], [type=button], [type=reset]"),
    );
    const submit = form.querySelector("[type=submit], button:not([type])");
    items.push({
      kind: "form" as const,
      name: clean(form.getAttribute("aria-label")) || (submit && nameOf(submit)) || "form",
      area: areaOf(form),
      disabled: false,
      fields: fields.map(fieldName),
      isPrivate: Boolean(form.querySelector(privateFields)),
    });
    elements.push(form);
  }
  return { items, elements };
}
