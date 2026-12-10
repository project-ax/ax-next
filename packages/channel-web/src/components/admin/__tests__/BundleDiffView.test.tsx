import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { BundleDiffView } from '../BundleDiffView';
import type { BundleFileEntry } from '@/lib/bundle-diff';

// A class that hides part of what it holds: an ellipsis, a line clamp or a clip, under any variant prefix.
const CLIPS = /(^|\s)(?:[a-z-]+:)*(ax-)?(truncate|line-clamp-\S+|overflow-hidden|overflow-clip|text-ellipsis)(\s|$)/;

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
    // Nothing in the file's frame cuts any of it off: not the path, not a wrapper around it. Any variant prefix counts.
    // The status badge is the one exception: its label is one of four fixed words, and truncates only to fit a
    // narrow badge (the next test keeps it whole by wrapping it under the path).
    const badge = screen.getByText('modified').parentElement;
    for (const el of container.querySelectorAll('*')) {
      if (badge?.contains(el)) continue;
      expect(el.getAttribute('class') ?? '').not.toMatch(CLIPS);
    }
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
});
