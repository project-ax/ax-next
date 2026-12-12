import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { BundleReviewDialog } from '../BundleReviewDialog';
import type { CatalogRequest } from '@ax/skills';

vi.mock('@/lib/catalog', () => ({ decideCatalogRequest: vi.fn() }));
vi.mock('@/lib/skills', () => ({ getSkillOrNull: vi.fn() }));
import { decideCatalogRequest } from '@/lib/catalog';
import { getSkillOrNull } from '@/lib/skills';
const mockDecide = vi.mocked(decideCatalogRequest);
const mockGetOrNull = vi.mocked(getSkillOrNull);

const SHARE_REQ: CatalogRequest = {
  requestId: 'r1',
  kind: 'share',
  skillId: 'linear',
  requestedByUserId: 'u1',
  sourceOwnerUserId: 'u1',
  status: 'pending',
  description: 'Linear.',
  createdAt: '2026-05-26T00:00:00.000Z',
  manifestYaml: 'name: linear\ndescription: Linear.\nversion: 1\n',
  bodyMd: '# linear v2\n',
  files: [{ path: 'scripts/q.py', contents: 'print(2)' }],
};

const COLD_REQ: CatalogRequest = {
  requestId: 'r2',
  kind: 'cold-start',
  skillId: 'jira',
  requestedByUserId: 'u2',
  sourceOwnerUserId: null,
  status: 'pending',
  description: 'I needed Jira.',
  createdAt: '2026-05-26T00:00:00.000Z',
  manifestYaml: null,
  bodyMd: null,
  files: [],
};

describe('BundleReviewDialog', () => {
  beforeEach(() => vi.resetAllMocks());

  it('shows a new-skill share bundle (no existing catalog version)', async () => {
    mockGetOrNull.mockResolvedValue(null);
    render(<BundleReviewDialog request={SHARE_REQ} onClose={vi.fn()} onDecided={vi.fn()} />);
    expect(await screen.findByText('scripts/q.py')).toBeTruthy();
    // a brand-new file is marked "added"
    expect(screen.getAllByText(/added/i).length).toBeGreaterThan(0);
  });

  it('a failed bundle read offers Try again, which reads it again', async () => {
    mockGetOrNull.mockRejectedValueOnce(new Error('catalog-down'));
    mockGetOrNull.mockResolvedValueOnce(null);
    render(<BundleReviewDialog request={SHARE_REQ} onClose={vi.fn()} onDecided={vi.fn()} />);
    await screen.findByText('catalog-down');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('scripts/q.py')).toBeTruthy();
    expect(mockGetOrNull).toHaveBeenCalledTimes(2);
  });

  it('admits a share request', async () => {
    mockGetOrNull.mockResolvedValue(null);
    mockDecide.mockResolvedValue({ admitted: true, skillId: 'linear' });
    const onDecided = vi.fn();
    render(<BundleReviewDialog request={SHARE_REQ} onClose={vi.fn()} onDecided={onDecided} />);
    fireEvent.click(await screen.findByRole('button', { name: /^approve$/i }));
    await waitFor(() => expect(mockDecide).toHaveBeenCalledWith('r1', 'admit'));
    await waitFor(() => expect(onDecided).toHaveBeenCalled());
  });

  it('disables Admit for a cold-start request (nothing to promote)', async () => {
    render(<BundleReviewDialog request={COLD_REQ} onClose={vi.fn()} onDecided={vi.fn()} />);
    const admit = (await screen.findByRole('button', { name: /^approve$/i })) as HTMLButtonElement;
    expect(admit.disabled).toBe(true);
    // reject is available
    expect((screen.getByRole('button', { name: /^reject$/i }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it('keeps Admit disabled while the bundle diff is still loading', async () => {
    // getSkillOrNull never resolves → entries stays null (loading).
    mockGetOrNull.mockReturnValue(new Promise(() => {}));
    render(<BundleReviewDialog request={SHARE_REQ} onClose={vi.fn()} onDecided={vi.fn()} />);
    const admit = (await screen.findByRole('button', { name: /^approve$/i })) as HTMLButtonElement;
    expect(admit.disabled).toBe(true);
    // The loading state is shown, not a reviewable diff.
    expect(screen.getByText(/loading bundle/i)).toBeTruthy();
  });

  it('keeps Admit disabled if the current-version fetch fails (un-reviewable)', async () => {
    mockGetOrNull.mockRejectedValue(new Error('skills API 500'));
    render(<BundleReviewDialog request={SHARE_REQ} onClose={vi.fn()} onDecided={vi.fn()} />);
    // The error surfaces and Admit stays disabled — no admitting un-reviewed bytes.
    await waitFor(() => expect(screen.getByText(/skills API 500/)).toBeTruthy());
    expect((screen.getByRole('button', { name: /^approve$/i }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it('shows a submitted file even when its path is a magic key (__proto__)', async () => {
    // `__proto__` is a valid bundle path that catalog:admit promotes verbatim;
    // it must appear in the review diff, not be silently hidden by a plain-{}
    // prototype setter. (Regression for the null-prototype-map fix.)
    mockGetOrNull.mockResolvedValue(null);
    render(
      <BundleReviewDialog
        request={{
          ...SHARE_REQ,
          files: [{ path: '__proto__', contents: 'sneaky payload' }],
        }}
        onClose={vi.fn()}
        onDecided={vi.fn()}
      />,
    );
    expect(await screen.findByText('__proto__')).toBeTruthy();
  });

  it('wires aria-describedby to a description (no Radix a11y warning)', async () => {
    mockGetOrNull.mockResolvedValue(null);
    render(<BundleReviewDialog request={SHARE_REQ} onClose={vi.fn()} onDecided={vi.fn()} />);
    const dialog = await screen.findByRole('dialog');
    const describedBy = dialog.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    // The referenced element exists and carries the request description, so AT
    // users get a real description rather than the warning being silenced.
    const desc = document.getElementById(describedBy!);
    expect(desc).not.toBeNull();
    expect(desc?.textContent).toContain('Linear.');
  });

  it('renders untrusted submitted contents as escaped text (no HTML injection)', async () => {
    mockGetOrNull.mockResolvedValue(null);
    render(
      <BundleReviewDialog
        request={{
          ...SHARE_REQ,
          files: [{ path: 'evil.txt', contents: '<img src=x onerror=alert(1)>' }],
        }}
        onClose={vi.fn()}
        onDecided={vi.fn()}
      />,
    );
    expect(await screen.findByText(/<img src=x onerror=alert\(1\)>/)).toBeTruthy();
    expect(document.querySelector('img')).toBeNull();
  });

  describe('on the package FormDialog (S6b-1)', () => {
    const approve = (scope: HTMLElement = document.body) =>
      within(scope).getByRole('button', { name: /^approve$/i }) as HTMLButtonElement;

    it('Approve is disabled while the diff loads and after a load error, and enabled once it has loaded', async () => {
      // The review gate: no admitting bytes the reviewer has not seen.
      let finishLoad!: (v: null) => void;
      mockGetOrNull.mockReturnValueOnce(new Promise((resolve) => { finishLoad = resolve; }));
      const { unmount } = render(<BundleReviewDialog request={SHARE_REQ} onClose={vi.fn()} onDecided={vi.fn()} />);
      await screen.findByText(/loading bundle/i);
      expect(approve()).toBeDisabled();
      finishLoad(null);
      await screen.findByText('scripts/q.py');
      await waitFor(() => expect(approve()).toBeEnabled());
      unmount();

      mockGetOrNull.mockRejectedValueOnce(new Error('catalog-down'));
      render(<BundleReviewDialog request={SHARE_REQ} onClose={vi.fn()} onDecided={vi.fn()} />);
      await screen.findByText('catalog-down');
      expect(approve()).toBeDisabled();
      fireEvent.submit(approve().closest('form')!);
      expect(mockDecide).not.toHaveBeenCalled();
    });

    it('Reject asks first ("Reject <skill>?"), and confirming rejects once and calls onDecided', async () => {
      mockGetOrNull.mockResolvedValue(null);
      mockDecide.mockResolvedValue({ admitted: false });
      const onDecided = vi.fn();
      render(<BundleReviewDialog request={SHARE_REQ} onClose={vi.fn()} onDecided={onDecided} />);
      await screen.findByText('scripts/q.py');
      fireEvent.click(screen.getByRole('button', { name: /^reject$/i }));
      const confirm = await screen.findByRole('dialog', { name: 'Reject Linear?' });
      expect(
        within(confirm).getByText("It leaves the review queue, and nothing is added to your organisation's catalog."),
      ).toBeInTheDocument();
      // Nothing is sent until the reviewer confirms.
      expect(mockDecide).not.toHaveBeenCalled();
      fireEvent.click(within(confirm).getByRole('button', { name: 'Reject' }));
      fireEvent.click(within(confirm).getByRole('button', { name: 'Reject' }));
      await waitFor(() => expect(onDecided).toHaveBeenCalledTimes(1));
      expect(mockDecide).toHaveBeenCalledTimes(1);
      expect(mockDecide).toHaveBeenCalledWith('r1', 'reject');
    });

    it('a failed approve shows the error in the dialog', async () => {
      mockGetOrNull.mockResolvedValue(null);
      mockDecide.mockRejectedValue(new Error('catalog write failed'));
      const onDecided = vi.fn();
      render(<BundleReviewDialog request={SHARE_REQ} onClose={vi.fn()} onDecided={onDecided} />);
      await screen.findByText('scripts/q.py');
      await waitFor(() => expect(approve()).toBeEnabled());
      fireEvent.click(approve());
      const dialog = screen.getByRole('dialog', { name: /Review shared skill/ });
      expect(await within(dialog).findByRole('alert')).toHaveTextContent('catalog write failed');
      expect(onDecided).not.toHaveBeenCalled();
      // A decide failure does not block a retry: the bytes were seen.
      expect(approve()).toBeEnabled();
    });

    it('Escape while approving does nothing', async () => {
      mockGetOrNull.mockResolvedValue(null);
      let finish!: () => void;
      mockDecide.mockReturnValue(new Promise((resolve) => { finish = () => resolve({ admitted: true, skillId: 'linear' }); }));
      const onClose = vi.fn();
      const onDecided = vi.fn();
      render(<BundleReviewDialog request={SHARE_REQ} onClose={onClose} onDecided={onDecided} />);
      await screen.findByText('scripts/q.py');
      await waitFor(() => expect(approve()).toBeEnabled());
      fireEvent.click(approve());
      await waitFor(() => expect(approve()).toHaveAttribute('aria-busy', 'true'));
      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
      expect(onClose).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
      finish();
      await waitFor(() => expect(onDecided).toHaveBeenCalledTimes(1));
    });

    it('Escape in the Reject confirm closes only the confirm', async () => {
      mockGetOrNull.mockResolvedValue(null);
      const onClose = vi.fn();
      render(<BundleReviewDialog request={SHARE_REQ} onClose={onClose} onDecided={vi.fn()} />);
      await screen.findByText('scripts/q.py');
      fireEvent.click(screen.getByRole('button', { name: /^reject$/i }));
      const confirm = await screen.findByRole('dialog', { name: 'Reject Linear?' });
      fireEvent.keyDown(confirm, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Reject Linear?' })).toBeNull());
      expect(onClose).not.toHaveBeenCalled();
      expect(screen.getByRole('dialog', { name: /Review shared skill/ })).toBeInTheDocument();
      expect(mockDecide).not.toHaveBeenCalled();
    });
  });

  /**
   * TASK-343 / audit D10 — the review dialog's own copy.
   */
  describe('review copy (TASK-343)', () => {
    it('titles by a readable name and says how far approval reaches', async () => {
      render(
        <BundleReviewDialog request={SHARE_REQ} onClose={vi.fn()} onDecided={vi.fn()} />,
      );
      // "Review share request: linear" put a wire enum and a slug in a heading.
      expect(await screen.findByText(/Review shared skill: Linear/)).toBeTruthy();
      // "Admit" gave no clue the decision is org-wide rather than personal —
      // the single fact a reviewer needs before pressing it.
      expect(
        screen.getByText(/organisation's catalog, where anyone here can install it/i),
      ).toBeTruthy();
    });

    it('no longer points at the Catalog tab, which was removed from the nav', async () => {
      // TASK-125 deleted that tab. The instruction outlived the surface.
      render(
        <BundleReviewDialog request={COLD_REQ} onClose={vi.fn()} onDecided={vi.fn()} />,
      );
      expect(await screen.findByText(/nothing to review yet/i)).toBeTruthy();
      expect(screen.queryByText(/Catalog tab/i)).toBeNull();
      expect(screen.getByText(/Add to workspace/)).toBeTruthy();
    });
  });
});
