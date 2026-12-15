import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ArtifactsDownloadRefused, workspaceApi } from '@/lib/workspace-api';
import { saveFromUrl } from '@/lib/file-download';
import type { ArtifactSummary } from '@/lib/workspace-types';
import { AgentArtifacts } from '../AgentArtifacts';

vi.mock('@/lib/file-download', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('@/lib/file-download')),
  saveFromUrl: vi.fn(),
}));

vi.mock('@/lib/workspace-api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/lib/workspace-api');
  return {
    ...actual,
    workspaceApi: {
      artifacts: vi.fn(),
      probeArtifactsDownload: vi.fn(),
      artifactsDownloadAllUrl: (id: string) => `/api/workspace/agents/${id}/artifacts/download-all`,
    },
  };
});

const listMock = vi.mocked(workspaceApi.artifacts);

function art(over: Partial<ArtifactSummary>): ArtifactSummary {
  return {
    artifactId: 'art-1',
    agentId: 'a-quill',
    title: 'Q3 report',
    mediaType: 'application/pdf',
    kind: 'document',
    preview: 'none',
    extension: 'PDF',
    currentVersion: 1,
    sizeBytes: 10,
    linkOn: false,
    createdAt: '2026-11-01T00:00:00Z',
    updatedAt: '2026-11-01T00:00:00Z',
    ...over,
  };
}

const probeMock = vi.mocked(workspaceApi.probeArtifactsDownload);
beforeEach(() => {
  listMock.mockReset();
  probeMock.mockReset();
  vi.mocked(saveFromUrl).mockReset();
});

function renderPanel(onOpen = vi.fn()) {
  render(<AgentArtifacts agentId="a-quill" agentName="Quill" onOpen={onOpen} />);
  return onOpen;
}

describe('AgentArtifacts', () => {
  it('rows show title and "Document · PDF", newest first', async () => {
    listMock.mockResolvedValue([
      art({ artifactId: 'old', title: 'Old one', updatedAt: '2026-10-01T00:00:00Z' }),
      art({ artifactId: 'new', title: 'New one', kind: 'spreadsheet', extension: 'XLSX', updatedAt: '2026-11-03T00:00:00Z' }),
    ]);
    renderPanel();
    const rows = await screen.findAllByRole('button', { name: /one/ });
    expect(rows.map((r) => r.getAttribute('aria-label'))).toEqual(['Open New one', 'Open Old one']);
    // The full title rides in the title attribute, for when the row truncates it.
    expect(screen.getAllByTitle(/one$/).map((n) => n.textContent)).toEqual(['New one', 'Old one']);
    // Each row's type line describes that row's button, and sits in that row.
    expect(rows[0]).toHaveAccessibleDescription('Spreadsheet · XLSX');
    expect(rows[1]).toHaveAccessibleDescription('Document · PDF');
    const items = screen.getAllByRole('listitem');
    expect(within(items[0]!).getByText('Spreadsheet · XLSX')).toBeVisible();
    expect(within(items[1]!).getByText('Document · PDF')).toBeVisible();
  });

  it('draws the artifacts as one named list, a row each', async () => {
    listMock.mockResolvedValue([art({ artifactId: 'a', title: 'One' }), art({ artifactId: 'b', title: 'Two' })]);
    renderPanel();
    const list = await screen.findByRole('list', { name: 'Quill’s artifacts' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
  });

  it('the empty state speaks plainly, and Download all is hidden', async () => {
    listMock.mockResolvedValue([]);
    renderPanel();
    expect(
      await screen.findByText('Ask your agent to make you a report, page or spreadsheet — it’ll show up here.'),
    ).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Download all/ })).toBeNull();
  });

  it('Download all points at the agent’s download-all route', async () => {
    listMock.mockResolvedValue([art({})]);
    renderPanel();
    const link = await screen.findByRole('link', { name: /Download all/ });
    expect(link.getAttribute('href')).toBe('/api/workspace/agents/a-quill/artifacts/download-all');
  });

  it('a clear probe hands the browser the download route: no blob, no fetch of the zip', async () => {
    listMock.mockResolvedValue([art({})]);
    probeMock.mockResolvedValue('/api/workspace/agents/a-quill/artifacts/download-all');
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    renderPanel();
    fireEvent.click(await screen.findByRole('link', { name: /Download all/ }));
    await waitFor(() =>
      expect(saveFromUrl).toHaveBeenCalledWith('/api/workspace/agents/a-quill/artifacts/download-all'),
    );
    expect(probeMock).toHaveBeenCalledWith('a-quill');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect((await screen.findByRole('status')).textContent).toContain('Download started');
    vi.unstubAllGlobals();
  });

  it('a double click starts one download', async () => {
    listMock.mockResolvedValue([art({})]);
    probeMock.mockResolvedValue('/api/workspace/agents/a-quill/artifacts/download-all');
    renderPanel();
    const link = await screen.findByRole('link', { name: /Download all/ });
    fireEvent.click(link);
    // In flight: still a link, marked unavailable.
    expect(link).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(link);
    await waitFor(() => expect(saveFromUrl).toHaveBeenCalledTimes(1));
    expect(probeMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    [429, 'One download at a time, please — try again in a moment.'],
    [413, 'That’s too much to bundle at once — download them one at a time.'],
  ])('a %i probe shows the sentence and starts no download', async (status, message) => {
    listMock.mockResolvedValue([art({})]);
    probeMock.mockRejectedValue(new ArtifactsDownloadRefused('/x', status, message));
    renderPanel();
    fireEvent.click(await screen.findByRole('link', { name: /Download all/ }));
    expect((await screen.findByRole('alert')).textContent).toBe(message);
    expect(saveFromUrl).not.toHaveBeenCalled();
  });

  it('a probe failure with no sentence shows the generic copy, and a retry can run', async () => {
    listMock.mockResolvedValue([art({})]);
    probeMock.mockRejectedValueOnce(new TypeError('network')).mockResolvedValueOnce('/api/workspace/x');
    renderPanel();
    const link = await screen.findByRole('link', { name: /Download all/ });
    fireEvent.click(link);
    expect((await screen.findByRole('alert')).textContent).toBe(
      'That download didn’t start, so nothing was saved. Try again in a moment.',
    );
    fireEvent.click(link);
    await waitFor(() => expect(saveFromUrl).toHaveBeenCalledWith('/api/workspace/x'));
  });

  it('rows are a list', async () => {
    listMock.mockResolvedValue([art({ artifactId: 'a' }), art({ artifactId: 'b', title: 'Other' })]);
    renderPanel();
    expect((await screen.findAllByRole('listitem')).length).toBe(2);
  });

  it('a failed load shows an alert with Try again, which reloads', async () => {
    listMock.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce([art({})]);
    renderPanel();
    expect(await screen.findByRole('alert')).toHaveTextContent('We couldn’t load Quill’s artifacts just now.');
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Q3 report')).toBeTruthy();
    expect(listMock).toHaveBeenCalledTimes(2);
  });

  it('clicking a row calls onOpen with its artifactId', async () => {
    listMock.mockResolvedValue([art({ artifactId: 'art-42' })]);
    const onOpen = renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: 'Open Q3 report' }));
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith('art-42'));
  });
  it('a moved re-check key reloads the list quietly, showing the new artifact', async () => {
    listMock
      .mockResolvedValueOnce([art({ artifactId: 'a1', title: 'First' })])
      .mockResolvedValueOnce([
        art({ artifactId: 'a2', title: 'Second', updatedAt: '2026-11-02T00:00:00Z' }),
        art({ artifactId: 'a1', title: 'First' }),
      ]);
    const { rerender } = render(<AgentArtifacts agentId="a-quill" agentName="Quill" onOpen={vi.fn()} recheckKey={0} />);
    expect(await screen.findByText('First')).toBeTruthy();
    rerender(<AgentArtifacts agentId="a-quill" agentName="Quill" onOpen={vi.fn()} recheckKey={1} />);
    // Quiet: the rows stay on screen while the re-read is in flight.
    expect(screen.getByText('First')).toBeTruthy();
    expect(await screen.findByText('Second')).toBeTruthy();
    expect(listMock).toHaveBeenCalledTimes(2);
  });

  it('a quiet reload that fails keeps the rows that were there', async () => {
    listMock.mockResolvedValueOnce([art({ title: 'Kept' })]).mockRejectedValueOnce(new Error('blip'));
    const { rerender } = render(<AgentArtifacts agentId="a-quill" agentName="Quill" onOpen={vi.fn()} recheckKey={0} />);
    expect(await screen.findByText('Kept')).toBeTruthy();
    rerender(<AgentArtifacts agentId="a-quill" agentName="Quill" onOpen={vi.fn()} recheckKey={1} />);
    await waitFor(() => expect(listMock).toHaveBeenCalledTimes(2));
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.getByText('Kept')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });
});
