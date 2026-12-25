# Trace

Trace uses your site like a visitor would, then tells you what to fix.

Run `webtrace` and it opens in your browser. Connect your AI, paste your site's address and press Check. Trace goes through your pages in a real browser, at computer and phone size, and shows you:

- **Not working:** dead pages, script errors, missing pictures, pages that say something could not be loaded.
- **Worth a look:** buttons and forms that seem to do nothing, and advice from your own AI, such as two pages that promise different things.
- **Small things:** a page title, a description, labels for form fields, and a few more.

Problems with pages, buttons and forms are tried twice before they are listed. Each piece of advice quotes the words it is about, and Trace drops it when those words are not on the page. **Copy for your AI** turns the list into text you can paste into a coding assistant.

## Setup

You need Node 22.13 or newer and Google Chrome.

```sh
git clone https://github.com/ygetu21/trace.git
cd trace
npm install
npm run build
npm install -g .
```

No Chrome? Run `npx playwright install chromium` and set `TRACE_BROWSER_CHANNEL=chromium`.

## Advice from your AI

For now, Trace works with ChatGPT. Other AIs are not supported yet.

Press **Continue with ChatGPT** in Trace, or run `webtrace connect`. You sign in at OpenAI, and Trace uses your own Plus or Pro plan. There is no key to copy, and Trace never sees your password or your conversations.

A check uses part of your plan's limit: one tiny question to see if it is ready, two reviews, and one question that checks them. Trace never asks more than that in one check. The result shows the model and the tokens they used. Trace asks nothing when no check is running.

What this sends to OpenAI: the text and pictures of the page you check, the text of up to 15 pages and PDFs it links to, and the titles of other sites it links to. The screen needs a connected AI. In the terminal, `webtrace check` also works without it: then nothing goes to OpenAI, and you get everything except the advice.

Your sign-in is saved in `~/.config/trace/chatgpt.json`, which only your user can read. **Disconnect** or `webtrace disconnect` signs you out and deletes the access.

## Commands

- `webtrace` opens Trace in your browser.
- `webtrace diff <before-url> <after-url>` finds what stopped working between two versions.
- `webtrace check <url>` checks one site and prints the result.
- `webtrace connect` and `webtrace disconnect` connect and disconnect your AI.

Either address can be on your own computer. Useful options:

- `--pages 20` goes through more pages (10 by default).
- `--ignore "Contact"` skips something you changed on purpose.
- `--report report.html` saves a page with before and after pictures.
- `--json results.json` saves everything.

It exits with `0` when nothing broke, `1` when something did, and `2` when it could not finish, so it also works in a script or CI.

## What it can't tell

- It does not sign in to your site, and it leaves forms with passwords, cards or files alone.
- A wrong price or a cart that counts twice looks fine to it.
- Advice comes from an AI. The quotes are checked, the opinion is yours to judge.
- A check takes a few minutes. On a heavy site Trace stops trying new things after a while and says how much it left out.
- Text inside closed sections, such as answers in a list of questions, is not read yet.

## Safety

- Requests that would change something are stopped inside the browser. While a form is tried, every request is.
- Trace presses buy buttons to see whether your site reacts, but the request that starts the purchase is stopped.
- It can only reach public addresses, plus the one local site you name.
- A plain link can still do something on a badly built site, so only run it on sites you're allowed to test.

[How it works](docs/how-it-works.md) has the details.

## License

MIT. See [LICENSE](LICENSE).
