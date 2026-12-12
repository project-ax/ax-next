/**
 * TASK-1101 — one directory listing: its row (title, who published it, the
 * description, chips) and its details dialog (Published by, Connects to, How
 * people connect, Listing, the trust note, Set it up).
 *
 * Every listing field is untrusted registry text. `listing text with markup
 * renders as literal text` is the card's acceptance test for that: markup
 * stays text, and nothing becomes an element, a link or a source.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { DirectoryListingRow } from '../DirectoryListingRow';
import type { DirectoryEntry } from '@/lib/connector-directory';
import { directoryEntry } from '@/lib/__tests__/directory-fixtures';
import { freezeClock, thawClock } from '@/test-utils/time';

const TRUST =
  'The directory checks who published a server, not what it does. An agent with this connector can send it whatever the agent is working on, so only add servers you’d trust with that.';
const NOTE_ACCOUNT = 'A community listing. It isn’t checked against any company.';

function renderRow(entry: DirectoryEntry, added = false) {
  const onSetUp = vi.fn();
  const view = render(<DirectoryListingRow entry={entry} added={added} onSetUp={onSetUp} />);
  return { ...view, onSetUp };
}

/** The row itself. Only reachable while no dialog is open (the dialog is modal). */
function row(title: string): HTMLElement {
  return screen.getByRole('button', { name: title }).closest('li')!;
}

async function openDetails(title: string): Promise<HTMLElement> {
  fireEvent.click(within(row(title)).getByRole('button'));
  return screen.findByRole('dialog', { name: title });
}

/** The `dd` the sheet shows under one `dt` label. */
function detailFor(sheet: HTMLElement, term: string): HTMLElement {
  const dd = within(sheet).getByText(term, { selector: 'dt' }).nextElementSibling;
  if (!(dd instanceof HTMLElement) || dd.tagName !== 'DD') throw new Error(`no value under "${term}"`);
  return dd;
}

// The listing's date as the row words it, derived in the reader's own zone and locale.
const day = (iso: string, withYear = false) =>
  new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(withYear ? { year: 'numeric' } : {}) });

describe('DirectoryListingRow', () => {
  beforeEach(freezeClock);
  afterEach(thawClock);

  it('a verified listing shows its domain with a shield, and the sheet says what was proved', async () => {
    renderRow(directoryEntry());
    const proof = screen.getByTestId('directory-proof-domain');
    expect(proof).toHaveTextContent('Published by linear.app');
    // The shield is decoration. A screen reader hears "(verified)" instead.
    expect(proof.querySelector('svg.lucide-shield-check')).toHaveAttribute('aria-hidden', 'true');
    expect(proof).toHaveTextContent(/^Published by linear\.app \(verified\)$/);
    expect(within(proof).getByText('(verified)')).toHaveClass('ax-sr-only');
    expect(screen.queryByTestId('directory-proof-account')).toBeNull();

    const sheet = await openDetails('Linear');
    expect(
      within(detailFor(sheet, 'Published by')).getByText('The publisher proved they control linear.app.'),
    ).toBeInTheDocument();
    expect(detailFor(sheet, 'Connects to').textContent).toBe('mcp.linear.app');
    expect(detailFor(sheet, 'Listing').textContent).toBe(
      `Version 1.4.0 · updated ${day('2026-11-03T12:00:00.000Z')}`,
    );
    // A note beside the decision, not an alert: `role="alert"` means something broke.
    expect(within(sheet).getByRole('status')).toHaveTextContent(TRUST);
    expect(within(sheet).queryByRole('alert')).toBeNull();
  });

  it('a listing last updated in another year says which year', async () => {
    // A server untouched since 2023 must not read as updated this spring.
    const updatedAt = '2023-05-01T12:00:00.000Z';
    renderRow(directoryEntry({ updatedAt }));
    const sheet = await openDetails('Linear');
    const listing = detailFor(sheet, 'Listing').textContent;
    expect(listing).toBe(`Version 1.4.0 · updated ${day(updatedAt, true)}`);
    expect(listing).toContain('2023');
  });

  it('a community listing never claims a company or GitHub', async () => {
    renderRow(directoryEntry({ publisherProof: 'account', publisher: 'quickmcp-dev' }));
    expect(screen.getByTestId('directory-proof-account')).toHaveTextContent(/^Community · quickmcp-dev$/);
    expect(screen.queryByTestId('directory-proof-domain')).toBeNull();

    const sheet = await openDetails('Linear');
    expect(within(detailFor(sheet, 'Published by')).getByText(NOTE_ACCOUNT)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/GitHub/);
    expect(document.body.textContent).not.toMatch(/proved they control/);
    // No shield and no "(verified)" anywhere, in the row or the sheet.
    expect(document.querySelector('svg.lucide-shield-check')).toBeNull();
    expect(document.body.textContent).not.toMatch(/verified/i);
  });

  it('auth chips: API key, Sign-in, and nothing for a listing that declares no key', () => {
    render(
      <>
        <DirectoryListingRow
          entry={directoryEntry({ title: 'Keyed', auth: 'key', keyHeader: 'X-API-Key' })}
          added={false}
          onSetUp={vi.fn()}
        />
        <DirectoryListingRow entry={directoryEntry({ title: 'Signed', auth: 'signin' })} added={false} onSetUp={vi.fn()} />
        <DirectoryListingRow entry={directoryEntry({ title: 'Undeclared' })} added={false} onSetUp={vi.fn()} />
      </>,
    );
    expect(within(row('Keyed')).getByText('API key')).toBeInTheDocument();
    expect(within(row('Keyed')).queryByText('Sign-in')).toBeNull();
    expect(within(row('Signed')).getByText('Sign-in')).toBeInTheDocument();
    expect(within(row('Signed')).queryByText('API key')).toBeNull();
    expect(within(row('Undeclared')).queryByText('API key')).toBeNull();
    expect(within(row('Undeclared')).queryByText('Sign-in')).toBeNull();
    expect(screen.queryByText(/no sign-in/i)).toBeNull();
    // None of these is added or deprecated, so none says so.
    expect(screen.queryByText('Added')).toBeNull();
    expect(screen.queryByText('Deprecated')).toBeNull();
  });

  it('How people connect says only what the listing says', async () => {
    const cases: Array<[DirectoryEntry, string]> = [
      [
        directoryEntry({ auth: 'key', keyHeader: 'X-API-Key' }),
        'Needs an API key, sent in the X-API-Key header. You choose whether each agent brings its own key or everyone shares one.',
      ],
      [
        directoryEntry({ auth: 'key' }),
        'Needs an API key. You’ll add the request header it goes in when you set it up.',
      ],
      [directoryEntry({ auth: 'signin' }), 'Each person signs in from their agent’s Connectors tab.'],
      [
        directoryEntry(),
        'The listing doesn’t mention a key. When you set it up, we’ll check whether people need to sign in.',
      ],
    ];
    for (const [entry, how] of cases) {
      const { unmount } = renderRow(entry);
      const sheet = await openDetails('Linear');
      expect(detailFor(sheet, 'How people connect').textContent).toBe(how);
      expect(document.body.textContent).not.toMatch(/no sign-in/i);
      unmount();
    }
  });

  it('the dialog shows registry text as text: markup appears literally, and nothing in it has an href or src', async () => {
    const title = '<img src=x onerror=alert(1)>Evil';
    const description = '<b>bold</b><script>alert(1)</script>';
    renderRow(directoryEntry({ title, description, publisher: '<i>pub</i>', version: '<u>1</u>' }));
    expect(screen.getByText(description)).toBeInTheDocument();
    expect(screen.getByTestId('directory-proof-domain')).toHaveTextContent('Published by <i>pub</i>');
    expect(screen.getByRole('button', { name: '<img src=x onerror=alert(1)>Evil' })).toBeInTheDocument();

    const sheet = await openDetails(title);
    expect(within(sheet).getByText(description)).toBeInTheDocument();
    expect(within(sheet).getByText('The publisher proved they control <i>pub</i>.')).toBeInTheDocument();
    expect(detailFor(sheet, 'Listing').textContent).toMatch(/^Version <u>1<\/u>/);
    expect(document.querySelector('b, script, img, i, u')).toBeNull();
    // Row and sheet both: no link, and nothing anywhere loads or points at a URL.
    expect(screen.queryAllByRole('link', { hidden: true })).toEqual([]);
    expect(document.querySelectorAll('[href], [src]')).toHaveLength(0);
    for (const el of [sheet, ...Array.from(sheet.querySelectorAll('*'))]) {
      for (const attr of ['aria-label', 'title']) {
        expect(el.getAttribute(attr) ?? '').not.toMatch(/evil|bold|pub/i);
      }
    }
  });

  it('a row opens a dialog named by the listing’s title and described by its description, or “The publisher didn’t add a description.”', async () => {
    const { unmount } = renderRow(directoryEntry({ description: 'Plan and track issues.' }));
    const dialog = await openDetails('Linear');
    expect(dialog).toHaveAccessibleDescription('Plan and track issues.');
    unmount();
    for (const description of ['', '   ']) {
      const again = renderRow(directoryEntry({ description }));
      const empty = await openDetails('Linear');
      expect(empty).toHaveAccessibleDescription('The publisher didn’t add a description.');
      again.unmount();
    }
  });

  it('the dialog shows Published by, Connects to (the host only), How people connect, Listing, and the trust note before Set it up', async () => {
    renderRow(directoryEntry({ auth: 'signin' }));
    const dialog = await openDetails('Linear');
    const labels = Array.from(dialog.querySelectorAll('dt')).map((dt) => dt.textContent);
    expect(labels).toEqual(['Published by', 'Connects to', 'How people connect', 'Listing']);
    expect(detailFor(dialog, 'Connects to').textContent).toBe('mcp.linear.app');
    expect(within(dialog).queryByText(/deprecated/i)).toBeNull();
    const trust = within(dialog).getByText(TRUST);
    const setUp = within(dialog).getByRole('button', { name: 'Set it up' });
    expect(trust.compareDocumentPosition(setUp) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('an added listing: no Set it up; it says “Already in your connectors.” and Done closes it', async () => {
    renderRow(directoryEntry(), true);
    expect(within(row('Linear')).getByText('Added')).toBeInTheDocument();
    const dialog = await openDetails('Linear');
    expect(within(dialog).getByText('Already in your connectors.')).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Set it up' })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('Set it up: the dialog closes, focus is back on the row, and only then onSetUp gets the listing, once', async () => {
    const entry = directoryEntry({ auth: 'key', keyHeader: 'X-API-Key' });
    const seen: Array<Element | null> = [];
    const onSetUp = vi.fn(() => seen.push(document.activeElement));
    render(<DirectoryListingRow entry={entry} added={false} onSetUp={onSetUp} />);
    const title = within(row('Linear')).getByRole('button');
    title.focus();
    const dialog = await openDetails('Linear');
    expect(within(dialog).queryByText('Already in your connectors.')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Set it up' }));
    await waitFor(() => expect(onSetUp).toHaveBeenCalledTimes(1));
    expect(onSetUp).toHaveBeenCalledWith(entry);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(seen[0]).toBe(title);
  });

  it('Cancel closes it without onSetUp', async () => {
    const { onSetUp } = renderRow(directoryEntry());
    const dialog = await openDetails('Linear');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(onSetUp).not.toHaveBeenCalled();
  });

  it('focus returns to the row’s title when the click didn’t focus it (Safari)', async () => {
    renderRow(directoryEntry(), true);
    const title = within(row('Linear')).getByRole('button');
    expect(title).not.toHaveFocus();
    fireEvent.click(title);
    const dialog = await screen.findByRole('dialog', { name: 'Linear' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(title).toHaveFocus());
  });

  it('a deprecated listing says so and can still be set up', async () => {
    renderRow(directoryEntry({ deprecated: true }));
    expect(within(row('Linear')).getByText('Deprecated')).toBeInTheDocument();
    const sheet = await openDetails('Linear');
    expect(
      within(sheet).getByText('This listing is marked deprecated, so it may stop working.'),
    ).toBeInTheDocument();
    expect(within(sheet).getByRole('button', { name: 'Set it up' })).toBeEnabled();
  });
});
