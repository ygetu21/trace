import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import http from "node:http";
import { fileURLToPath } from "node:url";
import { connectedEmail, signOut, startSignIn, type SignIn } from "../ai/chatgpt-account.ts";
import { askChatGPT, makeSureChatGPTAnswers } from "../ai/chatgpt.ts";
import { TraceError } from "../errors.ts";
import { notChecked } from "../advice.ts";
import { checkSite } from "../run.ts";
import { coverageLines } from "../terminal-report.ts";
import { works } from "../try-item.ts";

const PORT = 4400;
const ADDRESS = `http://127.0.0.1:${PORT}`;
const LIMITS = { pages: 8, attempts: 200, seconds: 60 };
const TIME_LIMIT_MS = 8 * 60_000;
// The build only copies code, so the page is read from the source folder.
const pageFile = fileURLToPath(new URL("../../../src/app/index.html", import.meta.url));

const pageHeaders = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "content-security-policy":
    "default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

let isChecking = false;

// The screen of Trace. It runs on the person's own computer and nothing else can reach it.
export async function startApp(): Promise<void> {
  const server = http.createServer((request, response) => {
    answer(request, response).catch((error) => {
      console.error("Trace failed unexpectedly:", error);
      response.destroy();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", (error: NodeJS.ErrnoException) =>
      reject(error.code === "EADDRINUSE" ? new TraceError(`Trace is already open at ${ADDRESS}`) : error),
    );
    server.listen(PORT, "127.0.0.1", resolve);
  });
  console.log(`Trace is open at ${ADDRESS}\nPress Ctrl+C to stop it.`);
  openInBrowser(ADDRESS);
}

async function answer(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
  // Trace can visit sites on this computer, so other websites must not be able to use it. The host
  // check stops a website that points its own name here, the origin check stops the rest.
  const { host, origin } = request.headers;
  if (`http://${host}` !== ADDRESS || (origin && origin !== ADDRESS)) return void response.writeHead(403).end();

  const url = new URL(request.url!, ADDRESS);
  const route = `${request.method} ${url.pathname}`;
  if (route === "GET /") return void response.writeHead(200, pageHeaders).end(await readFile(pageFile));
  if (route === "GET /ai") return sendJson(response, { email: await connectedEmail() });
  if (!origin) return void response.writeHead(404).end();
  if (route === "POST /ai/connect") return streamSignIn(response);
  if (route === "POST /ai/disconnect") {
    await signOut();
    return sendJson(response, { email: null });
  }
  if (route !== "POST /check") return void response.writeHead(404).end();
  if (isChecking) return void response.writeHead(409).end();
  await streamCheck(url.searchParams.get("address") ?? "", response);
}

function sendJson(response: http.ServerResponse, message: object): void {
  response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(message));
}

// Only the newest sign-in counts, so pressing the button again starts over.
let signIn: SignIn | undefined;

// Sends the address to sign in at, then the result.
async function streamSignIn(response: http.ServerResponse): Promise<void> {
  const tell = (message: object) => response.write(`${JSON.stringify(message)}\n`);
  response.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store" });
  try {
    signIn?.cancel();
    signIn = await startSignIn();
    openInBrowser(signIn.address);
    tell({ signInAt: signIn.address });
    await signIn.done;
    tell({ connected: await connectedEmail() });
  } catch (error) {
    if (!(error instanceof TraceError)) console.error("The ChatGPT sign-in failed:", error);
    tell({ aiProblem: error instanceof TraceError ? error.message : "ChatGPT could not be reached. Try again later." });
  } finally {
    response.end();
  }
}

// Sends one JSON message per line: progress while it runs, then the result.
async function streamCheck(address: string, response: http.ServerResponse): Promise<void> {
  const tell = (message: object) => response.write(`${JSON.stringify(message)}\n`);
  const leave = new AbortController();
  response.once("close", () => leave.abort());
  const timeLimit = AbortSignal.timeout(TIME_LIMIT_MS);

  isChecking = true;
  response.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store" });
  try {
    const signal = AbortSignal.any([leave.signal, timeLimit]);
    tell({ progress: "Asking ChatGPT if it is ready" });
    await makeSureChatGPTAnswers(signal);
    const { survey, findings, review, noReview } = await checkSite(withProtocol(address), {
      limits: LIMITS,
      signal,
      ask: askChatGPT(signal),
      withPictures: true,
      onProgress: (progress) => tell({ progress }),
    });
    const working = survey.attempts.filter((attempt) => works(attempt.effect) && !attempt.effect.problem).length;
    tell({ result: { address: survey.address, findings, review, noReview, notChecked: notChecked(survey), working, coverage: coverageLines(survey) } });
  } catch (error) {
    if (leave.signal.aborted) return;
    if (timeLimit.aborted) tell({ problem: "Your site took too long, so Trace stopped after 8 minutes." });
    else if (error instanceof TraceError) tell({ problem: error.message });
    else {
      console.error("Trace failed unexpectedly:", error);
      tell({ problem: "Something went wrong inside Trace. The terminal has the details." });
    }
  } finally {
    isChecking = false;
    response.end();
  }
}

// People type "mysite.com" or "localhost:3000".
export function withProtocol(address: string): string {
  const text = address.trim();
  if (/^[a-z]+:\/\//i.test(text)) return text;
  return /^(localhost|127\.0\.0\.1)([:/]|$)/i.test(text) ? `http://${text}` : `https://${text}`;
}

export function openInBrowser(address: string): void {
  const commands: Partial<Record<NodeJS.Platform, [string, string[]]>> = {
    darwin: ["open", [address]],
    win32: ["rundll32", ["url.dll,FileProtocolHandler", address]],
    linux: ["xdg-open", [address]],
  };
  const command = commands[process.platform];
  // The address is printed too, so it is fine when this does not work.
  if (command) spawn(...command, { stdio: "ignore", detached: true }).on("error", () => {}).unref();
}
