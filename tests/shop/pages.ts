// A small working shop. breakages.ts breaks copies of it to measure what Trace notices.

export type Pages = Record<string, string>;

const menu = `
<header>
  <a href="/">Mug Shop</a>
  <button id="menu-button" aria-expanded="false">Menu</button>
  <nav id="menu">
    <a href="/products">Products</a>
    <a href="/about">About</a>
    <a href="/help">Help</a>
    <a href="/contact">Contact</a>
  </nav>
</header>
<script>
  document.querySelector("#menu-button").addEventListener("click", (event) => {
    const isOpen = document.body.classList.toggle("menu-open");
    event.currentTarget.setAttribute("aria-expanded", isOpen);
  });
</script>`;

// The clock and the quote change by themselves, which must never look like a difference.
const footer = `
<footer>
  <a href="/contact">Contact</a>
  <a href="https://www.instagram.com/" target="_blank">Instagram</a>
  <span id="clock"></span>
  <span id="quote"></span>
</footer>
<script>
  const showTime = () => { document.querySelector("#clock").textContent = Date.now(); };
  showTime();
  setInterval(showTime, 100);
  document.querySelector("#quote").textContent = ["Lovely mugs", "Fast shipping", "Great gift"][Date.now() % 3];
</script>`;

const styles = `
body { max-width: 860px; margin: 0 auto; padding: 24px; font: 17px/1.6 system-ui, sans-serif; color: #2b2320; background: #faf6f0; }
header { display: flex; align-items: center; gap: 24px; margin-bottom: 40px; }
header > a { font-weight: 700; }
nav { display: flex; gap: 18px; }
a { color: inherit; }
button { padding: 8px 16px; border: 0; border-radius: 8px; font: inherit; color: #fff; background: #a4502f; }
#menu-button { display: none; }
main { min-height: 420px; }
label { display: block; margin: 12px 0; }
footer { display: flex; gap: 18px; margin-top: 48px; font-size: 14px; }
@media (max-width: 600px) {
  #menu-button { display: block; margin-left: auto; }
  header { flex-wrap: wrap; }
  nav { display: none; flex-basis: 100%; flex-direction: column; }
  .menu-open nav { display: flex; }
}`;

function page(title: string, main: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>${styles}</style>
</head>
<body>${menu}<main><h1>${title}</h1>${main}</main>${footer}</body>
</html>`;
}

function mugPage(color: string, price: string): string {
  return page(
    `${color} mug`,
    `<img src="/mug.svg" alt="A ${color.toLowerCase()} mug" width="120" height="120">
    <p>Made by hand. Holds twelve ounces. <b id="price">${price}</b></p>
    <button id="add">Add to cart</button>
    <p id="cart">Your cart is empty.</p>
    <button id="save">Save for later</button>
    <script>
      let count = 0;
      document.querySelector("#add").addEventListener("click", () => {
        count += 1;
        document.querySelector("#cart").textContent = "In your cart: " + count;
      });
      document.querySelector("#save").addEventListener("click", () => {
        fetch("/api/saved", { method: "POST" }).catch(() => {});
      });
    </script>`,
  );
}

export const mugPicture = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="120" height="120">
<path d="M4 5h12v12a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3zM16 8h2a3 3 0 0 1 0 6h-2" fill="none" stroke="#a4502f" stroke-width="1.6"/>
</svg>`;

export const shop: Pages = {
  "/": page(
    "Mugs made by hand",
    `<p>From a small studio, shipped every week.</p>
    <p><a href="/products">See all mugs</a></p>
    <p><a href="/about">How they are made</a></p>`,
  ),
  "/products": page(
    "Products",
    `<p>Everything we have right now.</p>
    <ul>
      <li><a href="/products/blue">Blue mug</a></li>
      <li><a href="/products/red">Red mug</a></li>
    </ul>
    <button id="sort" aria-pressed="false">Cheapest first</button>
    <script>
      document.querySelector("#sort").addEventListener("click", (event) => {
        event.currentTarget.setAttribute("aria-pressed", "true");
        const list = document.querySelector("main ul");
        list.append(list.firstElementChild);
      });
    </script>`,
  ),
  "/products/blue": mugPage("Blue", "$24"),
  "/products/red": mugPage("Red", "$22"),
  "/about": page("About", `<p>We have made mugs by hand since 2015.</p><p><a href="/care">Caring for your mug</a></p>`),
  "/care": page("Caring for your mug", "<p>Wash it by hand.</p>"),
  "/help": page(
    "Help",
    `<p><a href="#returns">Returns</a></p>
    <details><summary>How long does shipping take?</summary><p>Two to four days.</p></details>
    <h2 id="returns">Returns</h2><p>Free for thirty days.</p>
    <form action="/help/search"><label>Search <input type="search" name="q"></label><button>Search help</button></form>`,
  ),
  "/contact": page(
    "Contact",
    `<form action="/api/contact" method="post">
      <label>Email <input type="email" name="email" required></label>
      <label>Message <textarea name="message" required></textarea></label>
      <button>Send message</button>
    </form>`,
  ),
};
