/** Helper model choices follow the saved enabled-model policy and shared catalog. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { toast } from '@project-ax/ui';
import { ModelConfigTab } from '../components/admin/ModelConfigTab';

const fetchMock = vi.fn();
const SONNET = 'anthropic/claude-sonnet-4-6';
const GROK = 'openrouter/x-ai/grok-4.6';
const DISABLED = 'openrouter/google/gemini-3.7-flash';
const catalog = [
  { id: 'anthropic', name: 'Anthropic', status: 'live', models: [{ ref: SONNET, label: 'Claude Sonnet 4.6' }] },
  { id: 'openrouter', name: 'OpenRouter', status: 'live', models: [
    { ref: GROK, label: 'Grok 4.6' }, { ref: DISABLED, label: 'Gemini 3.7 Flash' },
  ] },
];
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

function script(opts: { allowed?: string[]; current?: string | null; providers?: typeof catalog; policyStatus?: number; catalogStatus?: number; settingStatus?: number; saveStatus?: number } = {}) {
  fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === '/admin/models/policy') return json({ source: 'admin', version: 1, allowed: opts.allowed ?? [SONNET, GROK], default: SONNET }, opts.policyStatus ?? 200);
    if (url === '/admin/models/catalog') return json({ providers: opts.providers ?? catalog }, opts.catalogStatus ?? 200);
    if (url === '/admin/settings/fast-model') {
      if (init?.method === 'PUT') return new Response(null, { status: opts.saveStatus ?? 204 });
      return json({ value: opts.current ?? null }, opts.settingStatus ?? 200);
    }
    // Keep the obsolete seed endpoint available: it must not control choices.
    if (url === '/admin/credentials/providers') return json({ providers: [{ id: 'anthropic', name: 'Anthropic', models: ['old-seed-model'], configured: true }] });
    return new Response(null, { status: 404 });
  });
}
const puts = () => fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'PUT');
async function openPicker() {
  const trigger = await screen.findByRole('combobox', { name: 'Helper model' });
  await waitFor(() => expect(trigger).not.toBeDisabled());
  fireEvent.click(trigger);
  await waitFor(() => expect(screen.getAllByRole('option').length).toBeGreaterThan(0));
}
// An option is named by its label, then its provider: two models with one label stay apart.
async function choose(label: string, provider: string) {
  await openPicker();
  fireEvent.click(screen.getByRole('option', { name: `${label} ${provider}` }));
}

describe('ModelConfigTab enabled models', () => {
  it('offers only enabled models with the same labels as Settings → Models', async () => {
    script(); render(<ModelConfigTab />); await openPicker();
    expect(screen.getByRole('option', { name: 'Claude Sonnet 4.6 Anthropic' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Grok 4.6 OpenRouter' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Gemini 3\.7 Flash/ })).toBeNull();
    expect(screen.queryByText('old-seed-model')).toBeNull();
    expect(fetchMock.mock.calls.some(([url]) => url === '/admin/models/policy')).toBe(true);
  });

  it('saves the exact canonical ref, including an OpenRouter vendor segment', async () => {
    script(); render(<ModelConfigTab />); await choose('Grok 4.6', 'OpenRouter');
    expect(puts()).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(JSON.parse(puts()[0]![1].body).value).toBe(GROK);
    expect(puts()[0]![1]).toMatchObject({ credentials: 'include', headers: { 'x-requested-with': 'ax-admin' } });
  });

  it('preselects the saved canonical ref and displays its catalog label', async () => {
    script({ current: GROK }); render(<ModelConfigTab />);
    await waitFor(() => expect(screen.getByRole('combobox')).toHaveTextContent('Grok 4.6'));
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(puts()).toHaveLength(0);
  });

  it('keeps provider identity when two providers offer the same model id and label', async () => {
    const first = 'anthropic/shared-model'; const second = 'openrouter/shared-model';
    script({ allowed: [first, second], providers: [
      { id: 'anthropic', name: 'Anthropic', status: 'live', models: [{ ref: first, label: 'Shared model' }] },
      { id: 'openrouter', name: 'OpenRouter', status: 'live', models: [{ ref: second, label: 'Shared model' }] },
    ] });
    render(<ModelConfigTab />); await openPicker();
    fireEvent.click(screen.getByRole('option', { name: /Shared model.*OpenRouter/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(JSON.parse(puts()[0]![1].body).value).toBe(second);
  });

  it('shows a removed saved model without silently changing it or letting it be saved again', async () => {
    script({ current: DISABLED }); render(<ModelConfigTab />);
    expect(await screen.findByText(/saved helper model.*isn.t enabled/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(puts()).toHaveLength(0);
    await choose('Grok 4.6', 'OpenRouter');
    expect(screen.queryByText(/saved helper model.*isn.t enabled/i)).toBeNull();
    expect(screen.getByRole('button', { name: 'Save' })).not.toBeDisabled();
  });

  it('retains enabled refs even if catalog labels cannot be fetched', async () => {
    script({ catalogStatus: 500 }); render(<ModelConfigTab />); await openPicker();
    expect(screen.getByRole('option', { name: `${SONNET} anthropic` })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: `${GROK} openrouter` })).toBeInTheDocument();
    expect(screen.queryByText(DISABLED)).toBeNull();
  });

  it.each(['policyStatus', 'settingStatus'] as const)('shows a retryable error when %s fails', async (key) => {
    script({ [key]: 500 }); render(<ModelConfigTab />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/couldn.t load/i);
    script(); fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByRole('combobox')).not.toBeDisabled());
  });

  it('disables selection when no models are enabled', async () => {
    script({ allowed: [] }); render(<ModelConfigTab />);
    expect(await screen.findByText(/enable a model in Settings.*Models/i)).toBeInTheDocument();
    expect(screen.getByRole('combobox')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  it('shows a save error without losing the selected model', async () => {
    script({ saveStatus: 500 }); render(<ModelConfigTab />); await choose('Grok 4.6', 'OpenRouter');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/couldn.t save/i);
    expect(screen.getByRole('combobox')).toHaveTextContent('Grok 4.6');
  });

  it('picking another model shows the save bar; Discard puts the saved one back and clears the error', async () => {
    script({ current: SONNET, saveStatus: 500 }); render(<ModelConfigTab />);
    await waitFor(() => expect(screen.getByRole('combobox')).toHaveTextContent('Claude Sonnet 4.6'));
    expect(screen.queryByText('Unsaved changes')).toBeNull();
    await choose('Grok 4.6', 'OpenRouter');
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/couldn.t save/i);
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText('Unsaved changes')).toBeNull();
    expect(screen.getByRole('combobox')).toHaveTextContent('Claude Sonnet 4.6');
  });

  it('a save toasts "Helper model saved" / "Changes apply on the next chat turn." and the bar goes; no "✓ Saved" text', async () => {
    const show = vi.spyOn(toast, 'show');
    script(); render(<ModelConfigTab />); await choose('Grok 4.6', 'OpenRouter');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(show).toHaveBeenCalledWith({ title: 'Helper model saved', description: 'Changes apply on the next chat turn.' }));
    await waitFor(() => expect(screen.queryByText('Unsaved changes')).toBeNull());
    expect(screen.queryByText(/✓ Saved/)).toBeNull();
    show.mockRestore();
  });

  it('a failed save keeps the bar and shows "We couldn’t save that. Give it another try in a moment."', async () => {
    script({ saveStatus: 500 }); render(<ModelConfigTab />); await choose('Grok 4.6', 'OpenRouter');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('We couldn’t save that. Give it another try in a moment.')).toBeInTheDocument();
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
  });

  it("Save is off while the picked model isn't enabled", async () => {
    script({ current: DISABLED }); render(<ModelConfigTab />);
    await screen.findByText(/saved helper model.*isn.t enabled/i);
    // Nothing differs from the saved one, so no bar; and nothing enabled is picked to save.
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  it('keeps Save disabled until an enabled model is selected', async () => {
    script(); render(<ModelConfigTab />);
    await screen.findByRole('combobox');
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });
});

// Was ModelCombobox.test: the picker is the package Combobox, called straight from ModelConfigTab.
describe('ModelConfigTab model picker', () => {
  it('describes the picker with what the page line leaves out, with no About button', async () => {
    script(); render(<ModelConfigTab />);
    const picker = await screen.findByRole('combobox', { name: 'Helper model' });
    expect(picker).toHaveAccessibleDescription('It also does quick classification, so a low-latency model works best.');
    expect(screen.queryByRole('button', { name: 'About Model' })).toBeNull();
  });

  const search = () => screen.getByRole('combobox', { name: 'Search or pick a model…' });

  it('says what to do while nothing is chosen', async () => {
    script(); render(<ModelConfigTab />);
    expect(await screen.findByRole('combobox', { name: 'Helper model' })).toHaveTextContent('— Select a model —');
  });

  it('says to enable a model first when none is enabled', async () => {
    script({ allowed: [] }); render(<ModelConfigTab />);
    expect(await screen.findByRole('combobox', { name: 'Helper model' })).toHaveTextContent('— Enable a model first —');
  });

  it('a saved model that is no longer enabled shows itself, not another option (#401)', async () => {
    script({ current: DISABLED }); render(<ModelConfigTab />);
    expect(await screen.findByRole('combobox', { name: 'Helper model' })).toHaveTextContent(DISABLED);
  });

  it('finds a model by its provider', async () => {
    script(); render(<ModelConfigTab />); await openPicker();
    fireEvent.change(search(), { target: { value: 'anthropic' } });
    await waitFor(() => expect(screen.queryByRole('option', { name: 'Grok 4.6 OpenRouter' })).toBeNull());
    expect(screen.getByRole('option', { name: 'Claude Sonnet 4.6 Anthropic' })).toBeInTheDocument();
  });

  it('finds a model by its ref', async () => {
    script(); render(<ModelConfigTab />); await openPicker();
    fireEvent.change(search(), { target: { value: 'x-ai/grok' } });
    await waitFor(() => expect(screen.queryByRole('option', { name: 'Claude Sonnet 4.6 Anthropic' })).toBeNull());
    expect(screen.getByRole('option', { name: 'Grok 4.6 OpenRouter' })).toBeInTheDocument();
  });

  it('says so when nothing matches', async () => {
    script(); render(<ModelConfigTab />); await openPicker();
    fireEvent.change(search(), { target: { value: 'no such model' } });
    expect(await screen.findByRole('status')).toHaveTextContent('No model matches.');
  });

  it('marks the chosen model', async () => {
    script({ current: GROK }); render(<ModelConfigTab />); await openPicker();
    expect(screen.getByRole('option', { name: 'Grok 4.6 OpenRouter' })).toBeChecked();
  });
});
