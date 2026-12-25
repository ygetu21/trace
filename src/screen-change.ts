import type { Page } from "playwright";

export type ScreenChange = "changed" | "same" | "keeps moving";

// Says whether the screen changed between `before` and `after`. The two `before` pictures were taken
// while nobody touched the page, so the places where they differ move by themselves and are ignored.
export async function screenChange(page: Page, before: [Buffer, Buffer], after: Buffer): Promise<ScreenChange> {
  if (before[0].equals(before[1]) && before[1].equals(after)) return "same";
  const pictures = [...before, after].map((picture) => picture.toString("base64"));
  return page.evaluate(comparePictures, pictures);
}

// Runs in the browser, which can already read pictures.
async function comparePictures(pictures: string[]): Promise<ScreenChange> {
  // Pictures are compared in squares. A moving part often nudges what is next to it, so the squares
  // around it are ignored too.
  const SQUARE = 40;
  const read = async (picture: string) => {
    const bytes = Uint8Array.from(atob(picture), (letter) => letter.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    const canvas = new OffscreenCanvas(image.width, image.height).getContext("2d")!;
    canvas.drawImage(image, 0, 0);
    return canvas.getImageData(0, 0, image.width, image.height);
  };
  const [first, second, after] = (await Promise.all(pictures.map(read))) as [ImageData, ImageData, ImageData];
  const columns = Math.ceil(first.width / SQUARE);
  const rows = Math.ceil(first.height / SQUARE);

  const squaresThatDiffer = (one: ImageData, other: ImageData) => {
    const onePixels = new Uint32Array(one.data.buffer);
    const otherPixels = new Uint32Array(other.data.buffer);
    const squares = new Set<number>();
    onePixels.forEach((pixel, index) => {
      if (pixel === otherPixels[index]) return;
      const column = Math.floor((index % one.width) / SQUARE);
      const row = Math.floor(index / one.width / SQUARE);
      squares.add(row * columns + column);
    });
    return squares;
  };

  const moving = new Set<number>();
  for (const square of squaresThatDiffer(first, second)) {
    const column = square % columns;
    const row = Math.floor(square / columns);
    for (let y = Math.max(0, row - 1); y <= Math.min(rows - 1, row + 1); y += 1) {
      for (let x = Math.max(0, column - 1); x <= Math.min(columns - 1, column + 1); x += 1) moving.add(y * columns + x);
    }
  }
  if (moving.size > (columns * rows) / 2) return "keeps moving";
  return [...squaresThatDiffer(second, after)].some((square) => !moving.has(square)) ? "changed" : "same";
}
