import type { OpenSite, Visit } from "./browser.ts";
import {
  compareEffects,
  compareItems,
  comparePages,
  type Change,
  type Difference,
} from "./compare.ts";
import { matchItems, type Item } from "./items.ts";
import { markElement, takePicture } from "./pictures.ts";
import { findAgain, withPage, type LoadedPage } from "./survey.ts";
import { tryItem } from "./try-item.ts";

export interface Pictures {
  before: Buffer;
  after: Buffer;
}

export type ConfirmedDifference = Difference & { pictures?: Pictures };

// Tries a difference again on both versions. Pages load slowly and content comes and goes, so it
// only counts when the old version still works and the new one is still different. Returns null
// when it does not hold up.
export async function confirmDifference(
  before: OpenSite,
  after: OpenSite,
  suspect: Difference,
  withPictures: boolean,
): Promise<ConfirmedDifference | null> {
  const lookAt = <Result>(open: OpenSite, use: (loaded: LoadedPage, visit: Visit) => Promise<Result>) =>
    withPage(
      open,
      suspect.path,
      suspect.viewport,
      async (loaded, visit) => {
        const result = await use(loaded, visit);
        return { result, picture: withPictures ? await takePicture(visit) : undefined };
      },
      "long",
    );

  let change: Change | null;
  let pictures: (Buffer | undefined)[];

  if (suspect.about === "attempt") {
    const item = suspect.item!;
    const use = async (open: OpenSite) =>
      lookAt(open, async ({ found }, visit) => {
        const index = findAgain(item, found.items);
        if (index === null) return null;
        if (withPictures) await markElement(await found.elementOf(index));
        return tryItem(visit, open.site, found, index);
      });
    const [was, now] = [await use(before), await use(after)];
    if (!was.result || !now.result) return null;
    const { path, viewport } = suspect;
    change = compareEffects({ path, viewport, item, effect: was.result }, now.result);
    pictures = [was.picture, now.picture];
  } else {
    const use = (open: OpenSite) =>
      lookAt(open, async (loaded) => {
        const index = suspect.item ? findAgain(suspect.item, loaded.found.items) : null;
        if (withPictures && index !== null) await markElement(await loaded.found.elementOf(index));
        return loaded;
      });
    const [was, now] = [await use(before), await use(after)];
    change =
      suspect.about === "page"
        ? comparePages(was.result.record, now.result.record)
        : compareOneItem(suspect.item!, was.result.found.items, now.result.found.items);
    pictures = [was.picture, now.picture];
  }

  if (!change) return null;
  const [beforePicture, afterPicture] = pictures;
  return {
    ...suspect,
    ...change,
    ...(beforePicture && afterPicture && { pictures: { before: beforePicture, after: afterPicture } }),
  };
}

// Compares whole pages again, because an item can only be called missing next to the others.
function compareOneItem(item: Item, before: Item[], after: Item[]): Change | null {
  const index = findAgain(item, before);
  if (index === null) return null;
  const match = matchItems(before, after)[index] ?? null;
  return compareItems(before[index]!, match === null ? null : after[match]!);
}
