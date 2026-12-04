// Guard: the wrapper page the content origin serves for a top-level artifact tab (TASK-1084) frames the artifact
// with the same `sandbox` and `allow` strings the app's viewer frames it with.
//
// WHY A ROOT GUARD. The two sides live in different packages that may not import each other
// (`@ax/attachments` and `packages/channel-web`), and `@ax/attachments` is not a dependent of channel-web, so
// a PR that touches only channel-web never runs an attachments test. This suite (`pnpm test:scripts`) runs on
// every PR. It reads both sides as source text.
//
// WHAT IT CHECKS:
//   1. The app's two constants (`IFRAME_SANDBOX` in ArtifactPreview.tsx, `UNTRUSTED_FRAME_ALLOW` in
//      visual-doc.ts) and the wrapper's two (`WRAPPER_FRAME_SANDBOX` / `WRAPPER_FRAME_ALLOW` in
//      content-origin.ts) are the same strings.
//   2. The app's `<iframe>` really uses them: its attributes are exactly `sandbox={IFRAME_SANDBOX}` and
//      `allow={UNTRUSTED_FRAME_ALLOW}`, and `UNTRUSTED_FRAME_ALLOW` is imported from the visual-doc module.
//      Without this, editing only the JSX (`sandbox={`${IFRAME_SANDBOX} allow-popups`}`) would leave step 1 green.
//   3. The wrapper's html template puts its constants in its frame: `sandbox="${WRAPPER_FRAME_SANDBOX}"` and
//      `allow="${WRAPPER_FRAME_ALLOW}"`.
//   4. The download page (`downloadPage`, TASK-1287) puts the same two constants in its frame and carries
//      `<style>${WRAPPER_CSS}</style>`, and `WRAPPER_CSS` equals the visual's `STANDALONE_PAGE_CSS`.
//   5. channel-web's page cap (`HTML_COPY_MAX_PAGE_BYTES` in page-download-copy.ts) is the content origin's transform
//      cap (`MAX_HTML_TRANSFORM_BYTES`): Download all counts a page over it as 0, since such a page is left out
//      (TASK-1287), and the Files tab, file chips and `/api/files` refuse it with a 413 (TASK-1300). The two caps are
//      the same number, written as a product of integers.
// A pattern that stops matching is a problem, never a pass: a source that moved shape is reported as such.
//
// `checkDrift(sources)` is pure, and the cases below feed it drifted copies of the real sources, so the guard
// proves it can fail without anyone editing a tracked file.
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => readFileSync(join(REPO_ROOT, rel), 'utf8');

const FILES = {
  preview: 'packages/channel-web/src/components/workspace/ArtifactPreview.tsx',
  visualDoc: 'packages/channel-web/src/components/workspace/visual/visual-doc.ts',
  origin: 'packages/attachments/src/artifacts/content-origin.ts',
  pageCopy: 'packages/channel-web/src/server/page-download-copy.ts',
};

/** The value of `const <name> = '<literal>'` or `"<literal>"` (exported or not), or null if it is not that shape. */
function literalOf(source, name) {
  const m = new RegExp(`^(?:export )?const ${name} =\\s*(?:'([^']*)'|"([^"]*)");`, 'm').exec(source);
  return m === null ? null : (m[1] ?? m[2] ?? '');
}

/** The value of `const <name> = <int> * <int> ...;` (exported or not), or null if it is not that shape. */
function productOf(source, name) {
  const m = new RegExp(`^(?:export )?const ${name} = (\\d+(?: \\* \\d+)*);`, 'm').exec(source);
  return m === null ? null : m[1].split(' * ').reduce((n, f) => n * Number(f), 1);
}

/** The opening `<iframe ...>` tag of the app's preview, as written, or null. */
function iframeTag(source) {
  const m = /<iframe\b[^>]*>/s.exec(source);
  return m === null ? null : m[0];
}

/** The source text of `topLevelWrapper`, or null if the function is gone. */
function wrapperSource(source) {
  const start = source.indexOf('export function topLevelWrapper(');
  if (start === -1) return null;
  const end = source.indexOf('\n}\n', start);
  return end === -1 ? null : source.slice(start, end);
}

/** The source text of `downloadPage`, or null if the function is gone. */
function downloadPageSource(source) {
  const start = source.indexOf('export function downloadPage(');
  if (start === -1) return null;
  const end = source.indexOf('\n}\n', start);
  return end === -1 ? null : source.slice(start, end);
}

/**
 * Every way the four sources disagree, as readable lines; empty means they are in step.
 * @param {{ preview: string; visualDoc: string; origin: string; pageCopy: string }} src
 * @returns {string[]}
 */
export function checkDrift(src) {
  const problems = [];
  const need = (what, value) => {
    if (value === null) problems.push(`${what}: no longer matches the shape this guard reads; update the guard with the source`);
    return value;
  };

  const appSandbox = need('ArtifactPreview.tsx IFRAME_SANDBOX', literalOf(src.preview, 'IFRAME_SANDBOX'));
  const appAllow = need('visual-doc.ts UNTRUSTED_FRAME_ALLOW', literalOf(src.visualDoc, 'UNTRUSTED_FRAME_ALLOW'));
  const wrapSandbox = need('content-origin.ts WRAPPER_FRAME_SANDBOX', literalOf(src.origin, 'WRAPPER_FRAME_SANDBOX'));
  const wrapAllow = need('content-origin.ts WRAPPER_FRAME_ALLOW', literalOf(src.origin, 'WRAPPER_FRAME_ALLOW'));
  if (appSandbox === '' || appAllow === '') problems.push("the app's frame strings are empty");
  if (appSandbox !== null && wrapSandbox !== null && appSandbox !== wrapSandbox) {
    problems.push(`sandbox differs: app ${JSON.stringify(appSandbox)} vs wrapper ${JSON.stringify(wrapSandbox)}`);
  }
  if (appAllow !== null && wrapAllow !== null && appAllow !== wrapAllow) {
    problems.push(`allow differs: app ${JSON.stringify(appAllow)} vs wrapper ${JSON.stringify(wrapAllow)}`);
  }

  // The app's iframe uses the constants, whole and unmodified.
  const tag = need('ArtifactPreview.tsx <iframe> tag', iframeTag(src.preview));
  if (tag !== null) {
    if (!/\ssandbox=\{IFRAME_SANDBOX\}/.test(tag)) problems.push("the app's <iframe> no longer has exactly sandbox={IFRAME_SANDBOX}");
    if (!/\sallow=\{UNTRUSTED_FRAME_ALLOW\}/.test(tag)) problems.push("the app's <iframe> no longer has exactly allow={UNTRUSTED_FRAME_ALLOW}");
  }
  if (!/import \{[^}]*\bUNTRUSTED_FRAME_ALLOW\b[^}]*\} from '\.\/visual\/visual-doc';/.test(src.preview)) {
    problems.push("ArtifactPreview.tsx no longer imports UNTRUSTED_FRAME_ALLOW from './visual/visual-doc'");
  }

  // The wrapper's template uses its constants, whole and unmodified.
  const wrapper = need('content-origin.ts topLevelWrapper', wrapperSource(src.origin));
  if (wrapper !== null) {
    if (!wrapper.includes(' sandbox="${WRAPPER_FRAME_SANDBOX}"')) {
      problems.push('the wrapper\'s frame no longer has exactly sandbox="${WRAPPER_FRAME_SANDBOX}"');
    }
    if (!wrapper.includes(' allow="${WRAPPER_FRAME_ALLOW}"')) {
      problems.push('the wrapper\'s frame no longer has exactly allow="${WRAPPER_FRAME_ALLOW}"');
    }
  }

  // The download page's frame uses the same constants and the same CSS.
  const download = need('content-origin.ts downloadPage', downloadPageSource(src.origin));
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

const real = () => ({
  preview: read(FILES.preview),
  visualDoc: read(FILES.visualDoc),
  origin: read(FILES.origin),
  pageCopy: read(FILES.pageCopy),
});

describe('the wrapper page frames an artifact the way the app does', () => {
  it('the app and the wrapper agree, and each really uses its strings', () => {
    expect(checkDrift(real())).toEqual([]);
  });

  describe('the guard can fail (drifted copies of the real sources)', () => {
    const drift = (file, from, to) => {
      const src = real();
      expect(src[file], `the fixture edit needs ${JSON.stringify(from)} in ${file}`).toContain(from);
      return checkDrift({ ...src, [file]: src[file].replace(from, to) });
    };

    it('app sandbox constant changes', () => {
      expect(drift('preview', "'allow-scripts allow-downloads'", "'allow-scripts allow-downloads allow-popups'")).toEqual([
        expect.stringContaining('sandbox differs'),
      ]);
    });
    it('wrapper allow constant changes', () => {
      expect(drift('origin', "geolocation 'none'", "geolocation 'self'")).toEqual([expect.stringContaining('allow differs')]);
    });
    it("only the app's JSX changes (the constants still agree)", () => {
      expect(drift('preview', 'sandbox={IFRAME_SANDBOX}', 'sandbox={`${IFRAME_SANDBOX} allow-popups allow-same-origin`}')).toEqual([
        expect.stringContaining('sandbox={IFRAME_SANDBOX}'),
      ]);
      expect(drift('preview', 'allow={UNTRUSTED_FRAME_ALLOW}', 'allow="camera \'none\'"')).toEqual([
        expect.stringContaining('allow={UNTRUSTED_FRAME_ALLOW}'),
      ]);
    });
    it('the app stops importing UNTRUSTED_FRAME_ALLOW from visual-doc', () => {
      expect(drift('preview', "from './visual/visual-doc';", "from './elsewhere';")).toEqual([
        expect.stringContaining('no longer imports UNTRUSTED_FRAME_ALLOW'),
      ]);
    });
    it("only the wrapper's template changes (the constants still agree)", () => {
      expect(drift('origin', 'sandbox="${WRAPPER_FRAME_SANDBOX}"', 'sandbox="allow-scripts allow-same-origin"')).toEqual([
        expect.stringContaining('WRAPPER_FRAME_SANDBOX'),
      ]);
      expect(drift('origin', 'allow="${WRAPPER_FRAME_ALLOW}"', 'allow=""')).toEqual([expect.stringContaining('WRAPPER_FRAME_ALLOW')]);
    });
    it("only the download page's frame changes (the constants still agree)", () => {
      expect(drift('origin', '<iframe sandbox="${WRAPPER_FRAME_SANDBOX}"', '<iframe sandbox="allow-scripts"')).toEqual([
        expect.stringContaining('download page'),
      ]);
    });
    it('the download page loses its function', () => {
      expect(drift('origin', 'export function downloadPage(', 'export function downloadCopyPage(')).toEqual(
        expect.arrayContaining([expect.stringContaining('downloadPage: no longer matches')]),
      );
    });
    it("the visual's page CSS changes", () => {
      expect(drift('visualDoc', 'iframe{display:block;border:0;', 'iframe{display:inline;border:0;')).toEqual([
        expect.stringContaining('page CSS differs'),
      ]);
    });
    it("channel-web's HTML copy cap and the content origin's transform cap differ", () => {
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
    it('a source that moved shape is reported, not passed', () => {
      expect(drift('preview', 'const IFRAME_SANDBOX =', 'const IFRAME_SANDBOX: string =')).toEqual(
        expect.arrayContaining([expect.stringContaining('IFRAME_SANDBOX: no longer matches')]),
      );
      expect(drift('visualDoc', 'export const UNTRUSTED_FRAME_ALLOW =', 'export const UNTRUSTED_FRAME_ALLOW = [].join() ||')).toEqual(
        expect.arrayContaining([expect.stringContaining('UNTRUSTED_FRAME_ALLOW: no longer matches')]),
      );
      expect(drift('origin', 'export function topLevelWrapper(', 'export function topLevel(')).toEqual(
        expect.arrayContaining([expect.stringContaining('topLevelWrapper: no longer matches')]),
      );
    });
  });
});
