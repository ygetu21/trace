import http from "node:http";
import type { AddressInfo } from "node:net";
import { mugPicture, type Pages } from "./pages.ts";

export interface ShopServer {
  url: string;
  // Requests that would have changed something. Trace must never let one through.
  writes: string[];
  // Switches to another version of the shop.
  show(pages: Pages): void;
  close(): Promise<void>;
}

// Any free port, unless one is given.
export async function serveShop(startPages: Pages, port = 0): Promise<ShopServer> {
  let pages = startPages;
  const writes: string[] = [];
  const server = http.createServer((request, response) => {
    const { pathname } = new URL(request.url!, "http://localhost");
    if (request.method !== "GET") writes.push(`${request.method} ${pathname}`);
    if (pathname === "/mug.svg") {
      response.writeHead(200, { "content-type": "image/svg+xml" }).end(mugPicture);
      return;
    }
    const page = pages[pathname];
    if (page?.startsWith("redirect:")) {
      response.writeHead(302, { location: page.slice("redirect:".length) }).end();
      return;
    }
    const type = page && pathname.endsWith(".pdf") ? "application/pdf" : "text/html";
    response.writeHead(page ? 200 : 404, { "content-type": type, "cache-control": "no-store" }).end(page ?? "<h1>Page not found</h1>");
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    writes,
    show: (next) => {
      pages = next;
    },
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
