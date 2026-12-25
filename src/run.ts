import { addPictures, adviseOn, openMissingPage, type Finding } from "./advice.ts";
import { reviewPage, type Ask, type Review } from "./ai/think.ts";
import { openSite, type OpenSite } from "./browser.ts";
import { compareSurveys, groupByPlace, type Comparison } from "./compare.ts";
import { confirmDifference, type ConfirmedDifference } from "./confirm.ts";
import { TraceError } from "./errors.ts";
import { nameKey } from "./items.ts";
import { readLinkedPages } from "./linked-pages.ts";
import { lookAtPage } from "./look.ts";
import { pathIn } from "./site.ts";
import { confirmProblems, repeatSurvey, surveySite, type Survey, type SurveyLimits } from "./survey.ts";

export interface DiffResult {
  before: Survey;
  after: Survey;
  differences: ConfirmedDifference[];
  fixed: string[];
  stillWorking: number;
  // Looked different once, but not when tried again.
  notConfirmed: number;
}

export interface DiffOptions {
  limits: SurveyLimits;
  signal: AbortSignal;
  // Names of links, buttons and forms that were changed on purpose.
  ignore?: string[];
  withPictures?: boolean;
  onProgress?: (message: string) => void;
}

export interface CheckResult {
  survey: Survey;
  findings: Finding[];
  // Advice from the person's own AI, when one is connected.
  review?: Review;
  // Why there is no advice, although an AI is connected.
  noReview?: string;
}

export interface CheckOptions extends Omit<DiffOptions, "ignore"> {
  ask?: Ask;
}

export async function checkSite(
  address: string,
  { limits, signal, withPictures = false, onProgress = () => {}, ask }: CheckOptions,
): Promise<CheckResult> {
  onProgress("Opening your site");
  const site = await openSite(address, signal);
  try {
    const advising = ask && giveAdvice(site, ask);
    const firstLook = await surveySite(site, limits, onProgress);
    onProgress("Looking again at what did not work");
    const [survey, missingPages] = await Promise.all([
      confirmProblems(site, firstLook, limits.seconds),
      openMissingPage(site),
    ]);
    const findings = adviseOn(survey, missingPages);
    if (withPictures) {
      onProgress("Taking pictures");
      await addPictures(site, findings);
    }
    if (advising) onProgress("Waiting for the advice");
    return { survey, findings, ...(await advising) };
  } finally {
    await site.close();
  }
}

// A problem with the AI never stops the rest of the check.
async function giveAdvice(site: OpenSite, ask: Ask): Promise<Pick<CheckResult, "review" | "noReview">> {
  try {
    const look = await lookAtPage(site, pathIn(site.site, site.startUrl)!);
    return { review: await reviewPage(look, await readLinkedPages(site, look), ask) };
  } catch (error) {
    if (error instanceof TraceError) return { noReview: error.message };
    return { noReview: `Something went wrong while writing the advice: ${(error as Error).message.split("\n")[0]}` };
  }
}

export async function diffSites(
  beforeAddress: string,
  afterAddress: string,
  options: DiffOptions,
): Promise<DiffResult> {
  const { limits, signal, onProgress = () => {} } = options;
  const sites: OpenSite[] = [];
  try {
    const before = await openSite(beforeAddress, signal);
    sites.push(before);
    const after = await openSite(afterAddress, signal);
    sites.push(after);

    onProgress(`Learning what works on ${before.startUrl}`);
    const oldSurvey = await surveySite(before, limits);
    return await compareWith(before, oldSurvey, after, options);
  } finally {
    await Promise.all(sites.map((site) => site.close()));
  }
}

// Does everything in `oldSurvey` again on the new version, and tries each difference once more.
export async function compareWith(
  before: OpenSite,
  oldSurvey: Survey,
  after: OpenSite,
  { ignore = [], withPictures = false, onProgress = () => {} }: DiffOptions,
): Promise<DiffResult> {
  onProgress(`Trying the same ${oldSurvey.attempts.length} things on ${after.startUrl}`);
  const newSurvey = await repeatSurvey(after, oldSurvey);

  const comparison = withoutIgnored(compareSurveys(oldSurvey, newSurvey), ignore);
  const { differences: suspects } = comparison;
  if (suspects.length) onProgress(`Trying ${suspects.length} difference${suspects.length === 1 ? "" : "s"} again`);
  const confirmed: ConfirmedDifference[] = [];
  for (const suspect of suspects) {
    const difference = await confirmDifference(before, after, suspect, withPictures);
    if (difference) confirmed.push(difference);
  }
  return {
    before: oldSurvey,
    after: newSurvey,
    differences: groupByPlace(confirmed),
    fixed: comparison.fixed,
    stillWorking: comparison.stillWorking,
    notConfirmed: suspects.length - confirmed.length,
  };
}

function withoutIgnored(comparison: Comparison, ignore: string[]): Comparison {
  const ignored = ignore.map(nameKey);
  const differences = comparison.differences.filter(
    ({ item, path }) => !ignored.includes(nameKey(item ? item.name : path)),
  );
  return { ...comparison, differences };
}
