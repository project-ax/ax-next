import type { JSX } from 'react';
import { TEXT_LINK } from '../internal/link.js';

export interface ExternalLinkProps {
  /** Another site. Only an absolute http: or https: URL with no username or password becomes a link; anything else
   *  shows the words without one. */
  href: string;
  /** The words: one string, a text node in a <bdi> (a caller may pass a person-written name). Empty or blank words
   *  draw no link. */
  children: string;
}

// THE SAFETY MODEL. `href` may be built from server data, so it is parsed, not pattern-matched: `new URL` with no base
// throws on a relative or protocol-relative address, and strips the leading spaces, control characters, tabs and
// newlines a browser would also strip, so `\u0001javascript:` and `java\tscript:` arrive as `javascript:`. Only the
// http: and https: protocols pass, and only with no username or password. The anchor gets the PARSED href, never the
// raw input, so what was checked is what the browser follows. The new tab gets no opener (it can't navigate this page)
// and no referrer.
function toSite(href: string): URL | null {
  let site: URL;
  try {
    site = new URL(href);
  } catch {
    return null;
  }
  if (site.protocol !== 'http:' && site.protocol !== 'https:') return null;
  // No userinfo: `https://api.slack.com@evil.example/` goes to evil.example while reading as Slack.
  return site.username === '' && site.password === '' ? site : null;
}

/** An inline link to another site, opening in a new tab, with Markdown's link look. An address that isn't http(s), or
 *  carries a username or password, shows its words as plain text. */
export function ExternalLink({ href, children }: ExternalLinkProps): JSX.Element {
  const site = toSite(href);
  const words = <bdi>{children}</bdi>;
  // A link with no words would have no accessible name: a screen reader would announce only "link".
  if (site === null || children.trim() === '') return words;
  return (
    <a href={site.href} target="_blank" rel="noopener noreferrer" className={TEXT_LINK}>
      {words}
    </a>
  );
}
