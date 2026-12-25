// The two versions of a site live at different addresses, so pages are remembered by their path
// inside the site: "/about" is the same page on https://example.com and http://localhost:3000.

export interface Site {
  origin: string;
  // The folder the site lives in: "/" for most sites, "/shop/" for https://example.com/shop/.
  base: string;
}

export function siteAt(startUrl: string): Site {
  const url = new URL(startUrl);
  return { origin: url.origin, base: url.pathname.slice(0, url.pathname.lastIndexOf("/") + 1) };
}

// Null for an address that is not part of the site.
export function pathIn(site: Site, address: string): string | null {
  const url = new URL(address);
  if (url.origin !== site.origin || !url.pathname.startsWith(site.base)) return null;
  return `/${url.pathname.slice(site.base.length)}${url.search}`;
}

export function urlIn(site: Site, path: string): string {
  return site.origin + site.base + path.slice(1);
}

// "/about/" and "/about" are the same page.
export function pageKey(path: string): string {
  const [pathname = "", search] = path.split("?");
  const trimmed = pathname.replace(/\/+$/, "") || "/";
  return search ? `${trimmed}?${search}` : trimmed;
}

// People type "mysite.com" or "localhost:3000".
export function withProtocol(address: string): string {
  const text = address.trim();
  if (/^[a-z]+:\/\//i.test(text)) return text;
  return /^(localhost|127\.0\.0\.1)([:/]|$)/i.test(text) ? `http://${text}` : `https://${text}`;
}
