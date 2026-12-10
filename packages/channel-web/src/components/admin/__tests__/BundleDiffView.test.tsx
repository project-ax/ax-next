import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import * as ui from '@project-ax/ui';
import { BundleDiffView } from '../BundleDiffView';
import type { BundleFileEntry } from '@/lib/bundle-diff';
import { hidingParts } from '@/test-utils/hides-content';

// The package's codeRows, wrapped in a spy so a test can count the rows BundleDiffView splits. CodeBlock's own split is
// inside the package and isn't counted.
vi.mock('@project-ax/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@project-ax/ui')>();
  return { ...actual, codeRows: vi.fn(actual.codeRows) };
});

describe('BundleDiffView', () => {
  it('renders the per-file status badge and a real line diff', () => {
    const entries: BundleFileEntry[] = [
      { path: 'a.txt', status: 'modified', before: 'x\ny', after: 'x\nz' },
    ];
    render(<BundleDiffView entries={entries} />);
    expect(screen.getByText('a.txt')).toBeTruthy();
    expect(screen.getByText('modified')).toBeTruthy();
  });

  it('marks removed and added lines in words', () => {
    // The change is never colour alone: each line starts with its marker.
    const entries: BundleFileEntry[] = [
      { path: 'a.txt', status: 'modified', before: 'x\ny', after: 'x\nz' },
    ];
    const { container } = render(<BundleDiffView entries={entries} />);
    expect(
      [...container.querySelectorAll('[data-line]')].map((line) => [line.getAttribute('data-line'), line.textContent]),
    ).toEqual([
      ['same', '  x'],
      ['removed', '- y'],
      ['added', '+ z'],
    ]);
  });

  it('says an unchanged file is unchanged, with no diff box', () => {
    const entries: BundleFileEntry[] = [
      { path: 'same.txt', status: 'unchanged', before: 'x', after: 'x' },
    ];
    const { container } = render(<BundleDiffView entries={entries} />);
    expect(screen.getByText('Unchanged.')).toBeTruthy();
    expect(container.querySelector('pre')).toBeNull();
  });

  it('renders untrusted contents as escaped text (no HTML injection)', () => {
    const entries: BundleFileEntry[] = [
      { path: 'evil.txt', status: 'added', before: null, after: '<img src=x onerror=alert(1)>' },
    ];
    render(<BundleDiffView entries={entries} />);
    expect(screen.getByText(/<img src=x onerror=alert\(1\)>/)).toBeTruthy();
    expect(document.querySelector('img')).toBeNull();
  });

  it('shows the whole path', () => {
    // A path in an untrusted share is the reviewer's only name for the file, and
    // a cut-off one can hide a misleading end.
    const path = 'skills/' + 'a'.repeat(200) + '/SKILL.md';
    const { container } = render(<BundleDiffView entries={[{ path, status: 'modified', before: 'x', after: 'y' }]} />);
    expect(screen.getByText(path).textContent).toBe(path);
    // Nothing in the file's frame cuts or hides any of it: not the path, not the diff, not a wrapper around either.
    // No clip on either axis, no ellipsis or clamp, no visual hiding, no hidden or aria-hidden. The status badge is
    // the one exception: its label is one of four fixed words, and truncates only to fit a narrow badge (the next
    // test keeps it whole by wrapping it under the path).
    const badge = screen.getByText('modified').parentElement;
    expect(badge).not.toBeNull();
    // The exception covers the badge and nothing else: the path is not inside it.
    expect(badge!.contains(screen.getByText(path))).toBe(false);
    expect(container.querySelectorAll('[data-line]').length).toBeGreaterThan(0);
    expect(hidingParts(container, { except: badge })).toEqual([]);
  });

  it('puts the status under a path too long to share its row, rather than squeezing it', () => {
    // In a flex row the badge shrinks with the path beside it (its word cut to
    // "modi…"). A row that wraps moves the badge under the path instead, whole.
    const path = 'skills/' + 'a'.repeat(200) + '/SKILL.md';
    render(<BundleDiffView entries={[{ path, status: 'modified', before: 'x', after: 'y' }]} />);
    const row = screen.getByText(path).parentElement;
    expect(row?.contains(screen.getByText('modified'))).toBe(true);
    expect(row?.classList.contains('ax-flex-wrap')).toBe(true);
  });

  it('caps rendered rows for a line-dense file (no unbounded DOM)', () => {
    // A valid 256 KiB bundle file can be ~hundreds of thousands of newlines.
    // The diff must NOT render one DOM node per line — it caps and shows a
    // truncation notice so the admin tab does not freeze on an untrusted share.
    const huge = Array.from({ length: 50_000 }, (_, i) => `line ${i}`).join('\n');
    const entries: BundleFileEntry[] = [
      { path: 'big.txt', status: 'added', before: null, after: huge },
    ];
    const { container } = render(<BundleDiffView entries={entries} />);
    expect(container.querySelectorAll('[data-line]').length).toBe(500);
    // The 500 rows scroll inside a box of bounded height: they never grow the page.
    const box = container.querySelector('pre')?.classList;
    expect(box?.contains('ax-overflow-y-auto')).toBe(true);
    expect(box?.contains('ax-max-h-code')).toBe(true);
    // A truncation notice tells the reviewer the rest is not shown inline, outside
    // the scroll box, so nobody has to scroll 500 lines to learn there is more.
    expect(screen.getByText(/not shown inline/i).closest('pre')).toBeNull();
  });

  it('caps the rows it draws, not only its diff lines: a file split by other line breaks stays bounded', () => {
    // The diff splits on LF, but the box starts a new row after every mandatory
    // line break: CR, VT, FF, NEL, U+2028 and U+2029 too. A classic Mac file (CR
    // only) or a share of vertical tabs is ONE diff line drawn as many rows, and
    // a 256 KiB one would be a quarter of a million elements.
    const rows = Array.from({ length: 600 }, (_, i) => `row ${i}`);
    const entries: BundleFileEntry[] = [
      { path: 'mac.txt', status: 'added', before: null, after: rows.join('\r') },
      { path: 'tabs.txt', status: 'added', before: null, after: rows.join('\v') },
    ];
    const { container } = render(<BundleDiffView entries={entries} />);
    expect([...container.querySelectorAll('pre')].map((pre) => pre.querySelectorAll('[data-line]').length)).toEqual([
      500, 500,
    ]);
    expect(screen.getAllByText(/100 more lines not shown inline/)).toHaveLength(2);
  });
  it('says exactly how many rows it left out, when the cap falls inside a line of many rows', () => {
    // 300 lines, then one line of 400 rows (split by vertical tabs), then 300 more lines: 1,000 rows. The cap falls
    // inside the long line, after 200 of its rows.
    const head = Array.from({ length: 300 }, (_, i) => `head ${i}`);
    const tabs = Array.from({ length: 400 }, (_, i) => `tab ${i}`).join('\v');
    const tail = Array.from({ length: 300 }, (_, i) => `tail ${i}`);
    const { container } = render(
      <BundleDiffView entries={[{ path: 'mixed.txt', status: 'added', before: null, after: [...head, tabs, ...tail].join('\n') }]} />,
    );
    const rows = [...container.querySelectorAll('[data-line]')];
    expect(rows).toHaveLength(500);
    expect(rows.at(-1)?.textContent).toBe('+ tab 199\v');
    expect(screen.getByText(/not shown inline/).textContent).toContain('… 500 more lines not shown inline');
  });

  it('splits no more rows than it draws: the rest of an untrusted file is only counted', () => {
    // One diff line of 100,001 rows (vertical tabs), as a 200 KB share could send. Splitting it whole would build
    // 100,001 strings to draw 500.
    vi.mocked(ui.codeRows).mockClear();
    render(<BundleDiffView entries={[{ path: 'tabs.txt', status: 'added', before: null, after: 'x\v'.repeat(100_000) + 'end' }]} />);
    const split = vi.mocked(ui.codeRows).mock.results.reduce((n, r) => n + (r.value as readonly string[]).length, 0);
    expect(split).toBe(500);
    expect(screen.getByText(/not shown inline/).textContent).toContain(`… ${(100_001 - 500).toLocaleString()} more lines`);
  });

  it('counts a 50,000-line file exactly', () => {
    const huge = Array.from({ length: 50_000 }, (_, i) => `line ${i}`).join('\n');
    render(<BundleDiffView entries={[{ path: 'big.txt', status: 'added', before: null, after: huge }]} />);
    expect(screen.getByText(/not shown inline/).textContent).toContain(`… ${(49_500).toLocaleString()} more lines`);
  });

  it('says "line" for one row left out', () => {
    render(<BundleDiffView entries={[{ path: 'one.txt', status: 'added', before: null, after: Array.from({ length: 501 }, (_, i) => `r${i}`).join('\n') }]} />);
    expect(screen.getByText(/not shown inline/).textContent).toContain('… 1 more line not shown inline');
  });
});
