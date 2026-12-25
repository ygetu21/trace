import type { ConfirmedDifference } from "./confirm.ts";
import type { DiffResult } from "./run.ts";
import { plural, whereSeen } from "./terminal-report.ts";

// One file with everything in it, so it can be opened from disk or attached to a pull request.
export function formatWebReport(result: DiffResult, date: Date): string {
  const broke = result.differences.filter((it) => it.verdict === "broke");
  const changed = result.differences.filter((it) => it.verdict === "changed");
  const headline = broke.length ? `${plural(broke.length, "thing")} stopped working` : "Nothing stopped working";

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<title>${headline}</title>
<style>${styles}</style>
</head>
<body>
<main>
<h1>${headline}</h1>
<p class="muted">${escapeHtml(result.before.address)} → ${escapeHtml(result.after.address)}<br>
${date.toLocaleString("en-US", { dateStyle: "long", timeStyle: "short" })} · ${plural(result.stillWorking, "thing")} still working</p>
${section("Stopped working", broke)}
${section("Changed", changed)}
</main>
</body>
</html>
`;
}

function section(title: string, differences: ConfirmedDifference[]): string {
  if (!differences.length) return "";
  return `<h2>${title}</h2>\n${differences.map(card).join("\n")}`;
}

function card(difference: ConfirmedDifference): string {
  const { subject, was, now, pictures, viewport } = difference;
  const where = whereSeen(difference);
  return `<article>
<h3>${escapeHtml(subject)}</h3>
${where && `<p class="muted">${escapeHtml(where)}</p>`}
<div class="versions ${viewport}">
${version("Before", was, pictures?.before)}
${version("Now", now, pictures?.after)}
</div>
</article>`;
}

function version(label: string, text: string, picture: Buffer | undefined): string {
  const image = picture ? `<img src="data:image/jpeg;base64,${picture.toString("base64")}" alt="${label}">` : "";
  return `<figure><figcaption><b>${label}</b> ${escapeHtml(text)}</figcaption>${image}</figure>`;
}

// Names and errors come from the visited site, so they are never trusted as HTML.
export function escapeHtml(text: string): string {
  const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  return text.replace(/[&<>"']/g, (character) => entities[character]!);
}

const styles = `
:root { color-scheme: light dark; }
body { margin: 0; font: 15px/1.5 system-ui, sans-serif; }
main { max-width: 1040px; margin: 0 auto; padding: 40px 20px 80px; }
h1 { margin: 0 0 8px; font-size: 26px; }
h2 { margin: 40px 0 0; font-size: 18px; }
h3 { margin: 0; font-size: 15px; overflow-wrap: anywhere; }
p { margin: 0; }
.muted { opacity: 0.65; overflow-wrap: anywhere; }
article { padding: 20px 0; border-bottom: 1px solid color-mix(in srgb, currentColor 18%, transparent); }
.versions { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; margin-top: 12px; }
.versions.phone { max-width: 620px; }
figure { margin: 0; min-width: 0; }
figcaption { margin-bottom: 8px; overflow-wrap: anywhere; }
img { display: block; width: 100%; border: 1px solid color-mix(in srgb, currentColor 18%, transparent); border-radius: 6px; }
@media (max-width: 640px) { .versions { grid-template-columns: 1fr; } }
`;
