/**
 * The artifact viewer and its owner controls: versions + restore, Download,
 * Copy link, and the ⋯ menu (rename, link off / new link, delete).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { setTheme } from '@/lib/theme';
import { WorkspaceApiError, workspaceApi } from '@/lib/workspace-api';
import { saveFromContentOrigin } from '@/lib/file-download';
import { toast } from '@project-ax/ui';
import type { ArtifactDetail } from '@/lib/workspace-types';
import { ArtifactViewer } from '../ArtifactViewer';

vi.mock('@/lib/file-download', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('@/lib/file-download')),
  saveFromContentOrigin: vi.fn(),
}));

vi.mock('@/lib/workspace-api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/lib/workspace-api');
  return {
    ...actual,
    workspaceApi: {
      artifact: vi.fn(),
      artifactText: vi.fn(),
      artifactToken: vi.fn(),
      renameArtifact: vi.fn(),
      restoreArtifact: vi.fn(),
      setArtifactLink: vi.fn(),
      deleteArtifact: vi.fn(),
    },
  };
});

const api = vi.mocked(workspaceApi);
// Local noon, so "2 hr ago" is the same local day in any time zone.
const NOW = new Date(2026, 10, 6, 12, 0).getTime();
const TWO_HR_AGO = new Date(NOW - 2 * 3_600_000).toISOString();

function detail(over: Partial<ArtifactDetail> = {}): ArtifactDetail {
  return {
    artifactId: 'art-1',
    agentId: 'a-quill',
    title: 'Deal tracker',
    mediaType: 'text/html',
    kind: 'web',
    preview: 'html',
    extension: 'HTML',
    currentVersion: 3,
    sizeBytes: 10,
    linkOn: false,
    createdAt: '2026-11-01T00:00:00Z',
    updatedAt: '2026-11-06T10:00:00Z',
    versions: [
      { version: 3, mediaType: 'text/html', sizeBytes: 10, createdAt: TWO_HR_AGO },
      { version: 2, mediaType: 'text/html', sizeBytes: 9, createdAt: '2026-11-05T12:00:00Z' },
      { version: 1, mediaType: 'text/html', sizeBytes: 8, createdAt: '2026-11-01T00:00:00Z' },
    ],
    ...over,
  };
}

function renderViewer() {
  const props = { onBack: vi.fn(), onClose: vi.fn() };
  render(<ArtifactViewer artifactId="art-1" agentName="Quill" {...props} />);
  return props;
}

function openMenu() {
  fireEvent.pointerDown(screen.getByRole('button', { name: 'More actions' }), { button: 0, ctrlKey: false });
}

/** Versions live in the ⋯ menu: open it and choose one. */
async function pickVersion(name: RegExp) {
  openMenu();
  fireEvent.click(await screen.findByRole('menuitemradio', { name }));
}

const writeText = vi.fn(async (_t: string) => {});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  for (const fn of Object.values(api)) vi.mocked(fn).mockReset();
  api.artifact.mockResolvedValue(detail());
  api.artifactToken.mockImplementation(async (_id, v, purpose) => ({
    url: `http://127.0.0.1:9091/${purpose === 'view' ? 'v' : 'd'}/tok-v${v}`,
    expiresAt: '2026-11-06T12:05:00Z',
  }));
  vi.mocked(saveFromContentOrigin).mockReset();
  writeText.mockClear();
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  toast.dismissAll();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const LOOK = expect.stringMatching(/^(light|dark)$/);

describe('ArtifactViewer', () => {
  it('shows the name, the type, and the current version in the frame', async () => {
    renderViewer();
    expect(await screen.findByRole('heading', { name: 'Deal tracker' })).toBeTruthy();
    expect(screen.getByText('Web page · HTML')).toBeTruthy();
    const f = await screen.findByTitle('Deal tracker');
    expect(f.getAttribute('src')).toBe('http://127.0.0.1:9091/v/tok-v3');
    expect(api.artifactToken).toHaveBeenCalledWith('art-1', 3, 'view', LOOK);
  });

  it('versions live in the ⋯ menu, not on the page; picking v1 offers Restore, which restores and reloads', async () => {
    renderViewer();
    await screen.findByTitle('Deal tracker');
    // No version dropdown at the top level, and nothing about restoring while the latest is shown.
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Restore this version' })).toBeNull();
    openMenu();
    const latest = await screen.findByRole('menuitemradio', { name: /^v3 · 2 hr ago/ });
    expect(latest).toBeChecked();
    expect(latest.textContent).toContain('latest');
    fireEvent.keyDown(latest, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());

    await pickVersion(/^v1 · /);
    expect(await screen.findByText(/Viewing v1 · /)).toBeTruthy();
    // A fresh token for the picked version: the frame shows v1.
    await waitFor(() => expect(api.artifactToken).toHaveBeenCalledWith('art-1', 1, 'view', LOOK));
    expect((await screen.findByTitle('Deal tracker')).getAttribute('src')).toBe('http://127.0.0.1:9091/v/tok-v1');

    api.restoreArtifact.mockResolvedValue(detail({ currentVersion: 1 }));
    api.artifact.mockResolvedValue(detail({ currentVersion: 1 }));
    fireEvent.click(screen.getByRole('button', { name: 'Restore this version' }));
    await waitFor(() => expect(api.restoreArtifact).toHaveBeenCalledWith('art-1', 1));
    await waitFor(() => expect(api.artifact).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Restore this version' })).toBeNull());
  });

  it('"Back to latest" leaves an older version and the bar goes away', async () => {
    renderViewer();
    await screen.findByTitle('Deal tracker');
    await pickVersion(/^v1 · /);
    await screen.findByText(/Viewing v1 · /);
    fireEvent.click(screen.getByRole('button', { name: 'Back to latest' }));
    await waitFor(() => expect(screen.queryByText(/Viewing v1 · /)).toBeNull());
    await waitFor(() => expect((screen.getByTitle('Deal tracker')).getAttribute('src')).toBe('http://127.0.0.1:9091/v/tok-v3'));
  });

  it('a view address asks for the app\'s look, and flipping the theme asks again; a download never does', async () => {
    setTheme('dark');
    try {
      renderViewer();
      await screen.findByTitle('Deal tracker');
      expect(api.artifactToken).toHaveBeenCalledWith('art-1', 3, 'view', 'dark');
      act(() => setTheme('light'));
      await waitFor(() => expect(api.artifactToken).toHaveBeenCalledWith('art-1', 3, 'view', 'light'));
      fireEvent.click(screen.getByRole('button', { name: 'Download' }));
      await waitFor(() => expect(api.artifactToken).toHaveBeenCalledWith('art-1', 3, 'download'));
    } finally {
      setTheme('auto');
    }
  });

  it('Download mints a download token and hands it to the browser', async () => {
    renderViewer();
    await screen.findByTitle('Deal tracker');
    fireEvent.click(screen.getByRole('button', { name: 'Download' }));
    await waitFor(() => expect(saveFromContentOrigin).toHaveBeenCalledWith('http://127.0.0.1:9091/d/tok-v3'));
    expect(api.artifactToken).toHaveBeenCalledWith('art-1', 3, 'download');
  });

  it('Copy link ensures the link once and copies <origin>/a/<code>', async () => {
    api.setArtifactLink.mockResolvedValue('A'.repeat(32));
    renderViewer();
    await screen.findByTitle('Deal tracker');
    fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/a/${'A'.repeat(32)}`));
    expect(api.setArtifactLink).toHaveBeenCalledTimes(1);
    expect(api.setArtifactLink).toHaveBeenCalledWith('art-1', 'ensure');
  });

  it('Copy link: when the browser refuses the clipboard, the link is shown to copy by hand', async () => {
    api.setArtifactLink.mockResolvedValue('A'.repeat(32));
    writeText.mockRejectedValueOnce(new DOMException('NotAllowedError'));
    const show = vi.spyOn(toast, 'show');
    renderViewer();
    await screen.findByTitle('Deal tracker');
    fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Your browser wouldn’t let us copy it — here’s the link to copy yourself.')).toBeTruthy();
    const field = within(dialog).getByRole<HTMLInputElement>('textbox', { name: 'Link' });
    expect(field.value).toBe(`${window.location.origin}/a/${'A'.repeat(32)}`);
    expect(field.readOnly).toBe(true);
    // The code never goes into a toast or the console.
    const said = JSON.stringify([show.mock.calls, vi.mocked(console.warn).mock.calls]);
    expect(said).not.toContain('A'.repeat(32));
  });

  it('Copy link starts a ClipboardItem write in the click, before the link exists', async () => {
    const items: Array<Record<string, Promise<Blob>>> = [];
    class FakeClipboardItem {
      constructor(data: Record<string, Promise<Blob>>) {
        items.push(data);
      }
    }
    vi.stubGlobal('ClipboardItem', FakeClipboardItem);
    const write = vi.fn(async (data: FakeClipboardItem[]) => {
      void data;
      await items[0]!['text/plain'];
    });
    Object.defineProperty(navigator, 'clipboard', { value: { writeText, write }, configurable: true });
    let resolveCode!: (c: string) => void;
    api.setArtifactLink.mockReturnValue(new Promise<string | null>((r) => (resolveCode = r)));
    renderViewer();
    await screen.findByTitle('Deal tracker');
    fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
    // Synchronously, in the gesture: the request is still out.
    expect(write).toHaveBeenCalledTimes(1);
    resolveCode('C'.repeat(32));
    const blob = (await items[0]!['text/plain'])!;
    // jsdom's Blob has no .text(); FileReader reads it.
    const text = await new Promise<string>((res) => {
      const r = new FileReader();
      r.onload = () => res(String(r.result));
      r.readAsText(blob);
    });
    expect(text).toBe(`${window.location.origin}/a/${'C'.repeat(32)}`);
    expect(writeText).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('a picked version saved as another type gets Download only, not a preview', async () => {
    api.artifact.mockResolvedValue(
      detail({
        versions: [
          { version: 3, mediaType: 'text/html', sizeBytes: 10, createdAt: TWO_HR_AGO },
          { version: 1, mediaType: 'application/vnd.ms-excel', sizeBytes: 8, createdAt: '2026-11-01T00:00:00Z' },
        ],
      }),
    );
    renderViewer();
    await screen.findByTitle('Deal tracker');
    await pickVersion(/^v1 · /);
    expect(await screen.findByText('We can’t preview this one yet')).toBeTruthy();
    expect(api.artifactToken).not.toHaveBeenCalledWith('art-1', 1, 'view', LOOK);
  });

  it('the menu offers Rename, Turn off link / Get a new link only while on, and Delete with a confirm', async () => {
    renderViewer();
    await screen.findByTitle('Deal tracker');
    openMenu();
    const items = (await screen.findAllByRole('menuitem')).map((i) => i.textContent);
    // Link off: no link controls (the next test covers link on).
    expect(items).toEqual(['Rename…', 'Delete artifact…']);
  });

  it('with the link on: Turn off link confirms in plain words, then turns it off', async () => {
    api.artifact.mockResolvedValue(detail({ linkOn: true }));
    api.setArtifactLink.mockResolvedValue(null);
    renderViewer();
    await screen.findByTitle('Deal tracker');
    openMenu();
    const items = (await screen.findAllByRole('menuitem')).map((i) => i.textContent);
    expect(items).toEqual(['Rename…', 'Turn off link…', 'Get a new link…', 'Delete artifact…']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Turn off link…' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/Anyone using the old link will lose access right away\./)).toBeTruthy();
    expect(api.setArtifactLink).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Turn off link' }));
    await waitFor(() => expect(api.setArtifactLink).toHaveBeenCalledWith('art-1', 'off'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    openMenu();
    expect((await screen.findAllByRole('menuitem')).map((i) => i.textContent)).toEqual([
      'Rename…',
      'Delete artifact…',
    ]);
  });

  it('Get a new link confirms, rotates, and copies the new link', async () => {
    api.artifact.mockResolvedValue(detail({ linkOn: true }));
    api.setArtifactLink.mockResolvedValue('B'.repeat(32));
    renderViewer();
    await screen.findByTitle('Deal tracker');
    openMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Get a new link…' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/Anyone using the old link will lose access right away\./)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Get a new link' }));
    await waitFor(() => expect(api.setArtifactLink).toHaveBeenCalledWith('art-1', 'rotate'));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/a/${'B'.repeat(32)}`));
  });

  it('Get a new link: when the clipboard refuses, the new link is shown to copy by hand', async () => {
    api.artifact.mockResolvedValue(detail({ linkOn: true }));
    api.setArtifactLink.mockResolvedValue('B'.repeat(32));
    writeText.mockRejectedValueOnce(new DOMException('NotAllowedError'));
    renderViewer();
    await screen.findByTitle('Deal tracker');
    openMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Get a new link…' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Get a new link' }));
    const field = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Link' });
    expect(field.value).toBe(`${window.location.origin}/a/${'B'.repeat(32)}`);
    expect(api.setArtifactLink).toHaveBeenCalledWith('art-1', 'rotate');
  });

  it('Delete asks first, then deletes and goes back to the list', async () => {
    api.deleteArtifact.mockResolvedValue(undefined);
    const props = renderViewer();
    await screen.findByTitle('Deal tracker');
    openMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete artifact…' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Delete this artifact?')).toBeTruthy();
    expect(
      within(dialog).getByText('Its link stops working and every version is gone. This can’t be undone.'),
    ).toBeTruthy();
    expect(api.deleteArtifact).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete artifact' }));
    await waitFor(() => expect(api.deleteArtifact).toHaveBeenCalledWith('art-1'));
    await waitFor(() => expect(props.onBack).toHaveBeenCalled());
  });

  it('Rename saves the new name, and the hook’s 400 shows as a field error', async () => {
    api.renameArtifact.mockRejectedValueOnce(new WorkspaceApiError('/artifacts/art-1', 400));
    renderViewer();
    await screen.findByTitle('Deal tracker');
    openMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename…' }));
    const input = await screen.findByRole('textbox', { name: 'Name' });
    fireEvent.change(input, { target: { value: 'Bad name' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/That name won’t work/)).toBeTruthy();
    expect(input.getAttribute('aria-invalid')).toBe('true');
    // The field's own error describes it.
    expect(input).toHaveAccessibleDescription(expect.stringContaining('That name won’t work'));

    api.renameArtifact.mockResolvedValueOnce(detail({ title: 'Pipeline' }));
    fireEvent.change(input, { target: { value: 'Pipeline' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.renameArtifact).toHaveBeenLastCalledWith('art-1', 'Pipeline'));
    expect(await screen.findByRole('heading', { name: 'Pipeline' })).toBeTruthy();
  });

  it('Rename’s Save keeps its name while it saves, and a second press sends nothing', async () => {
    let release: (d: ReturnType<typeof detail>) => void = () => {};
    api.renameArtifact.mockReturnValueOnce(new Promise((resolve) => (release = resolve)));
    renderViewer();
    await screen.findByTitle('Deal tracker');
    openMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename…' }));
    fireEvent.change(await screen.findByRole('textbox', { name: 'Name' }), { target: { value: 'Pipeline' } });
    const save = screen.getByRole('button', { name: 'Save' });
    fireEvent.click(save);
    await waitFor(() => expect(save).toHaveAttribute('aria-busy', 'true'));
    expect(screen.getByRole('button', { name: 'Save' })).toBe(save);
    fireEvent.click(save);
    expect(api.renameArtifact).toHaveBeenCalledTimes(1);
    release(detail({ title: 'Pipeline' }));
    expect(await screen.findByRole('heading', { name: 'Pipeline' })).toBeTruthy();
  });

  it('Share link: opens with the link selected in a focused read-only field; Done closes', async () => {
    const url = `${window.location.origin}/a/${'A'.repeat(32)}`;
    api.setArtifactLink.mockResolvedValue('A'.repeat(32));
    writeText.mockRejectedValueOnce(new DOMException('NotAllowedError'));
    renderViewer();
    await screen.findByTitle('Deal tracker');
    fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
    const dialog = await screen.findByRole('dialog', { name: 'Here’s the link' });
    const field = within(dialog).getByRole<HTMLInputElement>('textbox', { name: 'Link' });
    await waitFor(() => expect(field).toHaveFocus());
    expect(field.readOnly).toBe(true);
    // Selected whole, so one copy keystroke takes it.
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, url.length]);
    // One way out that's a button: Done (Escape and the overlay still close it).
    expect(within(dialog).getAllByRole('button').map((b) => b.textContent)).toEqual(['Done']);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('Rename from More actions: Cancel returns focus to More actions', async () => {
    renderViewer();
    await screen.findByTitle('Deal tracker');
    const more = screen.getByRole('button', { name: 'More actions' });
    openMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Rename artifact' });
    expect(within(dialog).getByRole('textbox', { name: 'Name' })).toHaveValue('Deal tracker');
    expect(within(dialog).getAllByRole('button').map((b) => b.textContent)).toEqual(['Cancel', 'Save']);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(more).toHaveFocus());
    expect(api.renameArtifact).not.toHaveBeenCalled();
  });

  it('a confirm from More actions (mounted per opening): Cancel returns focus to More actions and changes nothing', async () => {
    api.artifact.mockResolvedValue(detail({ linkOn: true }));
    renderViewer();
    await screen.findByTitle('Deal tracker');
    const more = screen.getByRole('button', { name: 'More actions' });
    openMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Turn off link…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Turn off the link?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(more).toHaveFocus());
    expect(api.setArtifactLink).not.toHaveBeenCalled();
  });

  it('Rename: a 400 marks the name field invalid and focuses it, with no Notice', async () => {
    api.renameArtifact.mockRejectedValueOnce(new WorkspaceApiError('/artifacts/art-1', 400));
    renderViewer();
    await screen.findByTitle('Deal tracker');
    openMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Rename artifact' });
    const input = within(dialog).getByRole('textbox', { name: 'Name' });
    fireEvent.change(input, { target: { value: 'Bad name' } });
    // A real click moves focus to Save first.
    const save = within(dialog).getByRole('button', { name: 'Save' });
    save.focus();
    fireEvent.click(save);
    await waitFor(() => expect(input).toHaveAttribute('aria-invalid', 'true'));
    await waitFor(() => expect(input).toHaveFocus());
    // The field's own error is the only thing said: no Notice above the footer.
    expect(within(dialog).getAllByRole('alert')).toHaveLength(1);
    expect(input).toHaveAccessibleDescription(expect.stringContaining('That name won’t work'));
    expect(within(dialog).queryByText('That didn’t work, so nothing changed. Try again in a moment.')).toBeNull();
  });

  it('Rename: another failure shows "That didn’t work, so nothing changed." in the dialog', async () => {
    api.renameArtifact.mockRejectedValueOnce(new WorkspaceApiError('/artifacts/art-1', 500));
    renderViewer();
    await screen.findByTitle('Deal tracker');
    openMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Rename artifact' });
    const input = within(dialog).getByRole('textbox', { name: 'Name' });
    fireEvent.change(input, { target: { value: 'Pipeline' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'That didn’t work, so nothing changed. Try again in a moment.',
    );
    expect(input).not.toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('dialog', { name: 'Rename artifact' })).toBe(dialog);
  });

  it('the viewer adds no window message listener', async () => {
    const spy = vi.spyOn(window, 'addEventListener');
    renderViewer();
    await screen.findByTitle('Deal tracker');
    expect(spy.mock.calls.map(([t]) => t)).not.toContain('message');
  });

  it('Back and ✕ go where they say', async () => {
    const props = renderViewer();
    await screen.findByTitle('Deal tracker');
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(props.onBack).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it('Try again after a failed open reads the artifact again and shows it', async () => {
    api.artifact.mockRejectedValueOnce(new Error('blip'));
    renderViewer();
    expect(await screen.findByRole('alert')).toHaveTextContent('We couldn’t open Quill’s artifact just now.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: 'Deal tracker' })).toBeTruthy();
    expect(api.artifact).toHaveBeenCalledTimes(2);
  });

  it('a missing artifact says so instead of a blank frame', async () => {
    api.artifact.mockRejectedValue(new WorkspaceApiError('/artifacts/art-1', 404));
    renderViewer();
    expect(await screen.findByText(/We couldn’t find this artifact/)).toBeTruthy();
    expect(api.artifactToken).not.toHaveBeenCalled();
  });
  /*
    Goal 4: the person keeps asking for changes and watches them land. The
    viewer stays mounted across a turn, so it re-reads when the parent's
    re-check key moves (a durable thread read or a failed turn).
  */
  describe('re-check key', () => {
    const v1 = () => detail({
      currentVersion: 1,
      versions: [{ version: 1, mediaType: 'text/html', sizeBytes: 8, createdAt: '2026-11-01T00:00:00Z' }],
    });
    const v2 = () => detail({
      currentVersion: 2,
      versions: [
        { version: 2, mediaType: 'text/html', sizeBytes: 9, createdAt: '2026-11-06T11:00:00Z' },
        { version: 1, mediaType: 'text/html', sizeBytes: 8, createdAt: '2026-11-01T00:00:00Z' },
      ],
    });
    const props = { artifactId: 'art-1', agentName: 'Quill', onBack: vi.fn(), onClose: vi.fn() };

    it('a moved key re-reads, and the frame moves to the new current version', async () => {
      api.artifact.mockResolvedValueOnce(v1()).mockResolvedValueOnce(v2());
      const { rerender } = render(<ArtifactViewer {...props} recheckKey={0} />);
      expect((await screen.findByTitle('Deal tracker')).getAttribute('src')).toBe('http://127.0.0.1:9091/v/tok-v1');

      rerender(<ArtifactViewer {...props} recheckKey={1} />);
      await waitFor(() => expect(api.artifact).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(api.artifactToken).toHaveBeenCalledWith('art-1', 2, 'view', LOOK));
      await waitFor(() =>
        expect(screen.getByTitle('Deal tracker').getAttribute('src')).toBe('http://127.0.0.1:9091/v/tok-v2'));
    });

    it('the same key does not re-read', async () => {
      const { rerender } = render(<ArtifactViewer {...props} recheckKey={4} />);
      await screen.findByTitle('Deal tracker');
      rerender(<ArtifactViewer {...props} recheckKey={4} />);
      await new Promise((r) => setTimeout(r, 0));
      expect(api.artifact).toHaveBeenCalledTimes(1);
    });

    it('an older version the person picked stays picked across a re-read', async () => {
      api.artifact.mockResolvedValueOnce(detail()).mockResolvedValueOnce(detail({
        currentVersion: 4,
        versions: [
          { version: 4, mediaType: 'text/html', sizeBytes: 11, createdAt: '2026-11-06T11:30:00Z' },
          ...detail().versions,
        ],
      }));
      const { rerender } = render(<ArtifactViewer {...props} recheckKey={0} />);
      await screen.findByTitle('Deal tracker');
      await pickVersion(/^v1/);
      await waitFor(() =>
        expect(screen.getByTitle('Deal tracker').getAttribute('src')).toBe('http://127.0.0.1:9091/v/tok-v1'));

      rerender(<ArtifactViewer {...props} recheckKey={1} />);
      await waitFor(() => expect(api.artifact).toHaveBeenCalledTimes(2));
      await new Promise((r) => setTimeout(r, 0));
      expect(screen.getByTitle('Deal tracker').getAttribute('src')).toBe('http://127.0.0.1:9091/v/tok-v1');
      expect(api.artifactToken).not.toHaveBeenCalledWith('art-1', 4, 'view', LOOK);
    });
    it('a re-read that blips keeps the frame; a re-read that 404s says it is gone', async () => {
      api.artifact
        .mockResolvedValueOnce(detail())
        .mockRejectedValueOnce(new Error('blip'))
        .mockRejectedValueOnce(new WorkspaceApiError('/artifacts/art-1', 404));
      const { rerender } = render(<ArtifactViewer {...props} recheckKey={0} />);
      await screen.findByTitle('Deal tracker');
      rerender(<ArtifactViewer {...props} recheckKey={1} />);
      await waitFor(() => expect(api.artifact).toHaveBeenCalledTimes(2));
      await new Promise((r) => setTimeout(r, 0));
      expect(screen.getByTitle('Deal tracker')).toBeTruthy();

      rerender(<ArtifactViewer {...props} recheckKey={2} />);
      expect(await screen.findByText(/We couldn’t find this artifact/)).toBeTruthy();
    });
  });
});
