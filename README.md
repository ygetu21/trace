# Trace

Trace tests your website like a real user.

It opens your pages in a real browser, at computer and phone size, and tries the links, buttons and forms. Then it shows you what it found:

- **Not working:** dead pages, script errors, missing pictures
- **Worth a look:** buttons that do nothing, or two pages that say different things
- **Small things:** a missing page title, form fields without a label
- **Works well:** what to keep

Each problem comes with a suggested fix. **Copy for your AI** gives you the whole list as text for a coding assistant.

## Get started

You need [Node](https://nodejs.org) 22.13 or newer, Google Chrome, and a ChatGPT Plus or Pro plan.

```sh
git clone https://github.com/ygetu21/trace.git
cd trace
npm install
npm install -g .
webtrace
```

Trace opens in your browser.

1. Press **Continue with ChatGPT** and sign in.
2. Paste your site's address and press **Check**.
3. Wait a few minutes for the result.

Next time, just run `webtrace`. Only check sites you're allowed to test.

## Your AI

ChatGPT is the only AI that works with Trace right now. It writes the advice, using your own plan. One check asks it four questions at most, and the first one only tests the connection.

OpenAI gets the text and pictures of the page you check, the text of up to 15 pages it links to, and the titles of other sites it links to. Your sign-in stays on your computer, and **Disconnect** removes it.

No ChatGPT plan? `webtrace check mysite.com` runs in the terminal without AI. You get everything except the advice.

## Compare two versions

Changed your site? See what stopped working:

```sh
webtrace diff https://mysite.com http://localhost:3000
```

Run `webtrace --help` for more options.

## Good to know

- Trace doesn't send your forms or buy anything. It stops those requests in the browser.
- It doesn't sign in to your site, and it skips forms that ask for a password, card or file.
- On a big site it can run out of time. The result says what it skipped.
- The advice comes from an AI, so check it before you change anything.

[How it works](docs/how-it-works.md) explains the rest.

## License

[MIT](LICENSE)
