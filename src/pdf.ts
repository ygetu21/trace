import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

// A résumé, menu or price list has a few pages. More would only make the review slower.
const MAX_PAGES = 10;

export async function readPdf(data: Uint8Array): Promise<string> {
  // Only the text is needed, so nothing is drawn and no fonts are loaded.
  const task = getDocument({ data, disableFontFace: true, useSystemFonts: false, verbosity: 0 });
  try {
    const pdf = await task.promise;
    const pages: string[] = [];
    for (let number = 1; number <= Math.min(pdf.numPages, MAX_PAGES); number += 1) {
      const { items } = await (await pdf.getPage(number)).getTextContent();
      pages.push(items.map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : "") : "")).join(""));
    }
    if (pdf.numPages > MAX_PAGES) pages.push(`(The file goes on. Trace read ${MAX_PAGES} of ${pdf.numPages} pages.)`);
    return pages.join("\n").trim();
  } finally {
    await task.destroy();
  }
}
