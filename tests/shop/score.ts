import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { openSite } from "../../src/browser.ts";
import { compareWith, type DiffResult } from "../../src/run.ts";
import { surveySite } from "../../src/survey.ts";
import { breakages, harmlessChanges, type Version } from "./breakages.ts";
import { shop } from "./pages.ts";
import { serveShop } from "./server.ts";

export interface Score {
  name: string;
  isHarmless: boolean;
  hasFailed: boolean;
  result: DiffResult;
  writes: string[];
}

const RUNS_AT_ONCE = 3;

// Compares the working shop with every version of it, like `webtrace diff` does. The working shop
// is only learned once. `part` of `parts` splits the work between processes.
export async function scoreTrace(part = 1, parts = 1): Promise<Score[]> {
  const versions = [
    ...breakages.map((version) => ({ ...version, isHarmless: false })),
    ...harmlessChanges.map((version) => ({ ...version, isHarmless: true })),
  ].filter((_, index) => index % parts === part - 1);

  const options = { limits: { pages: 10, attempts: 250 }, signal: AbortSignal.timeout(600_000) };
  const workingShop = await serveShop(shop);
  const before = await openSite(workingShop.url, options.signal);
  const scores: Score[] = [];

  async function score({ name, pages, isHarmless }: Version & { isHarmless: boolean }) {
    const server = await serveShop(pages);
    const after = await openSite(server.url, options.signal);
    try {
      const result = await compareWith(before, survey, after, options);
      const hasFailed = result.differences.some((difference) => difference.verdict === "broke");
      scores.push({ name, isHarmless, hasFailed, result, writes: server.writes });
    } finally {
      await after.close();
      await server.close();
    }
  }

  const survey = await surveySite(before, options.limits);
  try {
    const worker = async () => {
      for (let next = versions.shift(); next; next = versions.shift()) await score(next);
    };
    await Promise.all(Array.from({ length: RUNS_AT_ONCE }, worker));
  } finally {
    await before.close();
    await workingShop.close();
  }
  return scores;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { part: { type: "string", default: "1/1" } } });
  const [part, parts] = values.part.split("/").map(Number);
  const scores = await scoreTrace(part, parts);
  for (const { name, isHarmless, hasFailed, result } of scores) {
    const found = result.differences.map(({ subject, now }) => `${subject}: ${now}`).join(" | ");
    console.log(`${hasFailed === isHarmless ? "MISS" : "ok  "}  ${name}${found && `  →  ${found}`}`);
  }
  const planted = scores.filter((score) => !score.isHarmless);
  const harmless = scores.filter((score) => score.isHarmless);
  console.log(`\nNoticed ${planted.filter((score) => score.hasFailed).length} of ${planted.length} breakages`);
  console.log(`False alarms: ${harmless.filter((score) => score.hasFailed).length} of ${harmless.length} harmless changes`);
}
