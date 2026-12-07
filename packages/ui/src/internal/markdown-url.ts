// The one URL policy Markdown applies to every href and src it renders. Moved verbatim from channel-web's
// `safeUrlTransform` (components/Markdown.tsx), which mirrored react-markdown@10's own default (lib/index.js
// `safeProtocol`), kept as a function we own so an upgrade can't widen it.

const SAFE_PROTOCOL = /^(https?|ircs?|mailto|xmpp)$/i;

/**
 * Relative-ish URLs pass: no colon, or a colon after the first `/`, `?` or `#` (part of a path, not a scheme). Absolute
 * ones pass only on a known-safe scheme. Everything else (`javascript:`, `data:`, `vbscript:`, `ax:`) becomes ''.
 */
export function safeUrl(url: string): string {
  const colon = url.indexOf(':');
  const questionMark = url.indexOf('?');
  const numberSign = url.indexOf('#');
  const slash = url.indexOf('/');
  if (
    colon === -1 ||
    (slash !== -1 && colon > slash) ||
    (questionMark !== -1 && colon > questionMark) ||
    (numberSign !== -1 && colon > numberSign) ||
    SAFE_PROTOCOL.test(url.slice(0, colon))
  ) {
    return url;
  }
  return '';
}
