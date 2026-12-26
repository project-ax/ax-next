/**
 * Write words to the clipboard, as plain text.
 *
 * Call it synchronously from the press, with no `await` before it. Safari takes a write only during the gesture, so for
 * words still on their way the write begins at once with a `ClipboardItem` that holds the promise. Where that is missing
 * (older Firefox), `writeText` once they are here does; those browsers don't need the gesture for it.
 *
 * It rejects when the browser refuses, or has no clipboard at all, as on a plain http address. The caller says so. The
 * words may be a person's own or a link that opens something: never log them.
 */
export async function writeClipboard(text: string | Promise<string>): Promise<void> {
  const clipboard = navigator.clipboard as Clipboard | undefined;
  if (clipboard === undefined) throw new Error('writeClipboard: no clipboard');
  if (typeof text === 'string') return clipboard.writeText(text);
  if (typeof ClipboardItem === 'undefined' || typeof clipboard.write !== 'function') return clipboard.writeText(await text);
  return clipboard.write([new ClipboardItem({ 'text/plain': text.then((t) => new Blob([t], { type: 'text/plain' })) })]);
}
