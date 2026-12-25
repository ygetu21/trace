import type { ElementHandle } from "playwright";
import type { Visit } from "./browser.ts";

// Outlines the link, button or form a picture is about and scrolls to it.
export async function markElement(element: ElementHandle<Element>): Promise<void> {
  await element.scrollIntoViewIfNeeded({ timeout: 2_000 }).catch(() => {});
  await element.evaluate((node) => {
    const { style } = node as HTMLElement;
    style.setProperty("outline", "3px solid #d93025", "important");
    style.setProperty("outline-offset", "3px", "important");
  });
}

export async function takePicture({ page }: Visit): Promise<Buffer | undefined> {
  // A missing picture should not hide a real difference.
  return page.screenshot({ type: "jpeg", quality: 60, timeout: 5_000 }).catch(() => undefined);
}
