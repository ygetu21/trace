import { styleText } from "node:util";
import { notChecked } from "./advice.ts";
import type { Review } from "./ai/think.ts";
import type { ConfirmedDifference } from "./confirm.ts";
import type { CheckResult, DiffResult } from "./run.ts";
import type { Survey } from "./survey.ts";
import { works } from "./try-item.ts";

type Style = Parameters<typeof styleText>[0];
export type Paint = (style: Style, text: string) => string;

// Colors are left out entirely when the output goes to a file or CI log.
export function painter(color: boolean): Paint {
  return (style, text) => (color ? styleText(style, text, { validateStream: false }) : text);
}

export function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

export function whereSeen({ about, places, viewports }: ConfirmedDifference): string {
  const parts: string[] = [];
  if (about !== "page") parts.push(places.length === 1 ? `on ${places[0]}` : `on ${plural(places.length, "page")}`);
  if (about !== "page" && viewports.length === 1) parts.push(viewports[0] === "phone" ? "phones only" : "computers only");
  return parts.join(", ");
}

export function formatDiff(result: DiffResult, paint: Paint): string {
  const lines: string[] = [];
  const section = (title: string, style: Style, icon: string, differences: ConfirmedDifference[]) => {
    if (!differences.length) return;
    lines.push(paint(["bold", style as "red"], `${title} (${differences.length})`));
    for (const difference of differences) {
      const where = whereSeen(difference);
      lines.push(`  ${paint(style, icon)} ${difference.subject}${where && paint("dim", `  ${where}`)}`);
      lines.push(paint("dim", `      before: ${difference.was}`));
      lines.push(paint("dim", `      now:    ${difference.now}`));
    }
    lines.push("");
  };
  const { differences, fixed } = result;
  section("Stopped working", "red", "✗", differences.filter((it) => it.verdict === "broke"));
  section("Changed", "yellow", "~", differences.filter((it) => it.verdict === "changed"));
  if (fixed.length) {
    lines.push(paint(["bold", "green"], `Works now (${fixed.length})`));
    lines.push(...fixed.map((subject) => `  ${paint("green", "✓")} ${subject}`), "");
  }

  lines.push(`${plural(result.stillWorking, "thing")} still work${result.stillWorking === 1 ? "s" : ""}`);
  lines.push(...coverageLines(result.before).map((line) => paint("dim", line)));
  if (result.notConfirmed) {
    lines.push(paint("dim", `${plural(result.notConfirmed, "difference")} went away when tried again`));
  }
  return lines.join("\n");
}

const findingSections = [
  { kind: "broken", title: "Not working", style: "red", icon: "✗" },
  { kind: "look", title: "Take a look", style: "yellow", icon: "?" },
  { kind: "missing", title: "Missing", style: "cyan", icon: "+" },
] as const;

export function formatCheck({ survey, findings, review, noReview }: CheckResult, paint: Paint): string {
  const lines: string[] = [];
  for (const { kind, title, style, icon } of findingSections) {
    const inSection = findings.filter((finding) => finding.kind === kind);
    if (!inSection.length) continue;
    lines.push(paint(["bold", style], `${title} (${inSection.length})`));
    for (const finding of inSection) {
      lines.push(`  ${paint(style, icon)} ${finding.title}`, paint("dim", `      ${finding.fix}`));
    }
    lines.push("");
  }
  if (review) lines.push(...formatReview(review, paint));
  if (noReview) lines.push(paint("yellow", `No advice this time. ${noReview}`), "");
  const working = survey.attempts.filter((attempt) => works(attempt.effect) && !attempt.effect.problem);
  lines.push(`${plural(working.length, "thing")} responded`);
  lines.push(...coverageLines(survey).map((line) => paint("dim", line)));
  lines.push(...notChecked(survey).map((text) => paint("dim", `Could not check: ${text}`)));
  return lines.join("\n");
}

function formatReview({ strengths, advice, cost }: Review, paint: Paint): string[] {
  const lines: string[] = [];
  if (advice.length) lines.push(paint(["bold", "yellow"], `Worth improving (${advice.length})`));
  for (const { title, why, fix, quotes } of advice) {
    lines.push(`  ${paint("yellow", "!")} ${clean(title)}`, `      ${clean(why)}`, `      Fix: ${clean(fix)}`);
    lines.push(...quotes.map(({ page, words }) => paint("dim", `      ${clean(page)}: “${clean(words)}”`)));
  }
  if (advice.length) lines.push("");
  if (strengths.length) lines.push(paint(["bold", "green"], "Works well"));
  lines.push(...strengths.map((strength) => `  ${paint("green", "✓")} ${clean(strength)}`), "");
  if (cost) lines.push(paint("dim", `ChatGPT answered one question (${cost})`), "");
  return lines;
}

// Advice quotes the site, and control characters could change what the terminal shows.
function clean(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}]+/gu, " ").trim();
}

// What was not looked at matters as much as what was, so it is always listed.
export function coverageLines({ pages, attempts, leftAlone }: Survey): string[] {
  const explored = pages.filter((page) => page.items).length;
  const lines = [`Tried ${attempts.length} on ${plural(explored, "page")}, opened ${plural(pages.length - explored, "more page")}`];
  const skipped = Object.entries(leftAlone).map(([reason, count]) => `${count} ${reason}`);
  if (skipped.length) lines.push(`Not tried: ${skipped.join(" · ")}`);
  return lines;
}
