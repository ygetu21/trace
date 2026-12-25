#!/usr/bin/env node
import { writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { connectedEmail, signOut, startSignIn } from "./ai/chatgpt-account.ts";
import { askChatGPT } from "./ai/chatgpt.ts";
import { openInBrowser, startApp } from "./app/server.ts";
import { TraceError } from "./errors.ts";
import { checkSite, diffSites } from "./run.ts";
import { withProtocol } from "./site.ts";
import type { SurveyLimits } from "./survey.ts";
import { formatCheck, formatDiff, painter, plural } from "./terminal-report.ts";
import { formatWebReport } from "./web-report.ts";

// Exit codes are how CI tools decide pass or fail.
const PASSED = 0;
const PROBLEMS_FOUND = 1;
const COULD_NOT_CHECK = 2;

const DEFAULT_PAGES = 10;
const MAX_PAGES = 50;
const MAX_ATTEMPTS = 250;
const TIME_LIMIT_MINUTES = 10;
// How long a check goes on trying new things, so a heavy site still gets a result.
const CHECK_SECONDS = 60;

const usage = `Usage:
  webtrace                                Open Trace in your browser
  webtrace diff <before-url> <after-url>  Find what stopped working between two versions
  webtrace check <url>                    Check one site and print the result
  webtrace connect                        Connect your AI (ChatGPT for now) to also get advice
  webtrace disconnect                     Disconnect your AI

Either address can be on this computer, such as http://localhost:3000.

Options:
  --pages <number>  Pages to go through (default ${DEFAULT_PAGES}, at most ${MAX_PAGES})
  --ignore <name>   A link, button, form or page you changed on purpose. Can be repeated.
  --report <file>   Save a web page with before and after pictures (diff only)
  --json <file>     Save the full results
  -h, --help        Show this message

Exit codes: 0 passed, 1 something stopped working, 2 the check could not finish`;

// Colors only for a person at a terminal, not for log files or CI.
const paint = painter(Boolean(process.stdout.isTTY) && !process.env.NO_COLOR);

interface Options {
  limits: SurveyLimits;
  ignore: string[];
  reportPath?: string;
  jsonPath?: string;
  signal: AbortSignal;
}

async function runDiff(beforeUrl: string, afterUrl: string, options: Options): Promise<number> {
  const { limits, signal, ignore, reportPath, jsonPath } = options;
  const result = await diffSites(beforeUrl, afterUrl, {
    limits,
    signal,
    ignore,
    withPictures: Boolean(reportPath),
    onProgress: (message) => console.log(paint("dim", `${message} …`)),
  });
  console.log(`\n${formatDiff(result, paint)}`);
  if (reportPath) await save(reportPath, formatWebReport(result, new Date()));
  if (jsonPath) {
    const differences = result.differences.map(({ pictures: _, ...difference }) => difference);
    await save(jsonPath, JSON.stringify({ ...result, differences }, null, 2));
  }

  const broke = result.differences.filter((difference) => difference.verdict === "broke").length;
  if (broke) return finish("red", `✗ FAILED · ${plural(broke, "thing")} stopped working`, PROBLEMS_FOUND);
  return finish("green", "✓ PASSED · nothing stopped working", PASSED);
}

async function runCheck(url: string, { limits, signal, jsonPath }: Options): Promise<number> {
  const ask = (await connectedEmail()) ? askChatGPT(signal) : undefined;
  console.log(paint("dim", `Trying ${url} …`));
  if (!ask) console.log(paint("dim", "For advice too, run: webtrace connect"));
  const result = await checkSite(url, { limits: { ...limits, seconds: CHECK_SECONDS }, signal, ask });
  console.log(`\n${formatCheck(result, paint)}`);
  if (jsonPath) await save(jsonPath, JSON.stringify(result, null, 2));

  const problems = result.findings.filter((finding) => finding.kind === "broken").length;
  if (problems) return finish("red", `✗ FAILED · ${plural(problems, "problem")}`, PROBLEMS_FOUND);
  return finish("green", "✓ PASSED · no problems found", PASSED);
}

async function connect(): Promise<number> {
  const { address, done } = await startSignIn();
  console.log(`Sign in to ChatGPT in your browser. If it did not open, go to:\n${address}`);
  openInBrowser(address);
  await done;
  console.log(`Connected ${await connectedEmail()}. Advice uses your ChatGPT plan.`);
  return PASSED;
}

async function disconnect(): Promise<number> {
  await signOut();
  console.log("Signed out of ChatGPT.");
  return PASSED;
}

function finish(color: "red" | "green", message: string, exitCode: number): number {
  console.log(paint(["bold", color], `\n${message}`));
  return exitCode;
}

async function save(path: string, content: string): Promise<void> {
  await writeFile(path, content);
  console.log(paint("dim", `Saved ${path}`));
}

function readArguments() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      pages: { type: "string", default: String(DEFAULT_PAGES) },
      ignore: { type: "string", multiple: true, default: [] },
      report: { type: "string" },
      json: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  const pages = Number(values.pages);
  if (!Number.isInteger(pages) || pages < 1 || pages > MAX_PAGES) {
    throw new TraceError(`--pages takes a whole number from 1 to ${MAX_PAGES}.`);
  }
  return { ...values, pages, positionals };
}

async function main(): Promise<number> {
  let given;
  try {
    given = readArguments();
  } catch (error) {
    console.error(`${(error as Error).message}\n\n${usage}`);
    return COULD_NOT_CHECK;
  }
  if (given.help) {
    console.log(usage);
    return PASSED;
  }

  const [command, ...addresses] = given.positionals;
  const urls = addresses.map(withProtocol);
  if (!command) {
    await startApp();
    return PASSED;
  }
  const stop = new AbortController();
  process.once("SIGINT", () => stop.abort());
  const timeLimit = AbortSignal.timeout(TIME_LIMIT_MINUTES * 60_000);
  const options: Options = {
    limits: { pages: given.pages, attempts: MAX_ATTEMPTS },
    ignore: given.ignore,
    reportPath: given.report,
    jsonPath: given.json,
    signal: AbortSignal.any([stop.signal, timeLimit]),
  };

  try {
    if (command === "connect") return await connect();
    if (command === "disconnect") return await disconnect();
    if (command === "diff" && urls.length === 2) return await runDiff(urls[0]!, urls[1]!, options);
    if (command === "check" && urls.length === 1) return await runCheck(urls[0]!, options);
    console.error(usage);
  } catch (error) {
    if (stop.signal.aborted) console.error("Stopped before it finished.");
    else if (timeLimit.aborted) console.error(`Stopped after ${TIME_LIMIT_MINUTES} minutes. Try fewer --pages.`);
    else if (error instanceof TraceError) console.error(error.message);
    else console.error("Trace failed unexpectedly:", error);
  }
  return COULD_NOT_CHECK;
}

process.exitCode = await main();
