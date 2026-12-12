import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import { ConnectorsTab } from '../ConnectorsTab';
import * as connectorsLib from '@/lib/connectors';
import * as directoryLib from '@/lib/connector-directory';
import { directoryPage } from '@/lib/__tests__/directory-fixtures';
import type { ConnectorSummary } from '@/lib/connectors';

const EXISTING: ConnectorSummary = {
  id: 'my-notion', name: 'My Notion', description: '', usageNote: '', keyMode: 'personal',
  createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z',
};
const SERVICES = 'Services, APIs or command-line tools';
// Two groups ("profiles"), every service in one, tag-only images (so the editor
// pins them). postgres is declared before redis but depends on it, so the start
// order (redis, postgres) is not the file order.
const COMPOSE = [
  'services:',
  '  postgres:', '    image: postgres:16', '    profiles: [e2e]', '    depends_on: [redis]',
  '  redis:', '    image: redis:7', '    profiles: [e2e]',
  '  nginx:', '    image: nginx:1.27', '    profiles: [dev]',
  '',
].join('\n');
const PINNED: Record<string, string> = {
  'redis:7': `docker.io/library/redis@sha256:${'a'.repeat(64)}`,
  'postgres:16': `docker.io/library/postgres@sha256:${'b'.repeat(64)}`,
};

// The chooser hands off from onClosed, a tick after it closes (see NewConnectorChooser).
// Wait out that task before asserting that nothing opened, or a late open slips past.
const flushTask = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

describe('New connector asks what kind (TASK-1239)', () => {
  beforeEach(() => {
    vi.spyOn(connectorsLib, 'listConnectors').mockResolvedValue([EXISTING]);
    vi.spyOn(connectorsLib, 'listAuthoredProposals').mockResolvedValue([]);
    vi.spyOn(directoryLib, 'searchDirectory').mockResolvedValue(directoryPage());
  });
  afterEach(() => vi.restoreAllMocks());

  it('an admin adds a services connector from a compose file: picks a group, pins, turns on on-demand, saves', async () => {
    const pin = vi.spyOn(connectorsLib, 'pinImages').mockImplementation(async (images) =>
      images.map((image) => {
        const ref = PINNED[image];
        return ref ? { image, pinned: ref } : { image, error: 'not found' };
      }),
    );
    const create = vi.spyOn(connectorsLib, 'createConnector').mockResolvedValue({
      ...EXISTING, id: 'dev-stack', name: 'Dev stack', capabilities: connectorsLib.emptyCapabilities(),
    });
    render(<ConnectorsTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'New connector' }));
    const chooser = await screen.findByRole('dialog', { name: 'New connector' });
    fireEvent.click(within(chooser).getByRole('radio', { name: SERVICES }));
    fireEvent.click(within(chooser).getByRole('button', { name: 'Continue' }));

    const name = await screen.findByLabelText(/service name/i);
    const editor = name.closest('[role="dialog"]') as HTMLElement;
    fireEvent.change(name, { target: { value: 'Dev stack' } });
    fireEvent.change(within(editor).getByLabelText(/paste a docker-compose/i), { target: { value: COMPOSE } });
    fireEvent.click(within(editor).getByRole('button', { name: /add services from this file/i }));
    await within(editor).findByText(/pick a group to bring in services/i);
    const group = within(editor).getByRole('combobox', { name: 'Which set of services should we bring in?' });
    fireEvent.click(group);
    fireEvent.click(within(await screen.findByRole('listbox')).getByRole('option', { name: 'e2e' }));
    await waitFor(() => expect(group).toHaveTextContent('e2e'));
    await within(editor).findByText(/we locked these to exact versions/i);
    expect([...pin.mock.calls.at(-1)![0]].sort()).toEqual(['postgres:16', 'redis:7']);
    fireEvent.click(within(editor).getByRole('switch', { name: /start only when needed/i }));
    fireEvent.click(within(editor).getByRole('button', { name: /^save$/i }));

    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    const [body, base] = create.mock.calls[0]!;
    expect(base).toBe('/admin/connectors');
    expect(body).toMatchObject({ connectorId: 'dev-stack', name: 'Dev stack' });
    expect(body.capabilities.mcpServers).toEqual([]);
    expect(body.capabilities.servicesMode).toBe('on-demand');
    // Only the e2e group (no nginx), pinned, in start order (redis first, though declared second).
    expect(body.capabilities.services?.map((s) => [s.name, s.image])).toEqual([
      ['redis', PINNED['redis:7']],
      ['postgres', PINNED['postgres:16']],
    ]);
    // Saved: the editor closes and the list is read again.
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(connectorsLib.listConnectors).toHaveBeenCalledTimes(2));
  });

  it('focus returns to New connector whether the admin cancels the question or the editor after it', async () => {
    render(<ConnectorsTab />);
    const opener = await screen.findByRole('button', { name: 'New connector' });
    // Arrive the way a keyboard user does, then activate.
    opener.focus();
    fireEvent.click(opener);
    const first = await screen.findByRole('dialog', { name: 'New connector' });
    fireEvent.click(within(first).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(document.activeElement).toBe(opener));
    await flushTask();
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(opener);
    const chooser = await screen.findByRole('dialog', { name: 'New connector' });
    fireEvent.click(within(chooser).getByRole('radio', { name: SERVICES }));
    fireEvent.click(within(chooser).getByRole('button', { name: 'Continue' }));
    const editor = (await screen.findByLabelText(/service name/i)).closest('[role="dialog"]') as HTMLElement;
    fireEvent.click(within(editor).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it('the directory’s New connector asks the same question, and Cancel leaves the directory as it was', async () => {
    vi.spyOn(directoryLib, 'searchDirectory').mockResolvedValue(directoryPage({ syncedAt: null }));
    render(<ConnectorsTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'Find in directory' }));
    fireEvent.click(await screen.findByRole('button', { name: 'New connector' }));
    const chooser = await screen.findByRole('dialog', { name: 'New connector' });
    fireEvent.click(within(chooser).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await flushTask();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('The directory isn’t available yet')).toBeInTheDocument();
  });

  it('Escape closes the question without opening an editor, even with services picked', async () => {
    render(<ConnectorsTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'New connector' }));
    const chooser = await screen.findByRole('dialog', { name: 'New connector' });
    fireEvent.click(within(chooser).getByRole('radio', { name: SERVICES }));
    fireEvent.keyDown(chooser, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await flushTask();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByLabelText(/service name/i)).toBeNull();
  });

  it('a right-click or ctrl+click on the backdrop leaves the question open, like every other dialog', async () => {
    render(<ConnectorsTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'New connector' }));
    await screen.findByRole('dialog', { name: 'New connector' });
    // Radix arms its outside-click listener one task after the layer mounts.
    await flushTask();
    fireEvent.pointerDown(document.body, { button: 2 });
    fireEvent.pointerDown(document.body, { button: 0, ctrlKey: true });
    await flushTask();
    expect(screen.getByRole('dialog', { name: 'New connector' })).toBeInTheDocument();
    // A plain left-click outside does close it (and proves the listener was armed,
    // so the two clicks above were really ignored), without opening an editor.
    fireEvent.pointerDown(document.body, { button: 0 });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await flushTask();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('Continue opens the editor, and closing the editor returns focus to the button that opened the chooser', async () => {
    vi.spyOn(directoryLib, 'searchDirectory').mockResolvedValue(directoryPage({ syncedAt: null }));
    render(<ConnectorsTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'Find in directory' }));
    // The directory's own New connector, not the header's: the editor must record this one.
    const opener = await screen.findByRole('button', { name: 'New connector' });
    opener.focus();
    fireEvent.click(opener);
    const chooser = await screen.findByRole('dialog', { name: 'New connector' });
    // MCP server is the default.
    expect(within(chooser).getByRole('radio', { name: 'MCP server' })).toBeChecked();
    fireEvent.click(within(chooser).getByRole('button', { name: 'Continue' }));
    const editor = await screen.findByRole('dialog', { name: 'Add connector' });
    expect(screen.queryByRole('dialog', { name: 'New connector' })).toBeNull();
    fireEvent.click(within(editor).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it('Escape cancels and opens nothing', async () => {
    render(<ConnectorsTab />);
    const opener = await screen.findByRole('button', { name: 'New connector' });
    opener.focus();
    fireEvent.click(opener);
    const chooser = await screen.findByRole('dialog', { name: 'New connector' });
    fireEvent.click(within(chooser).getByRole('radio', { name: SERVICES }));
    fireEvent.keyDown(chooser, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await flushTask();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);
    // The tab is not stuck "choosing": New connector asks again.
    fireEvent.click(opener);
    expect(await screen.findByRole('dialog', { name: 'New connector' })).toBeInTheDocument();
  });
});
