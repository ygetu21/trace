import { chromium, type BrowserContext, type Page, type Response } from "playwright";
import { TraceError } from "./errors.ts";
import { parseTarget, resolveHost } from "./network-policy.ts";
import { notForTrace } from "./not-for-trace.ts";
import { noticeOutsideResults } from "./outside-results.ts";
import { startOutboundProxy } from "./outbound-proxy.ts";
import { siteAt, type Site } from "./site.ts";

export const viewports = {
  computer: { width: 1440, height: 960 },
  phone: { width: 390, height: 844 },
} as const;

export type Viewport = keyof typeof viewports;

export interface OpenSite {
  site: Site;
  // Where the given address ended up after redirects.
  startUrl: string;
  // A clean visit: nothing is remembered from other visits.
  newVisit(viewport: Viewport): Promise<Visit>;
  close(): Promise<void>;
}

export interface Visit {
  page: Page;
  // Requests that would have changed something, such as "POST https://example.com/api/contact".
  // They are recorded and stopped, so they never reach the site.
  stoppedRequests: string[];
  // What the page did outside itself, such as "opens the share menu".
  outsideResults: string[];
  // Script errors the page did not handle.
  errors: string[];
  // Data the page asked for and did not get, because of the site itself. Pages often hide this.
  failedReads: FailedRead[];
  // Whether Trace stopped any request so far. A script error after that may be its own doing.
  hasInterfered(): boolean;
  // From here on, stop reads too. Used before typing into a form, so nothing typed can leave.
  stopAllRequests(): void;
  // From here on, the visit stays on this page: opening another one is stopped too.
  stayHere(): void;
  // Clears what the site saved in the browser, as if the visitor had never been there.
  forget(): Promise<void>;
  close(): Promise<void>;
}

export interface FailedRead {
  address: string;
  // Such as "answered with HTTP 500".
  reason: string;
}

const PAGE_TIMEOUT_MS = 20_000;

// Each site gets its own browser and proxy, so only the site that is on this computer may reach it.
export async function openSite(address: string, signal: AbortSignal): Promise<OpenSite> {
  const target = parseTarget(address);
  await resolveHost(target, target);
  signal.throwIfAborted();

  const proxy = await startOutboundProxy({ localTarget: target });
  const browser = await chromium
    .launch({
      // The installed Chrome, unless another one is named, such as "chromium" for Playwright's own.
      channel: process.env.TRACE_BROWSER_CHANNEL || "chrome",
      env: browserEnvironment(),
      proxy: { server: proxy.url, bypass: "<-loopback>" },
      args: ["--disable-quic", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"],
    })
    .catch(async (error: Error) => {
      await proxy.close();
      throw new TraceError(`The browser could not start. ${error.message.split("\n")[0]}`);
    });

  const closeBrowser = () => void browser.close().catch(() => {});
  signal.addEventListener("abort", closeBrowser, { once: true });
  const close = async () => {
    signal.removeEventListener("abort", closeBrowser);
    await browser.close().catch(() => {});
    await proxy.close();
  };

  const newVisit = async (viewport: Viewport) => {
    const context = await browser.newContext({
      viewport: viewports[viewport],
      isMobile: viewport === "phone",
      hasTouch: viewport === "phone",
      acceptDownloads: false,
      serviceWorkers: "block",
      // Fewer moving parts, so what changes after a click is easier to see.
      reducedMotion: "reduce",
    });
    return startVisit(context);
  };

  try {
    const startUrl = await followToStart(await newVisit("computer"), target.href);
    return { site: siteAt(startUrl), startUrl, newVisit, close };
  } catch (error) {
    await close();
    throw error;
  }
}

async function startVisit(context: BrowserContext): Promise<Visit> {
  const stoppedRequests: string[] = [];
  const errors: string[] = [];
  let isEverythingStopped = false;
  let isStayingHere = false;
  let hasInterfered = false;

  await context.route("**/*", (route) => {
    const request = route.request();
    const method = request.method();
    const isRead = method === "GET" || method === "HEAD";
    const isAllowed = isRead && !isEverythingStopped && !(isStayingHere && request.isNavigationRequest());
    if (isAllowed) return route.continue();

    hasInterfered = true;
    // Beacons are page statistics, not something the visitor did.
    if (request.resourceType() !== "ping" && (!isRead || request.isNavigationRequest())) {
      stoppedRequests.push(`${method} ${withoutQuery(request.url())}`);
    }
    return route.abort("aborted");
  });
  await context.routeWebSocket("**/*", (socket) => {
    hasInterfered = true;
    socket.close();
  });

  const page = await context.newPage();
  page.setDefaultTimeout(5_000);
  page.on("pageerror", (error) => errors.push(error.message.split("\n")[0]!.slice(0, 200)));
  const outsideResults = await noticeOutsideResults(context, page);
  const failedReads = noticeFailedReads(page);

  return {
    page,
    stoppedRequests,
    outsideResults,
    errors,
    failedReads,
    hasInterfered: () => hasInterfered,
    stopAllRequests: () => {
      isEverythingStopped = true;
    },
    stayHere: () => {
      isStayingHere = true;
    },
    forget: async () => {
      await context.clearCookies();
      await page
        .evaluate(() => {
          localStorage.clear();
          sessionStorage.clear();
        })
        .catch(() => {});
    },
    close: () => context.close().catch(() => {}),
  };
}

// Only failures that are certainly the site's own. A dropped connection could be Trace or the network.
function noticeFailedReads(page: Page): FailedRead[] {
  const failed: FailedRead[] = [];
  page.on("response", (response) => {
    const isData = ["fetch", "xhr"].includes(response.request().resourceType());
    const status = response.status();
    if (!isData || response.request().method() !== "GET" || status < 400 || notForTrace.includes(status)) return;
    failed.push({ address: withoutQuery(response.url()), reason: `answered with HTTP ${status}` });
  });
  // The browser only reports this in its console: the site forbids its own page to load something.
  page.on("console", (message) => {
    const blocked = /^Connecting to '([^']+)' violates .*"connect-src/.exec(message.text());
    if (blocked) failed.push({ address: withoutQuery(blocked[1]!), reason: "was blocked by the site's own Content Security Policy (connect-src)" });
  });
  return failed;
}

function withoutQuery(address: string): string {
  return address.split("?")[0]!;
}

// Follows redirects such as example.com to www.example.com, so the site is known by its real address.
async function followToStart(visit: Visit, address: string): Promise<string> {
  try {
    const response = await visit.page.goto(address, { timeout: PAGE_TIMEOUT_MS, waitUntil: "domcontentloaded" });
    const status = response?.status() ?? 0;
    if (!response || status >= 400) {
      throw new TraceError(`${address} answered with an error (HTTP ${status}), so there is nothing to try.`);
    }
    if (!isWebPage(response)) {
      throw new TraceError(`${address} is not a web page.`);
    }
    return visit.page.url();
  } catch (error) {
    if (error instanceof TraceError) throw error;
    throw new TraceError(`Could not open ${address}. Is it running?`);
  } finally {
    await visit.close();
  }
}

export function isWebPage(response: Response): boolean {
  return /text\/html|application\/xhtml\+xml/.test(response.headers()["content-type"] ?? "");
}

// The browser visits sites Trace does not control, so it only gets the few environment variables
// it needs to start. Keys in the person's shell never reach it.
export function browserEnvironment(environment: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const allowed: Record<string, string> = {};
  for (const name of ["PATH", "HOME", "TMPDIR", "LANG", "DISPLAY", "XDG_RUNTIME_DIR"]) {
    if (environment[name]) allowed[name] = environment[name];
  }
  return allowed;
}
