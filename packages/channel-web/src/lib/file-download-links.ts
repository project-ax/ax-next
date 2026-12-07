/**
 * Which links in an agent's reply are file downloads.
 *
 * Chat draws a download as a chip from the persisted attachments, never as a
 * link in the prose. So the reply text hides these, by handing this predicate
 * to the package `Markdown` as `hideLink`. The package removes each matching
 * link with its label (and a paragraph left holding only its emoji) before
 * its URL allowlist runs. That order matters: the allowlist would blank an
 * `ax://` href but leave its label on screen as a second, dead download
 * control, and this predicate would be handed '' instead of the URL.
 *
 * The two shapes are AX's own vocabulary, so they live here and reach the
 * package only as data:
 *   - `ax://artifact/<id>`, how an agent names a file it published (any case);
 *   - `/api/files` exactly, with or without a query or fragment: the
 *     same-origin download route. `/api/filesystem` is some other path.
 */
export function isFileDownloadLink(url: string): boolean {
  return /^ax:\/\/artifact\//i.test(url) || /^\/api\/files(?:[?#]|$)/.test(url);
}
