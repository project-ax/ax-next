/**
 * A directory listing's "Set it up" hands the listing to its page (`…/connectors/directory/set-up`) here (S6b-3c).
 *
 * In memory only, one listing at a time. Listing text is written by strangers, so it never goes into the address,
 * `history.state` or any storage the browser keeps: a reload or a pasted link finds nothing here, and the page says
 * so, with the way back to the directory. Reading doesn't clear it, so the page keeps its listing across re-renders
 * and Back / Forward; the next "Set it up" replaces it. It holds only the public listing, never anything typed.
 */
import type { DirectoryEntry } from './connector-directory';

let held: DirectoryEntry | null = null;

export function holdListing(entry: DirectoryEntry): void {
  held = entry;
}

export function heldListing(): DirectoryEntry | null {
  return held;
}

export function forgetListing(): void {
  held = null;
}
