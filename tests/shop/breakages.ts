import { shop, type Pages } from "./pages.ts";

export interface Version {
  name: string;
  pages: Pages;
}

const allPages = Object.keys(shop);

// Fails loudly when a change no longer applies, so a breakage can never silently do nothing.
function change(paths: string[], from: string, to: string): Pages {
  const pages = { ...shop };
  for (const path of paths) {
    if (!shop[path]!.includes(from)) throw new Error(`${path} does not contain: ${from}`);
    pages[path] = shop[path]!.replace(from, to);
  }
  return pages;
}

function without(path: string): Pages {
  const { [path]: _, ...pages } = shop;
  return pages;
}

const menuContact = `    <a href="/contact">Contact</a>\n  </nav>`;
const contactForm = shop["/contact"]!.match(/<form[^]*<\/form>/)![0];

// Each of these takes something away from a visitor.
export const breakages: Version[] = [
  { name: "a main page is gone", pages: without("/products") },
  { name: "a page deep in the site is gone", pages: without("/care") },
  { name: "a page comes up empty", pages: { ...shop, "/about": "<!doctype html><title>About</title><div id=root></div>" } },
  { name: "a page throws a script error", pages: change(["/about"], "<h1>", "<script>startTour()</script><h1>") },
  { name: "a picture does not load", pages: change(["/products/red"], "/mug.svg", "/mugs/red.svg") },
  { name: "a page says it could not load something", pages: change(["/help"], "<h1>", `<p id="answers">Loading…</p><script>
    fetch("/answers.json").then((response) => {
      if (!response.ok) document.querySelector("#answers").textContent = "The answers couldn't be loaded right now.";
    });
  </script><h1>`) },
  { name: "a link is gone from the menu", pages: change(allPages, menuContact, "  </nav>") },
  { name: "a link is gone from the footer", pages: change(allPages, `<footer>\n  <a href="/contact">Contact</a>`, "<footer>") },
  { name: "a product is gone from the list", pages: change(["/products"], `<li><a href="/products/red">Red mug</a></li>`, "") },
  { name: "a link is covered by something", pages: change(["/"], "<h1>", `<div style="position:fixed;inset:0;z-index:9"></div><h1>`) },
  { name: "a link does not open anything", pages: change(["/"], `<a href="/about">How`, `<a href="/about" onclick="return false">How`) },
  { name: "a jump link points nowhere", pages: change(["/help"], `id="returns"`, `id="returning"`) },
  { name: "a button is gone", pages: change(["/products/blue"], `<button id="save">Save for later</button>`, `<i id="save"></i>`) },
  { name: "a button does nothing", pages: change(["/products/blue"], `"#add").addEventListener("click"`, `"#add").addEventListener("clicked"`) },
  { name: "a button throws an error", pages: change(["/products/blue"], "count += 1;", "cart.add(1);") },
  { name: "a button is switched off", pages: change(["/products/red"], `<button id="add">`, `<button id="add" disabled>`) },
  { name: "a button no longer saves", pages: change(["/products/blue"], `fetch("/api/saved", { method: "POST" }).catch(() => {});`, "") },
  { name: "sorting does nothing", pages: change(["/products"], "list.append(list.firstElementChild);", "") },
  { name: "the phone menu does not open", pages: change(allPages, ".menu-open nav", ".open nav") },
  { name: "the form is gone", pages: change(["/contact"], contactForm, "") },
  { name: "the form does not send", pages: change(["/contact"], `method="post"`, `method="post" onsubmit="return false"`) },
  { name: "the form lost a field", pages: change(["/contact"], `<label>Message <textarea name="message" required></textarea></label>`, "") },
  { name: "the form sends to another address", pages: change(["/contact"], "/api/contact", "/api/contcat") },
  { name: "the price is wrong", pages: change(["/products/blue"], "$24", "$2400") },
  { name: "the cart counts twice", pages: change(["/products/blue"], "count += 1;", "count += 2;") },
];

export function brokenShop(name: string): Pages {
  const breakage = breakages.find((version) => version.name === name);
  if (!breakage) throw new Error(`There is no breakage called: ${name}`);
  return breakage.pages;
}

// Ordinary updates. None of these should fail.
export const harmlessChanges: Version[] = [
  { name: "nothing changed", pages: shop },
  { name: "new wording", pages: change(["/"], "From a small studio, shipped every week.", "Shipped weekly from our studio.") },
  { name: "new colors", pages: change(allPages, "background: #a4502f", "background: #2f5ba4") },
  { name: "a new product", pages: change(["/products"], "<ul>", `<ul><li><a href="/products/blue?size=large">Large blue mug</a></li>`) },
  { name: "a renamed link", pages: change(allPages, menuContact, `    <a href="/contact">Get in touch</a>\n  </nav>`) },
  { name: "a new order", pages: change(["/products"], `<li><a href="/products/blue">Blue mug</a></li>\n      <li><a href="/products/red">Red mug</a></li>`, `<li><a href="/products/red">Red mug</a></li>\n      <li><a href="/products/blue">Blue mug</a></li>`) },
  { name: "a slower page", pages: change(["/products/blue"], "<script>\n      let count", `<script type="module">\n      await new Promise((done) => setTimeout(done, 1200));\n      let count`) },
];
