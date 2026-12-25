import type { ElementHandle, Page } from "playwright";

// What a click changed on the page itself.
export type PageChange = "content" | "state" | "nothing";

const IDLE_MS = 600;
const HOVER_MS = 250;

// Watches the page before and after a click. Whatever already moves while nobody touches the page
// (a clock, a slideshow) is remembered first, so it is not mistaken for the result of the click.
// Then it points at the element, because some buttons already react to that.
export async function watchPage(page: Page, clicked: ElementHandle<Element>) {
  const watcher = await page.evaluateHandle(startWatching, clicked);
  await page.waitForTimeout(IDLE_MS);
  await watcher.evaluate((it) => it.rememberWhatMovesByItself());
  if (!(await page.evaluate(() => navigator.maxTouchPoints > 0))) {
    await clicked.hover({ timeout: 3_000 });
    await page.waitForTimeout(HOVER_MS);
  }
  const hoverChange = await watcher.evaluate((it) => it.change());
  await watcher.evaluate((it) => it.startOver());
  return {
    reactsToPointer: hoverChange !== "nothing",
    change: (): Promise<PageChange> => watcher.evaluate((it) => it.change()),
    startOver: () => watcher.evaluate((it) => it.startOver()),
    // What the screen looks like, without the clicked element and whatever moves by itself.
    picture: async (): Promise<Buffer> => {
      await watcher.evaluate((it) => it.hideMovingParts());
      const picture = await page.screenshot({ animations: "disabled" });
      await watcher.evaluate((it) => it.showMovingParts());
      return picture;
    },
  };
}

// Runs inside the visited page.
function startWatching(clicked: Element) {
  const isWholePage = (node: Node) => node === document.body || node === document.documentElement;
  const elementOf = (node: Node) => (node instanceof Element ? node : node.parentElement);
  // Scripts often restyle a button while it is pressed. That alone is not a result.
  const isPressEffect = (record: MutationRecord) =>
    record.type === "attributes" &&
    (record.target === clicked || clicked.contains(record.target)) &&
    !/^(aria-|data-state$|open$)/.test(record.attributeName ?? "");

  const movingContent = new Set<Element>();
  const movingAttributes = new Set<Node>();
  const changesSoFar: MutationRecord[] = [];
  // The styles to put back after a picture.
  const hidden: [CSSStyleDeclaration, string, string][] = [];
  const observer = new MutationObserver((records) => changesSoFar.push(...records));
  const collect = () => changesSoFar.push(...observer.takeRecords());
  observer.observe(document, { subtree: true, childList: true, characterData: true, attributes: true });

  const visibleText = () => document.body.innerText;
  let scrollBeforeClick = window.scrollY;
  let textBeforeClick = visibleText();
  let textMovesByItself = false;

  const movesByItself = (record: MutationRecord) => {
    if (record.type === "attributes") return movingAttributes.has(record.target);
    const element = elementOf(record.target);
    return [...movingContent].some((moving) => moving.contains(element));
  };

  const startOver = () => {
    collect();
    changesSoFar.length = 0;
    textBeforeClick = visibleText();
    scrollBeforeClick = window.scrollY;
  };

  return {
    rememberWhatMovesByItself() {
      collect();
      for (const record of changesSoFar) {
        const element = elementOf(record.target);
        if (record.type === "attributes") movingAttributes.add(record.target);
        else if (element && !isWholePage(element)) movingContent.add(element);
      }
      textMovesByItself = visibleText() !== textBeforeClick;
      startOver();
    },

    startOver,

    hideMovingParts() {
      const parts = [clicked, ...movingContent, ...movingAttributes].filter(
        (node): node is HTMLElement => node instanceof HTMLElement && !isWholePage(node),
      );
      for (const { style } of parts) {
        hidden.push([style, style.getPropertyValue("visibility"), style.getPropertyPriority("visibility")]);
        style.setProperty("visibility", "hidden", "important");
      }
    },

    showMovingParts() {
      for (const [style, value, priority] of hidden.reverse()) style.setProperty("visibility", value, priority);
      hidden.length = 0;
    },

    change() {
      collect();
      const caused = changesSoFar.filter((record) => !movesByItself(record) && !isPressEffect(record));
      if (caused.some((record) => record.type !== "attributes")) return "content" as const;
      if (!textMovesByItself && visibleText() !== textBeforeClick) return "content" as const;
      if (caused.length || Math.abs(window.scrollY - scrollBeforeClick) > 50) return "state" as const;
      return "nothing" as const;
    },
  };
}
