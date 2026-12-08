// Guard: every frame that holds an agent's content is sandboxed with the same strings, wherever it is drawn.
//
// Three places draw such a frame:
//   - the app, through the package `Frame` (packages/ui Frame.tsx): chat visuals as a srcdoc document (VisualFrame.tsx)
//     and artifact previews by url (ArtifactPreview.tsx);
//   - the content origin's wrapper page for a top-level artifact tab (TASK-1084) and its download page (TASK-1287), in
//     `@ax/attachments` content-origin.ts;
//   - the chat visual's standalone HTML download, built by channel-web's visual-doc.ts. The hostile browser suite
//     (visual-hostile.browser.test.ts) mounts visuals with that file's strings, so they must be the app's too.
//
// WHY A ROOT GUARD. These live in packages that may not import each other (and visual-doc.ts must stay import-free so
// the hostile suite can load it raw), and a PR that touches only one of them never runs the others' tests. This suite
// (`pnpm test:scripts`) runs on every PR. It reads every side as source text.
//
// WHAT IT CHECKS:
//   1. Frame's url sandbox (`URL_SANDBOX`) is the wrapper's (`WRAPPER_FRAME_SANDBOX`).
//   2. Frame's `FRAME_ALLOW`, the wrapper's `WRAPPER_FRAME_ALLOW` and visual-doc's `UNTRUSTED_FRAME_ALLOW` are one string.
//   3. Frame's srcdoc sandbox (`SRCDOC_SANDBOX`) is visual-doc's `VISUAL_IFRAME_SANDBOX`.
//   4. Frame's height range (`MIN_HEIGHT`, `MAX_HEIGHT`) is visual-doc's (`VISUAL_MIN_HEIGHT`, `VISUAL_MAX_HEIGHT`), the
//      range the visual protocol's clampHeight holds a frame's size reports to.
//   5. Frame really uses its strings. It has exactly two `<iframe>` tags: the srcdoc one has `sandbox={SRCDOC_SANDBOX}`,
//      the url one `sandbox={URL_SANDBOX}`, and each has `allow={FRAME_ALLOW}` and `referrerPolicy="no-referrer"`, once,
//      with no spread attributes. It builds no other iframe (no `createElement('iframe')`). Without this, editing only
//      the JSX (`sandbox={`${URL_SANDBOX} allow-popups`}`) would leave 1 green.
//   6. `allow-same-origin` appears nowhere in Frame.tsx, visual-doc.ts, ArtifactPreview.tsx or VisualFrame.tsx, comments
//      included. The guard doesn't strip comments, so no comment can hide code from it; prose there says "the same-origin
//      token" instead.
//   7. ArtifactPreview.tsx and VisualFrame.tsx draw no iframe of their own (no `<iframe`, no `createElement('iframe')`).
//      Each imports `Frame` from `@project-ax/ui`; ArtifactPreview renders it with `url=` and VisualFrame with
//      `srcdoc=`, never the other.
//   8. The content origin's own pages: the wrapper's html template puts its constants in its frame
//      (`sandbox="${WRAPPER_FRAME_SANDBOX}"`, `allow="${WRAPPER_FRAME_ALLOW}"`); the download page (`downloadPage`)
//      does the same and carries `<style>${WRAPPER_CSS}</style>`, and `WRAPPER_CSS` equals the visual's
//      `STANDALONE_PAGE_CSS`; channel-web's page cap (`HTML_COPY_MAX_PAGE_BYTES` in page-download-copy.ts) is the
//      content origin's transform cap (`MAX_HTML_TRANSFORM_BYTES`): Download all counts a page over it as 0, since such a
//      page is left out (TASK-1287), and the Files tab, file chips and `/api/files` refuse it with a 413 (TASK-1300).
//      The two caps are the same number, written as a product of integers.
//   9. VisualFrame.tsx is channel-web's only srcdoc Frame. Frame's srcdoc mode adds no CSP and no WebRTC/child-frame
//      guard: the document must bring both, and only visual-doc.ts builds one that does. So every `<Frame` with
//      `srcdoc=` in packages/channel-web/src/**/*.tsx (tests left out) must be in VisualFrame.tsx, and no `<Frame`
//      there spreads attributes (a spread could carry a srcdoc this check can't see). The tree is scanned, not listed,
//      so a new file is covered the day it lands.
// A pattern that stops matching is a problem, never a pass: a source that moved shape is reported as such.
//
// `checkDrift(sources)` is pure, and the cases below feed it drifted copies of the real sources, so the guard
// proves it can fail without anyone editing a tracked file.
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => readFileSync(join(REPO_ROOT, rel), 'utf8');

const FILES = {
  frame: 'packages/ui/src/components/Frame.tsx',
  preview: 'packages/channel-web/src/components/workspace/ArtifactPreview.tsx',
  visualFrame: 'packages/channel-web/src/components/workspace/visual/VisualFrame.tsx',
  visualDoc: 'packages/channel-web/src/components/workspace/visual/visual-doc.ts',
  origin: 'packages/attachments/src/artifacts/content-origin.ts',
  pageCopy: 'packages/channel-web/src/server/page-download-copy.ts',
};

const CHANNEL_WEB_SRC = 'packages/channel-web/src';
const SRCDOC_CALLER = `${CHANNEL_WEB_SRC}/components/workspace/visual/VisualFrame.tsx`;

/** Every non-test .tsx file under packages/channel-web/src, as { repo-relative path: source }. */
function channelWebSources() {
  const out = {};
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== '__tests__' && entry.name !== 'node_modules') walk(full);
      } else if (entry.name.endsWith('.tsx') && !entry.name.includes('.test.')) {
        out[relative(REPO_ROOT, full).split(sep).join('/')] = readFileSync(full, 'utf8');
      }
    }
  };
  walk(join(REPO_ROOT, CHANNEL_WEB_SRC));
  return out;
}

/** The value of `const <name> = '<literal>'` or `"<literal>"` (exported or not), or null if it is not that shape. */
function literalOf(source, name) {
  const m = new RegExp(`^(?:export )?const ${name} =\\s*(?:'([^']*)'|"([^"]*)");`, 'm').exec(source);
  return m === null ? null : (m[1] ?? m[2] ?? '');
}

/** The value of `const <name> = <int>;` (exported or not), or null if it is not that shape. */
function numberOf(source, name) {
  const m = new RegExp(`^(?:export )?const ${name} = (\\d+);`, 'm').exec(source);
  return m === null ? null : Number(m[1]);
}

/** The value of `const <name> = <int> * <int> ...;` (exported or not), or null if it is not that shape. */
function productOf(source, name) {
  const m = new RegExp(`^(?:export )?const ${name} = (\\d+(?: \\* \\d+)*);`, 'm').exec(source);
  return m === null ? null : m[1].split(' * ').reduce((n, f) => n * Number(f), 1);
}

/** The index just past a quoted string that opens at `start`, or -1 if it never closes. Backslash escapes count. */
function pastString(source, start) {
  const quote = source[start];
  for (let i = start + 1; i < source.length; i++) {
    if (source[i] === '\\') i++;
    else if (source[i] === quote) return i + 1;
  }
  return -1;
}

/**
 * The index of the `>` that ends the opening JSX tag whose name ends at `from`, or -1. It is the first `>` outside
 * every `{...}`, quoted string and comment, so an arrow function or an element inside braces doesn't end the tag.
 */
function tagEnd(source, from) {
  let depth = 0;
  for (let i = from; i < source.length; i++) {
    const c = source[i];
    if (c === '"' || c === "'" || c === '`') {
      const next = pastString(source, i);
      if (next === -1) return -1;
      i = next - 1;
    } else if (depth > 0 && source.startsWith('/*', i)) {
      const close = source.indexOf('*/', i + 2);
      if (close === -1) return -1;
      i = close + 1;
    } else if (depth > 0 && source.startsWith('//', i)) {
      const close = source.indexOf('\n', i);
      if (close === -1) return -1;
      i = close;
    } else if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === '>' && depth === 0) return i;
  }
  return -1;
}

/** Every opening `<name ...>` JSX tag in the source, as written; null if one never closes. */
function jsxTags(source, name) {
  const tags = [];
  for (const m of source.matchAll(new RegExp(`<${name}(?![\\w$.-])`, 'g'))) {
    const end = tagEnd(source, m.index + m[0].length);
    if (end === -1) return null;
    tags.push(source.slice(m.index, end + 1));
  }
  return tags;
}

/** Each value the tag gives attribute `name`, as written: `{...}` up to its first `}`, or a quoted string. */
function attrValues(tag, name) {
  return [...tag.matchAll(new RegExp(`\\s${name}=(\\{[^}]*\\}|"[^"]*"|'[^']*')`, 'g'))].map((m) => m[1]);
}

/** True when the tag gives attribute `name` exactly once, and exactly `value`. */
function hasExactly(tag, name, value) {
  const values = attrValues(tag, name);
  return values.length === 1 && values[0] === value;
}

/** The source text of `export function <name>(`, up to its closing brace at the start of a line, or null if gone. */
function functionSource(source, name) {
  const start = source.indexOf(`export function ${name}(`);
  if (start === -1) return null;
  const end = source.indexOf('\n}\n', start);
  return end === -1 ? null : source.slice(start, end);
}

/** True when the source builds an iframe with `createElement` (React's or the DOM's; tag names are case-blind). */
function createsIframe(source) {
  return /createElement\(\s*['"`]iframe/i.test(source);
}

/** True when the source imports `Frame` (the value, not a type) from the package. */
function importsPackageFrame(source) {
  return /import\s*\{[^}]*(?<!type\s)\bFrame\b(?!\s*as\b)[^}]*\}\s*from\s*'@project-ax\/ui';/.test(source);
}

/**
 * Every way the sources disagree, as readable lines; empty means they are in step.
 * @param {{ frame: string; preview: string; visualFrame: string; visualDoc: string; origin: string; pageCopy: string }} src
 * @returns {string[]}
 */
export function checkDrift(src) {
  const problems = [];
  const need = (what, value) => {
    if (value === null) problems.push(`${what}: no longer matches the shape this guard reads; update the guard with the source`);
    return value;
  };

  // 1–3: the strings themselves.
  const srcdocSandbox = need('Frame.tsx SRCDOC_SANDBOX', literalOf(src.frame, 'SRCDOC_SANDBOX'));
  const urlSandbox = need('Frame.tsx URL_SANDBOX', literalOf(src.frame, 'URL_SANDBOX'));
  const frameAllow = need('Frame.tsx FRAME_ALLOW', literalOf(src.frame, 'FRAME_ALLOW'));
  const visualSandbox = need('visual-doc.ts VISUAL_IFRAME_SANDBOX', literalOf(src.visualDoc, 'VISUAL_IFRAME_SANDBOX'));
  const visualAllow = need('visual-doc.ts UNTRUSTED_FRAME_ALLOW', literalOf(src.visualDoc, 'UNTRUSTED_FRAME_ALLOW'));
  const wrapSandbox = need('content-origin.ts WRAPPER_FRAME_SANDBOX', literalOf(src.origin, 'WRAPPER_FRAME_SANDBOX'));
  const wrapAllow = need('content-origin.ts WRAPPER_FRAME_ALLOW', literalOf(src.origin, 'WRAPPER_FRAME_ALLOW'));
  if (srcdocSandbox === '' || urlSandbox === '' || frameAllow === '') problems.push("Frame.tsx's frame strings are empty");
  if (urlSandbox !== null && wrapSandbox !== null && urlSandbox !== wrapSandbox) {
    problems.push(`url sandbox differs: Frame ${JSON.stringify(urlSandbox)} vs wrapper ${JSON.stringify(wrapSandbox)}`);
  }
  const allows = [
    ['Frame', frameAllow],
    ['wrapper', wrapAllow],
    ['visual-doc', visualAllow],
  ].filter(([, value]) => value !== null);
  if (new Set(allows.map(([, value]) => value)).size > 1) {
    problems.push(`allow differs: ${allows.map(([who, value]) => `${who} ${JSON.stringify(value)}`).join(' vs ')}`);
  }
  if (srcdocSandbox !== null && visualSandbox !== null && srcdocSandbox !== visualSandbox) {
    problems.push(`srcdoc sandbox differs: Frame ${JSON.stringify(srcdocSandbox)} vs visual-doc ${JSON.stringify(visualSandbox)}`);
  }

  // 4: the height range.
  const minHeight = need('Frame.tsx MIN_HEIGHT', numberOf(src.frame, 'MIN_HEIGHT'));
  const maxHeight = need('Frame.tsx MAX_HEIGHT', numberOf(src.frame, 'MAX_HEIGHT'));
  const visualMin = need('visual-doc.ts VISUAL_MIN_HEIGHT', numberOf(src.visualDoc, 'VISUAL_MIN_HEIGHT'));
  const visualMax = need('visual-doc.ts VISUAL_MAX_HEIGHT', numberOf(src.visualDoc, 'VISUAL_MAX_HEIGHT'));
  if (minHeight !== null && maxHeight !== null && visualMin !== null && visualMax !== null) {
    if (minHeight !== visualMin || maxHeight !== visualMax) {
      problems.push(`height range differs: Frame ${minHeight}–${maxHeight} vs visual-doc ${visualMin}–${visualMax}`);
    }
  }

  // 5: Frame's two iframes use the constants, whole and unmodified.
  const iframes = need('Frame.tsx <iframe> tags', jsxTags(src.frame, 'iframe'));
  if (iframes !== null) {
    const srcdocFrames = iframes.filter((tag) => /\ssrcDoc=/.test(tag));
    const urlFrames = iframes.filter((tag) => /\ssrc=/.test(tag));
    if (iframes.length !== 2 || srcdocFrames.length !== 1 || urlFrames.length !== 1) {
      problems.push(`Frame.tsx has ${iframes.length} <iframe> tags; it should have two: one srcdoc, one url`);
    }
    for (const [kind, tags, sandbox] of [
      ['srcdoc', srcdocFrames, '{SRCDOC_SANDBOX}'],
      ['url', urlFrames, '{URL_SANDBOX}'],
    ]) {
      for (const tag of tags) {
        if (!hasExactly(tag, 'sandbox', sandbox)) problems.push(`Frame.tsx's ${kind} <iframe> no longer has exactly sandbox=${sandbox}`);
        if (!hasExactly(tag, 'allow', '{FRAME_ALLOW}')) problems.push(`Frame.tsx's ${kind} <iframe> no longer has exactly allow={FRAME_ALLOW}`);
        if (!hasExactly(tag, 'referrerPolicy', '"no-referrer"')) {
          problems.push(`Frame.tsx's ${kind} <iframe> no longer has exactly referrerPolicy="no-referrer"`);
        }
        if (/\{\s*\.\.\./.test(tag)) problems.push(`Frame.tsx's ${kind} <iframe> spreads attributes, which could replace its sandbox`);
      }
    }
  }
  if (createsIframe(src.frame)) problems.push('Frame.tsx builds an iframe with createElement, outside the two tags this guard reads');
  // The constants are read by name at column 0, so a second binding of the same name (a shadow inside Frame()) would
  // let the JSX use a different value than the one checked above.
  for (const name of ['SRCDOC_SANDBOX', 'URL_SANDBOX', 'FRAME_ALLOW', 'MIN_HEIGHT', 'MAX_HEIGHT']) {
    const bindings = src.frame.match(new RegExp(`\\b(?:const|let|var)\\s+${name}\\b`, 'g')) ?? [];
    if (bindings.length !== 1) problems.push(`Frame.tsx binds ${name} ${bindings.length} times; it should be one top-level const`);
  }

  // 6: never the same-origin token, not even in a comment.
  for (const [file, name] of [
    ['frame', 'Frame.tsx'],
    ['visualDoc', 'visual-doc.ts'],
    ['preview', 'ArtifactPreview.tsx'],
    ['visualFrame', 'VisualFrame.tsx'],
  ]) {
    if (src[file].includes('allow-same-origin')) {
      problems.push(`${name} mentions allow-same-origin (this guard reads comments too: write "the same-origin token")`);
    }
  }

  // 7: the app's two callers draw through Frame, each with its own source.
  for (const [file, name, mine, other] of [
    ['preview', 'ArtifactPreview.tsx', 'url', 'srcdoc'],
    ['visualFrame', 'VisualFrame.tsx', 'srcdoc', 'url'],
  ]) {
    if (/<iframe\b/.test(src[file]) || createsIframe(src[file])) problems.push(`${name} draws an iframe of its own`);
    if (!importsPackageFrame(src[file])) problems.push(`${name} no longer imports Frame from '@project-ax/ui'`);
    const frames = need(`${name} <Frame> tags`, jsxTags(src[file], 'Frame'));
    if (frames === null) continue;
    if (frames.length === 0) problems.push(`${name} no longer renders <Frame>`);
    for (const tag of frames) {
      if (!new RegExp(`\\s${mine}=`).test(tag)) problems.push(`${name}'s <Frame> no longer has ${mine}=`);
      if (new RegExp(`\\s${other}=`).test(tag)) problems.push(`${name}'s <Frame> has ${other}=`);
      if (/\{\s*\.\.\./.test(tag)) problems.push(`${name}'s <Frame> spreads attributes, which could change its source`);
      // An artifact page is a third party's document: the app neither listens to it nor posts to it.
      if (file === 'preview' && /\s(?:onMessage|ref)=/.test(tag)) problems.push(`${name}'s <Frame> opens a channel to the artifact (onMessage= or ref=)`);
    }
  }

  // 8: the wrapper's template uses its constants, whole and unmodified.
  const wrapper = need('content-origin.ts topLevelWrapper', functionSource(src.origin, 'topLevelWrapper'));
  if (wrapper !== null) {
    if (!wrapper.includes(' sandbox="${WRAPPER_FRAME_SANDBOX}"')) {
      problems.push('the wrapper\'s frame no longer has exactly sandbox="${WRAPPER_FRAME_SANDBOX}"');
    }
    if (!wrapper.includes(' allow="${WRAPPER_FRAME_ALLOW}"')) {
      problems.push('the wrapper\'s frame no longer has exactly allow="${WRAPPER_FRAME_ALLOW}"');
    }
  }

  // The download page's frame uses the same constants and the same CSS.
  const download = need('content-origin.ts downloadPage', functionSource(src.origin, 'downloadPage'));
  if (download !== null) {
    if (!download.includes(' sandbox="${WRAPPER_FRAME_SANDBOX}"')) {
      problems.push('the download page\'s frame no longer has exactly sandbox="${WRAPPER_FRAME_SANDBOX}"');
    }
    if (!download.includes(' allow="${WRAPPER_FRAME_ALLOW}"')) {
      problems.push('the download page\'s frame no longer has exactly allow="${WRAPPER_FRAME_ALLOW}"');
    }
    if (!download.includes('<style>${WRAPPER_CSS}</style>')) {
      problems.push("the download page no longer has exactly <style>${WRAPPER_CSS}</style>");
    }
  }
  const wrapCss = need('content-origin.ts WRAPPER_CSS', literalOf(src.origin, 'WRAPPER_CSS'));
  const visualCss = need('visual-doc.ts STANDALONE_PAGE_CSS', literalOf(src.visualDoc, 'STANDALONE_PAGE_CSS'));
  if (wrapCss !== null && visualCss !== null && wrapCss !== visualCss) {
    problems.push(`page CSS differs: wrapper ${JSON.stringify(wrapCss)} vs visual ${JSON.stringify(visualCss)}`);
  }

  // channel-web refuses (and Download all leaves out) the pages the content origin will not copy, at the same size.
  const transformCap = need('content-origin.ts MAX_HTML_TRANSFORM_BYTES', productOf(src.origin, 'MAX_HTML_TRANSFORM_BYTES'));
  const copyCap = need('page-download-copy.ts HTML_COPY_MAX_PAGE_BYTES', productOf(src.pageCopy, 'HTML_COPY_MAX_PAGE_BYTES'));
  if (transformCap !== null && copyCap !== null && transformCap !== copyCap) {
    problems.push(`HTML copy cap differs: content origin ${transformCap} vs channel-web ${copyCap}`);
  }
  return problems;
}

/**
 * Check 9: every channel-web `<Frame` with `srcdoc=` is VisualFrame's, and none spreads attributes.
 * @param {Record<string, string>} sources repo-relative path -> source
 * @returns {string[]}
 */
export function checkSrcdocCallers(sources) {
  const problems = [];
  for (const [file, source] of Object.entries(sources)) {
    const frames = jsxTags(source, 'Frame');
    if (frames === null) {
      problems.push(`${file} <Frame> tags: no longer matches the shape this guard reads; update the guard with the source`);
      continue;
    }
    for (const tag of frames) {
      if (/\{\s*\.\.\./.test(tag)) problems.push(`${file}'s <Frame> spreads attributes, which could hand it a srcdoc`);
    }
    // Any mention of srcdoc outside VisualFrame, however the Frame is reached (an aliased or namespace import,
    // createElement, `srcdoc ={…}`), is a srcdoc caller as far as this guard is concerned.
    if (file !== SRCDOC_CALLER && /\bsrcdoc\b/i.test(source)) {
      problems.push(`${file} renders a srcdoc <Frame>; only VisualFrame.tsx may (its document brings the CSP and the frame guard)`);
    }
  }
  return problems;
}

const real = () => Object.fromEntries(Object.entries(FILES).map(([key, rel]) => [key, read(rel)]));

describe('every frame that holds agent content is sandboxed the same way: the app, the content origin, the visual', () => {
  it('the package Frame, its callers, visual-doc and the wrapper agree, and each really uses its strings', () => {
    expect(checkDrift(real())).toEqual([]);
  });

  it("channel-web's only srcdoc Frame is VisualFrame's (9)", () => {
    const sources = channelWebSources();
    // The scan really found the tree, the caller and the url preview.
    expect(Object.keys(sources)).toContain(SRCDOC_CALLER);
    expect(Object.keys(sources)).toContain(FILES.preview);
    expect(Object.keys(sources).some((f) => f.includes('__tests__') || f.includes('.test.'))).toBe(false);
    expect(checkSrcdocCallers(sources)).toEqual([]);
  });

  describe('the guard can fail (drifted copies of the real sources)', () => {
    const drift = (file, from, to) => {
      const src = real();
      expect(src[file], `the fixture edit needs ${JSON.stringify(from)} in ${file}`).toContain(from);
      return checkDrift({ ...src, [file]: src[file].replace(from, to) });
    };

    it("Frame's url sandbox changes (1)", () => {
      expect(drift('frame', "const URL_SANDBOX = 'allow-scripts allow-downloads';", "const URL_SANDBOX = 'allow-scripts allow-downloads allow-popups';")).toEqual([
        expect.stringContaining('url sandbox differs'),
      ]);
    });
    it("the wrapper's allow changes, or Frame's, or visual-doc's (2)", () => {
      for (const file of ['origin', 'frame', 'visualDoc']) {
        expect(drift(file, "geolocation 'none'", "geolocation 'self'"), file).toEqual([expect.stringContaining('allow differs')]);
      }
    });
    it("Frame's srcdoc sandbox changes, or visual-doc's (3)", () => {
      expect(drift('frame', "const SRCDOC_SANDBOX = 'allow-scripts';", "const SRCDOC_SANDBOX = 'allow-scripts allow-downloads';")).toEqual([
        expect.stringContaining('srcdoc sandbox differs'),
      ]);
      expect(drift('visualDoc', "export const VISUAL_IFRAME_SANDBOX = 'allow-scripts';", "export const VISUAL_IFRAME_SANDBOX = 'allow-scripts allow-popups';")).toEqual([
        expect.stringContaining('srcdoc sandbox differs'),
      ]);
    });
    it("Frame's height range and visual-doc's differ (4)", () => {
      expect(drift('frame', 'const MAX_HEIGHT = 1200;', 'const MAX_HEIGHT = 50000;')).toEqual([expect.stringContaining('height range differs')]);
      expect(drift('visualDoc', 'export const VISUAL_MIN_HEIGHT = 48;', 'export const VISUAL_MIN_HEIGHT = 0;')).toEqual([
        expect.stringContaining('height range differs'),
      ]);
      expect(drift('frame', 'const MIN_HEIGHT = 48;', 'const MIN_HEIGHT = 4 * 12;')).toEqual([expect.stringContaining('MIN_HEIGHT: no longer matches')]);
    });
    it("only Frame's JSX changes (the constants still agree) (5)", () => {
      expect(drift('frame', 'sandbox={URL_SANDBOX}', 'sandbox={`${URL_SANDBOX} allow-popups`}')).toEqual([
        expect.stringContaining('url <iframe> no longer has exactly sandbox={URL_SANDBOX}'),
      ]);
      // The srcdoc frame taking the url frame's sandbox would let a visual start downloads.
      expect(drift('frame', 'sandbox={SRCDOC_SANDBOX}', 'sandbox={URL_SANDBOX}')).toEqual([
        expect.stringContaining('srcdoc <iframe> no longer has exactly sandbox={SRCDOC_SANDBOX}'),
      ]);
      expect(drift('frame', 'allow={FRAME_ALLOW}', 'allow="camera \'none\'"')).toEqual([
        expect.stringContaining('srcdoc <iframe> no longer has exactly allow={FRAME_ALLOW}'),
      ]);
      expect(drift('frame', 'referrerPolicy="no-referrer"', 'referrerPolicy="origin"')).toEqual([
        expect.stringContaining('no longer has exactly referrerPolicy="no-referrer"'),
      ]);
      expect(drift('frame', 'sandbox={URL_SANDBOX}', 'sandbox={URL_SANDBOX}\n        sandbox="allow-scripts allow-popups"')).toEqual([
        expect.stringContaining('url <iframe> no longer has exactly sandbox={URL_SANDBOX}'),
      ]);
    });
    it('Frame spreads attributes into an iframe, or grows a third one (5)', () => {
      expect(drift('frame', 'referrerPolicy="no-referrer"', 'referrerPolicy="no-referrer"\n          {...props}')).toEqual([
        expect.stringContaining('spreads attributes'),
      ]);
      // An arrow function inside a tag doesn't end the tag early, so a spread after one is still seen.
      expect(drift('frame', 'onLoad={onLoad}', 'onLoad={() => onLoad?.()}\n          {...props}')).toEqual([
        expect.stringContaining('spreads attributes'),
      ]);
      expect(drift('frame', '  if (address === undefined) return null;', '  if (address === undefined) return <iframe title={title} />;')).toEqual([
        expect.stringContaining('Frame.tsx has 3 <iframe> tags'),
      ]);
      // A third frame built without JSX has none of the checked attributes either.
      expect(drift('frame', '  if (address === undefined) return null;', "  if (address === undefined) return createElement('IFRAME', { title });")).toEqual([
        expect.stringContaining('Frame.tsx builds an iframe with createElement'),
      ]);
    });
    it('allow-same-origin shows up in any of the four files, even in a comment (6)', () => {
      expect(drift('frame', "const URL_SANDBOX = 'allow-scripts allow-downloads';", "const URL_SANDBOX = 'allow-scripts allow-downloads allow-same-origin';")).toEqual(
        expect.arrayContaining([expect.stringContaining('Frame.tsx mentions allow-same-origin')]),
      );
      expect(drift('frame', 'sandbox={URL_SANDBOX}', "sandbox={URL_SANDBOX + ' allow-same-origin'}")).toEqual(
        expect.arrayContaining([expect.stringContaining('Frame.tsx mentions allow-same-origin')]),
      );
      for (const [file, name, anchor] of [
        ['frame', 'Frame.tsx', 'const SRCDOC_SANDBOX ='],
        ['visualDoc', 'visual-doc.ts', 'export const VISUAL_IFRAME_SANDBOX ='],
        ['preview', 'ArtifactPreview.tsx', 'export function ArtifactPreview('],
        ['visualFrame', 'VisualFrame.tsx', 'export function VisualFrame('],
      ]) {
        expect(drift(file, anchor, `// never allow-same-origin\n${anchor}`), file).toEqual([
          expect.stringContaining(`${name} mentions allow-same-origin`),
        ]);
      }
    });
    it('a caller draws its own iframe, or swaps its source (7)', () => {
      expect(drift('preview', '<Frame url={address.value} title={title} />', '<iframe src={address.value} title={title} />')).toEqual(
        expect.arrayContaining([
          expect.stringContaining('ArtifactPreview.tsx draws an iframe of its own'),
          expect.stringContaining('ArtifactPreview.tsx no longer renders <Frame>'),
        ]),
      );
      expect(drift('visualFrame', 'export default VisualFrame;', "document.createElement('iframe');\nexport default VisualFrame;")).toEqual([
        expect.stringContaining('VisualFrame.tsx draws an iframe of its own'),
      ]);
      expect(drift('preview', '<Frame url={address.value}', '<Frame srcdoc={address.value}')).toEqual([
        expect.stringContaining("ArtifactPreview.tsx's <Frame> no longer has url="),
        expect.stringContaining("ArtifactPreview.tsx's <Frame> has srcdoc="),
      ]);
      expect(drift('visualFrame', 'srcdoc={loaded.srcdoc}', 'url={loaded.srcdoc}')).toEqual([
        expect.stringContaining("VisualFrame.tsx's <Frame> no longer has srcdoc="),
        expect.stringContaining("VisualFrame.tsx's <Frame> has url="),
      ]);
    });
    it('Frame shadows one of its checked constants (5)', () => {
      expect(
        drift('frame', '  if (address === undefined) return null;', "  const URL_SANDBOX = 'allow-scripts allow-popups';\n  if (address === undefined) return null;"),
      ).toEqual([expect.stringContaining('Frame.tsx binds URL_SANDBOX 2 times')]);
      expect(drift('frame', '  if (address === undefined) return null;', "  let FRAME_ALLOW = '';\n  if (address === undefined) return null;")).toEqual([
        expect.stringContaining('Frame.tsx binds FRAME_ALLOW 2 times'),
      ]);
    });
    it("the artifact preview listens to or posts to its frame (7)", () => {
      expect(drift('preview', '<Frame url={address.value}', '<Frame onMessage={() => {}} url={address.value}')).toEqual([
        expect.stringContaining("ArtifactPreview.tsx's <Frame> opens a channel to the artifact"),
      ]);
      expect(drift('preview', '<Frame url={address.value}', '<Frame ref={frameRef} url={address.value}')).toEqual([
        expect.stringContaining("ArtifactPreview.tsx's <Frame> opens a channel to the artifact"),
      ]);
    });
    it('a caller takes its Frame from somewhere else (7)', () => {
      expect(drift('preview', "from '@project-ax/ui';", "from './LocalFrame';")).toEqual([
        expect.stringContaining("ArtifactPreview.tsx no longer imports Frame from '@project-ax/ui'"),
      ]);
      expect(drift('visualFrame', '  Frame,\n', '')).toEqual([
        expect.stringContaining("VisualFrame.tsx no longer imports Frame from '@project-ax/ui'"),
      ]);
    });
    it("only the wrapper's template changes (the constants still agree) (8)", () => {
      expect(drift('origin', 'sandbox="${WRAPPER_FRAME_SANDBOX}"', 'sandbox="allow-scripts allow-same-origin"')).toEqual([
        expect.stringContaining('WRAPPER_FRAME_SANDBOX'),
      ]);
      expect(drift('origin', 'allow="${WRAPPER_FRAME_ALLOW}"', 'allow=""')).toEqual([expect.stringContaining('WRAPPER_FRAME_ALLOW')]);
    });
    it("only the download page's frame changes (the constants still agree) (8)", () => {
      expect(drift('origin', '<iframe sandbox="${WRAPPER_FRAME_SANDBOX}"', '<iframe sandbox="allow-scripts"')).toEqual([
        expect.stringContaining('download page'),
      ]);
    });
    it('the download page loses its function (8)', () => {
      expect(drift('origin', 'export function downloadPage(', 'export function downloadCopyPage(')).toEqual(
        expect.arrayContaining([expect.stringContaining('downloadPage: no longer matches')]),
      );
    });
    it("the visual's page CSS changes (8)", () => {
      expect(drift('visualDoc', 'iframe{display:block;border:0;', 'iframe{display:inline;border:0;')).toEqual([
        expect.stringContaining('page CSS differs'),
      ]);
    });
    it("channel-web's HTML copy cap and the content origin's transform cap differ (8)", () => {
      expect(drift('origin', 'MAX_HTML_TRANSFORM_BYTES = 4 * 1024 * 1024;', 'MAX_HTML_TRANSFORM_BYTES = 8 * 1024 * 1024;')).toEqual([
        expect.stringContaining('HTML copy cap differs'),
      ]);
      expect(drift('pageCopy', 'HTML_COPY_MAX_PAGE_BYTES = 4 * 1024 * 1024;', 'HTML_COPY_MAX_PAGE_BYTES = 2 * 1024 * 1024;')).toEqual([
        expect.stringContaining('HTML copy cap differs'),
      ]);
      expect(drift('pageCopy', 'HTML_COPY_MAX_PAGE_BYTES = 4 * 1024 * 1024;', 'HTML_COPY_MAX_PAGE_BYTES = MAX;')).toEqual([
        expect.stringContaining('HTML_COPY_MAX_PAGE_BYTES: no longer matches'),
      ]);
    });
    it('a srcdoc Frame lands outside VisualFrame.tsx, or a Frame spreads attributes (9)', () => {
      const planted = `${CHANNEL_WEB_SRC}/components/chat/Planted.tsx`;
      const sources = { ...channelWebSources() };
      expect(checkSrcdocCallers({ ...sources, [planted]: 'export const P = () => <Frame srcdoc={html} title="x" />;' })).toEqual([
        expect.stringContaining(`${planted} renders a srcdoc <Frame>`),
      ]);
      // An alias, a namespace, createElement, or a space before `=`: still a srcdoc caller.
      for (const body of [
        "import { Frame as F } from '@project-ax/ui';\nexport const P = () => <F srcdoc={html} title=\"x\" />;",
        'export const P = () => <UI.Frame srcdoc={html} title="x" />;',
        "export const P = () => createElement(Frame, { srcdoc: html, title: 'x' });",
        'export const P = () => <Frame srcdoc ={html} title="x" />;',
      ]) {
        expect(checkSrcdocCallers({ ...sources, [planted]: body }), body).toEqual([expect.stringContaining(`${planted} renders a srcdoc <Frame>`)]);
      }
      // Multi-line, after an arrow function: still read.
      expect(
        checkSrcdocCallers({ ...sources, [planted]: 'const P = () => (\n  <Frame\n    onLoad={() => {}}\n    srcdoc={html}\n  />\n);' }),
      ).toEqual([expect.stringContaining(`${planted} renders a srcdoc <Frame>`)]);
      expect(checkSrcdocCallers({ ...sources, [planted]: 'const P = (p) => <Frame {...p} title="x" />;' })).toEqual([
        expect.stringContaining(`${planted}'s <Frame> spreads attributes`),
      ]);
      // A url Frame anywhere is fine; FrameHandle is not a Frame tag.
      expect(checkSrcdocCallers({ ...sources, [planted]: 'const r = useRef<FrameHandle>(null);\nconst P = () => <Frame url={u} title="x" />;' })).toEqual([]);
    });
    it('a source that moved shape is reported, not passed', () => {
      expect(drift('frame', 'const URL_SANDBOX =', 'const URL_SANDBOX: string =')).toEqual(
        expect.arrayContaining([expect.stringContaining('URL_SANDBOX: no longer matches')]),
      );
      expect(drift('visualDoc', 'export const UNTRUSTED_FRAME_ALLOW =', 'export const UNTRUSTED_FRAME_ALLOW = [].join() ||')).toEqual(
        expect.arrayContaining([expect.stringContaining('UNTRUSTED_FRAME_ALLOW: no longer matches')]),
      );
      expect(drift('origin', 'export function topLevelWrapper(', 'export function topLevel(')).toEqual(
        expect.arrayContaining([expect.stringContaining('topLevelWrapper: no longer matches')]),
      );
      // A tag that never closes can't be read: reported, not skipped. (The file is cut off inside its first iframe.)
      const frame = real().frame;
      expect(drift('frame', frame.slice(frame.indexOf('<iframe')), '<iframe\n          ref={iframeRef}\n')).toEqual(
        expect.arrayContaining([expect.stringContaining('Frame.tsx <iframe> tags: no longer matches')]),
      );
    });
  });
});
