import type { BrowserContext, Page } from "playwright";

// Some buttons work without changing the page: they share, copy, print, play or download. This
// notices those results. Sharing, copying and printing are only noted and not carried out, so a check
// never opens a menu or replaces what the person has copied.
export async function noticeOutsideResults(context: BrowserContext, page: Page): Promise<string[]> {
  const results: string[] = [];
  await context.exposeBinding("traceNotice", (_, result: string) => void results.push(result));
  await context.addInitScript(watchBrowserFeatures);

  page.on("dialog", (dialog) => {
    results.push("shows a message box");
    void dialog.dismiss().catch(() => {});
  });
  page.on("download", () => results.push("downloads a file"));
  page.on("filechooser", () => results.push("asks for a file"));
  context.on("page", (popup) => {
    if (popup === page) return;
    results.push("opens a new tab");
    void popup.close().catch(() => {});
  });
  return results;
}

// Runs inside every visited page, before the page's own scripts.
function watchBrowserFeatures() {
  const notice = (window as unknown as { traceNotice: (result: string) => void }).traceNotice;
  // Replaces a browser feature. `answer` is what the page gets back; without it the feature still runs.
  const watch = (owner: object | undefined, name: string, result: string, answer?: () => unknown) => {
    const original = (owner as Record<string, unknown> | undefined)?.[name];
    if (!owner || typeof original !== "function") return;
    Object.defineProperty(owner, name, {
      configurable: true,
      writable: true,
      value(this: unknown, ...values: unknown[]) {
        notice(result);
        return answer ? answer() : original.apply(this, values);
      },
    });
  };
  const done = () => Promise.resolve();

  watch(Navigator.prototype, "share", "opens the share menu", done);
  watch(globalThis.Clipboard?.prototype, "writeText", "copies something", done);
  watch(globalThis.Clipboard?.prototype, "write", "copies something", done);
  watch(Document.prototype, "execCommand", "copies something", () => true);
  watch(window, "print", "prints the page", () => undefined);
  watch(HTMLMediaElement.prototype, "play", "plays something");
  watch(HTMLMediaElement.prototype, "pause", "stops something");
  watch(globalThis.AudioContext?.prototype, "resume", "plays something");
  watch(globalThis.AudioScheduledSourceNode?.prototype, "start", "plays something");
  watch(Element.prototype, "requestFullscreen", "fills the screen");
  watch(globalThis.Notification, "requestPermission", "asks for permission", () => Promise.resolve("denied"));
}
