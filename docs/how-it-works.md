# How Trace works

`webtrace` and `webtrace check` go through one site (`src/survey.ts`), look again at everything that did not work, and turn the rest into advice (`src/advice.ts`, with the page facts from `src/basics.ts`). The screen is one HTML file and a small server in `src/app`. The server only listens on this computer and refuses requests from other websites, because Trace can reach sites on this computer.

`npm run score` measures the tool against broken copies of a small shop in `tests/shop`.

## Advice

`src/look.ts` collects what a visitor sees on one page at computer and phone size: the text, what can be used, and one picture per screen. `src/linked-pages.ts` reads the text of up to 15 of the site's own pages that the page links to, menu and footer links first. Linked PDFs are read too (`src/pdf.ts`). It lists what it could not read, so the AI does not call that missing, and reads the title of up to 10 links to other sites, to notice one that leads to the wrong place. `src/ai/think.ts` turns all of it into questions for an AI model: one review looks at the visit, one at promises, and a third question checks both. Each piece of advice quotes the words it is about and names their page; when two pages disagree, it quotes both. If any quote is not on the page it names, the advice is dropped. The AI never decides that something is broken.

`src/ai/chatgpt-account.ts` signs in with [OpenAI's flow for open source tools](https://developers.openai.com/siwc/token-sharing-open-source), and `src/ai/chatgpt.ts` asks the question. Every question uses up part of the person's plan, so one check asks at most three (`MAX_QUESTIONS`), after a tiny one that shows whether the plan can still be used. A fourth is refused, nothing is tried again by itself, and the model comes from the families that fit a plan (`modelFamilies`), never the largest. To use another AI, write a function of the type `Ask` and pass it to `checkSite`.

## Comparing two versions

`webtrace diff` has three steps. `src/run.ts` puts them together.

1. **Learn** (`src/survey.ts`). Starting from the address you give, it follows the site's own links and explores up to `--pages` pages at computer and phone size. Pages past that are only opened, to find dead links. It lists the links, buttons and forms on each page (`src/items.ts`) and uses each one in a clean visit (`src/try-item.ts`). Menu and footer items repeat on every page, so they are used once but looked for everywhere.
2. **Repeat.** It opens the same pages and does the same things on the new version, then compares (`src/compare.ts`).
3. **Confirm** (`src/confirm.ts`). Each difference is tried again on both versions with more time. It only counts if the old version still works and the new one is still different.

## Deciding what "works" means

- A **link** works when it opens a page.
- A **button** works when something happens: the page changes, another page opens, or it tries to send a request. `src/page-changes.ts` first watches the page without touching it, so a clock or slideshow is not mistaken for a result.
  Some buttons work without changing the page, such as share, copy, print or play. `src/outside-results.ts` notices those. Sharing, copying and printing are noted but not carried out.
- Before Trace says a button **does nothing**, it tries again with more time and compares pictures of the screen (`src/screen-change.ts`), ignoring the parts that move by themselves. If it still can't tell, the button is listed with the things Trace skipped, which are never counted against the site.
- A button on a phone that marks itself as open (`aria-expanded`) must also **show something**. If the screen stays the same, even after a few more seconds, Trace says so.
- A **buy button** works when the page reacts. Trace stops the purchase and stays on the page (`src/try-buying.ts`), and reports the button only when the page then says nothing.
- A **form** works when filling it in and sending it produces a request or a message.
- A **page** works when it answers without an error, is not empty, throws no new script error and shows its images. When a page itself says that something could not be loaded, Trace reports it only if it also saw the request that failed.

Items are matched by name and the part of the page they are in. A link with a new name but the same destination counts as renamed, which is shown but does not fail.

## What it leaves alone

The output lists what was not tried:

- other sites, downloads, new tabs, and links with a query
- names like "Delete" or "Log out", and links that buy something
- forms with a password, card or file
- repeats of the same button on one page
- anything past the limits, or that there was no time for

## Network rules

Each site gets its own browser behind a small proxy (`src/outbound-proxy.ts`). It checks and pins every address, so redirects and page resources cannot reach private ones. The only local address it allows is the exact one you name (`src/network-policy.ts`). Requests other than GET and HEAD, WebSockets, downloads and popups are stopped in `src/browser.ts`.

## Tests

`npm test` has quick tests for the rules and a few runs of the whole tool. `tests/planted.test.ts` breaks the shop in known ways and checks that Trace names each problem and blames nothing else. The shop and its broken copies are in `tests/shop`. To add a breakage, add one entry to `tests/shop/breakages.ts`. `npm run score` takes a few minutes and can be split with `-- --part 1/2`.
