import { expect } from 'vitest';
import { parse, type DefaultTreeAdapterMap } from 'parse5';

// A downloaded HTML artifact (TASK-1287), read as a browser reads it, with a real HTML parser (parse5, the one the
// transform uses), for the suites that need to know that what they were handed IS the download copy: `/d/` on the
// content origin, and `artifacts:read` with `purpose: 'download'`. artifacts-download-copy.test.ts reads both of the
// copy's documents in full; this is the part every copy has, whatever its page.

type Node = DefaultTreeAdapterMap['node'];
type Element = DefaultTreeAdapterMap['element'];

/** The policy both of the copy's documents carry, written out by hand. */
const POLICY =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'";

/** Every element under `node` in document order, the content of each `<template>` included. */
function elementsOf(node: Node): Element[] {
  const out: Element[] = [];
  const visit = (n: Node): void => {
    if ('tagName' in n) out.push(n);
    if ('childNodes' in n) for (const child of n.childNodes) visit(child);
    if ('content' in n) visit(n.content);
  };
  visit(node);
  return out;
}

const attrsOf = (el: Element): Record<string, string> => Object.fromEntries(el.attrs.map((a) => [a.name, a.value]));

/**
 * A value read as the URL parser reads it, lowercased: tabs and line breaks anywhere dropped, and the control characters
 * and spaces it skips at the start. So ` Java\tScript:` reads as `javascript:`, as it would run.
 */
function asUrl(value: string): string {
  const kept = value.replace(/[\t\n\r]/g, '');
  let start = 0;
  while (start < kept.length && kept.charCodeAt(start) <= 0x20) start += 1;
  return kept.slice(start).toLowerCase();
}

/**
 * The URL schemes whose value can carry script: `javascript:`, a `data:` document (an HTML or SVG one runs), and IE's
 * `vbscript:`. Matched after `asUrl`'s normalisation, so case, tabs and leading spaces don't hide one.
 */
const SCRIPT_SCHEMES: readonly string[] = ['javascript:', 'data:', 'vbscript:'];

/**
 * Every attribute in `elements` that would run script: an event handler (a name starting `on`, any case) or a value
 * that is a URL in one of SCRIPT_SCHEMES. The outer document of a copy must have none: its policy allows inline
 * script, so one of these would run outside the frame's sandbox. As `<tag name="value">`, for the failure to say where.
 */
export function scriptAttributesOf(elements: readonly Element[]): string[] {
  return elements.flatMap((el) =>
    el.attrs
      .filter((a) => {
        if (a.name.toLowerCase().startsWith('on')) return true;
        const url = asUrl(a.value);
        return SCRIPT_SCHEMES.some((scheme) => url.startsWith(scheme));
      })
      .map((a) => `<${el.tagName} ${a.name}="${a.value.slice(0, 40)}">`),
  );
}

/**
 * Asserts that `bytes` are a download copy: UTF-8; no script anywhere in the outer document, and no event handler or
 * script-scheme URL (javascript:, data:, vbscript:) on any of its elements; exactly one frame, sandboxed as the app's frames are (scripts and
 * downloads, never the same origin); the policy in a meta tag in the outer document and again in the frame's; and a
 * frame read in no-quirks mode, as a browser reads every srcdoc. Returns the srcdoc as the attribute decodes, for the
 * caller to find the page in.
 */
export function expectDownloadCopy(bytes: Uint8Array): string {
  const outer = parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  const all = elementsOf(outer);
  expect(all.filter((e) => e.tagName === 'script'), 'a script in the outer document').toHaveLength(0);
  expect(scriptAttributesOf(all), 'an event handler or script-scheme URL in the outer document').toEqual([]);
  const frames = all.filter((e) => e.tagName === 'iframe').map(attrsOf);
  expect(frames, 'the outer document holds exactly one frame').toHaveLength(1);
  const frame = frames[0]!;
  expect(frame.sandbox).toBe('allow-scripts allow-downloads');
  const policies = (doc: Node): Array<string | undefined> =>
    elementsOf(doc)
      .filter((e) => e.tagName === 'meta' && attrsOf(e)['http-equiv']?.toLowerCase() === 'content-security-policy')
      .map((e) => attrsOf(e).content);
  expect(policies(outer)).toEqual([POLICY]);
  const srcdoc = frame.srcdoc ?? '';
  const inner = parse(srcdoc);
  expect(inner.mode).toBe('no-quirks');
  expect(policies(inner)).toContain(POLICY);
  return srcdoc;
}
