/**
 * The permission and grant lines keep third-party words wrapping (S8-3, C10).
 *
 * A tool name, a hostname, a server's name or a skill's id is somebody else's text, and it can be one long unbroken run.
 * In an `Inline` child it cannot shrink (the row gives its children no `min-width: 0`), so it runs off the panel and an
 * `overflow-hidden` ancestor clips it: a clipped hostname is a spoofing aid. So these words sit in block `Text`s that
 * break long words (`ax-break-words`), never inside a flex row.
 */
import { describe, expect, it } from 'vitest';
import { render, within } from '@testing-library/react';
import { GrantLine, PermissionLine } from '../bits';
import { mcpRow, siteGrant } from './rail-fixture';

/** Every element whose own text matches `s`, except the ones inside a button (a package part's trigger repeats it). */
function textHolders(root: HTMLElement, s: string): HTMLElement[] {
  return within(root)
    .getAllByText(new RegExp(s))
    .filter((el) => el.closest('button') === null);
}

function expectWraps(root: HTMLElement, s: string): void {
  const holders = textHolders(root, s);
  expect(holders.length, `no text holds ${s.slice(0, 20)}…`).toBeGreaterThan(0);
  for (const el of holders) {
    for (let up = el.parentElement; up !== null && up !== root.parentElement; up = up.parentElement) {
      expect(up.matches('.ax-flex-row'), `${s.slice(0, 20)}… sits in a flex row`).toBe(false);
    }
    const p = el.closest('p');
    expect(p, `${s.slice(0, 20)}… is not in a paragraph`).not.toBeNull();
    expect(p?.classList.contains('ax-break-words')).toBe(true);
  }
}

describe('PermissionLine', () => {
  it('a long tool name, provenance id and server name wrap in their own words, never in a flex row', () => {
    const label = 'mcp.' + 'x'.repeat(120);
    const source = 'mcp:' + 'y'.repeat(120);
    const theirName = 'z'.repeat(60);
    const { container, getByLabelText, getByRole } = render(
      <PermissionLine
        row={mcpRow({ mechanicalLabel: label, source, theirName, theirDescription: 'Does a thing' })}
      />,
    );
    const root = container.firstElementChild as HTMLElement;
    for (const s of [label, source, theirName]) expectWraps(root, s);
    expect(getByLabelText('Asks you first')).toBeTruthy();
    expect(getByRole('img', { name: 'Asks you first' })).toBeTruthy();
  });
});

describe('GrantLine', () => {
  it('a long hostname and the id it was granted for wrap in their own words, never in a flex row', () => {
    const label = 'a'.repeat(40) + '.' + 'b'.repeat(80) + '.example';
    const id = 'skill-' + 'c'.repeat(100);
    const { container, getByLabelText, getByRole } = render(
      <GrantLine
        row={siteGrant({ label, grantedFor: { kind: 'skill', id } })}
        busy={false}
        onRevoke={() => {}}
        landOn={() => null}
      />,
    );
    const root = container.firstElementChild as HTMLElement;
    for (const s of [label, id]) expectWraps(root, s);
    expect(getByLabelText('Allowed')).toBeTruthy();
    expect(getByRole('img', { name: 'Allowed' })).toBeTruthy();
  });
});

describe('the verdict marks', () => {
  it('are images named for what the verdict does, "Never" included', () => {
    const { getByRole } = render(<PermissionLine row={mcpRow({ verdict: 'deny' } as never)} />);
    expect(getByRole('img', { name: 'Never' })).toBeTruthy();
  });
});
