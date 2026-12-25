import type { Page } from "playwright";

// Facts about one page that visitors, search engines and screen readers depend on.
export interface PageFacts {
  title: string;
  description: string;
  hasShareImage: boolean;
  hasIcon: boolean;
  language: string;
  fitsPhone: boolean;
  imagesWithoutText: string[];
  fieldsWithoutLabel: string[];
  linksToThisComputer: string[];
  placeholderText: string | null;
}

export function readFacts(page: Page): Promise<PageFacts> {
  return page.evaluate(async () => {
    const clean = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
    const meta = (name: string) =>
      clean(document.querySelector(`meta[name="${name}"], meta[property="${name}"]`)?.getAttribute("content"));
    const nameOf = (element: Element) =>
      clean((element as HTMLElement).innerText) || clean(element.getAttribute("aria-label")) || "unnamed";
    const visible = (selector: string) =>
      [...document.querySelectorAll(selector)].filter((element) => element.checkVisibility());

    const isLocal = /^(localhost|127\.0\.0\.1)$/;
    const links = visible("a[href]") as HTMLAnchorElement[];
    const fields = visible("input:not([type=hidden], [type=submit], [type=button], [type=reset], [type=image]), select, textarea");
    const hasLabel = (field: Element) =>
      Boolean((field as HTMLInputElement).labels?.length) ||
      ["aria-label", "aria-labelledby", "title"].some((name) => field.getAttribute(name));

    // What a person would call the field, so they can find it.
    const describeField = (field: Element) => {
      const nearby = clean(field.closest("label")?.innerText);
      const hint = nearby || clean(field.getAttribute("placeholder")) || clean(field.getAttribute("name"));
      const type = field.getAttribute("type") ?? field.tagName.toLowerCase();
      const kind = type === "range" ? "slider" : `${type} field`;
      // A label only names the first control inside it, and <output> counts as one.
      const reason = nearby ? " (the label around it names something else)" : "";
      return hint ? `${kind} “${hint}”${reason}` : kind;
    };

    // Browsers also look for this file by themselves. When that can't be checked, nothing is claimed.
    const hasIconFile = () => fetch("/favicon.ico").then((response) => response.ok, () => true);

    return {
      title: clean(document.title),
      description: meta("description"),
      hasShareImage: Boolean(meta("og:image") || meta("twitter:image")),
      hasIcon: Boolean(document.querySelector("link[rel~=icon]")) || (await hasIconFile()),
      language: document.documentElement.lang,
      fitsPhone: document.documentElement.scrollWidth <= window.innerWidth + 2,
      // An empty alt is a choice: it marks a picture as decoration.
      imagesWithoutText: visible("img:not([alt])").map(
        (image) => new URL((image as HTMLImageElement).src, location.href).pathname.split("/").pop() || "image",
      ),
      fieldsWithoutLabel: fields
        .filter((field) => !hasLabel(field))
        .map(describeField),
      linksToThisComputer: isLocal.test(location.hostname)
        ? []
        : links.filter((link) => isLocal.test(link.hostname)).map(nameOf),
      placeholderText: /lorem ipsum[^.]{0,40}/i.exec(document.body.innerText)?.[0] ?? null,
    };
  });
}
