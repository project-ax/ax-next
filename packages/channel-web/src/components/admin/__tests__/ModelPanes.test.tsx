import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { CatalogProvider } from '@/lib/models-admin';
import { filterProviders, removeModel, setDefault, toggleModel, addModels, type Draft } from '@/lib/models-picker';
import { ModelCatalogPane } from '../ModelCatalogPane';
import { SelectedModelsPane } from '../SelectedModelsPane';
import { beforeNoon, NOON } from '@/test-utils/time';

const OPUS = 'anthropic/claude-opus-4-7';
const SONNET = 'anthropic/claude-sonnet-4-6';
const KIMI = 'openrouter/moonshotai/kimi-k3';
const GROK = 'openrouter/x-ai/grok-4.6';

const PROVIDERS: CatalogProvider[] = [
  { id: 'anthropic', name: 'Anthropic', status: 'live', models: [{ ref: OPUS, label: 'Claude Opus 4.7' }, { ref: SONNET, label: 'Claude Sonnet 4.6' }] },
  { id: 'openrouter', name: 'OpenRouter', status: 'live', models: [{ ref: KIMI, label: 'Kimi K3' }, { ref: GROK, label: 'xAI: Grok 4.6' }] },
];

/** A tiny host so the panes behave as they do inside ModelsTab. */
function Harness(props: { providers?: CatalogProvider[]; initial?: Draft; onOpenKeys?: () => void; onRetry?: () => void }) {
  const providers = props.providers ?? PROVIDERS;
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState<Draft>(props.initial ?? { allowed: [SONNET], default: SONNET });
  const shown = filterProviders(providers, query);
  return (
    <>
      <ModelCatalogPane
        providers={providers}
        shown={shown}
        selected={new Set(draft.allowed)}
        query={query}
        onQueryChange={setQuery}
        onToggle={(ref) => setDraft((d) => toggleModel(d, ref))}
        onSelectAllShown={(refs) => setDraft((d) => addModels(d, refs))}
        onRetry={props.onRetry ?? (() => {})}
        retrying={false}
        {...(props.onOpenKeys !== undefined ? { onOpenKeys: props.onOpenKeys } : {})}
        nowMs={NOON.getTime()}
      />
      <SelectedModelsPane
        draft={draft}
        providers={providers}
        onSetDefault={(ref) => setDraft((d) => setDefault(d, ref))}
        onRemove={(ref) => setDraft((d) => removeModel(d, ref))}
      />
    </>
  );
}

/** Open a model row's actions menu and pick an item; resolves once the item's action has run (a tick after the menu closes). */
async function pickModelAction(label: string, item: string) {
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  fireEvent.pointerDown(screen.getByRole('button', { name: `Actions for ${label}` }), { button: 0, ctrlKey: false });
  fireEvent.click(await screen.findByRole('menuitem', { name: item }));
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}
const rowOf = (label: string) => screen.getByRole('button', { name: `Actions for ${label}` }).closest('li')!;

describe('ModelCatalogPane', () => {
  it('lists every model grouped by provider, with a live count', () => {
    render(<Harness />);
    expect(screen.getByText('4 models')).toBeInTheDocument();
    // The raw ref describes its box: two providers' same-named models stay apart.
    expect(screen.getByRole('checkbox', { name: /Claude Opus 4\.7/ })).toHaveAccessibleDescription(OPUS);
    expect(screen.getByRole('button', { name: /Anthropic/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /OpenRouter/ })).toBeInTheDocument();
  });

  it("each provider's models are a group named for the provider", () => {
    render(<Harness />);
    const group = screen.getByRole('group', { name: 'Anthropic models' });
    expect(within(group).getByRole('checkbox', { name: /Claude Opus 4\.7/ })).toBeInTheDocument();
    expect(within(group).queryByRole('checkbox', { name: /Kimi K3/ })).toBeNull();
  });

  it('a provider group starts open, its models unmount when it is collapsed, and they come back when it opens again', () => {
    render(<Harness />);
    const group = screen.getByRole('button', { name: /^Anthropic/ });
    // The whole name: the provider's words, then its count, and nothing else. We pin the name jsdom computes, with its
    // space: jsdom gives the count's element no `display`, so the name is spaced around it.
    expect(group).toHaveAccessibleName('Anthropic (2)');
    expect(group).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('checkbox', { name: /Claude Opus 4\.7/ })).toBeInTheDocument();

    fireEvent.click(group);
    expect(group).toHaveAttribute('aria-expanded', 'false');
    // `hidden: true` counts a box in a hidden group too: collapsed means not there at all, not just out of sight.
    expect(screen.queryByRole('checkbox', { name: /Claude Opus 4\.7/, hidden: true })).toBeNull();

    fireEvent.click(group);
    expect(group).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('checkbox', { name: /Claude Opus 4\.7/ })).not.toBeChecked();
    // Back as they were: the selection lives with the draft, not with the boxes.
    expect(screen.getByRole('checkbox', { name: /Claude Sonnet 4\.6/ })).toBeChecked();
  });

  it('filters on every keystroke (no waiting), narrows as words are typed, and widens when they are deleted', () => {
    render(<Harness />);
    const box = screen.getByRole('searchbox', { name: 'Search models' });
    // One keystroke is enough to filter: "k" appears in Kimi K3 and Grok only.
    fireEvent.change(box, { target: { value: 'k' } });
    expect(screen.getByText('2 of 4 models')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /Claude/ })).toBeNull();
    fireEvent.change(box, { target: { value: 'claude' } });
    expect(screen.getByText('2 of 4 models')).toBeInTheDocument();
    fireEvent.change(box, { target: { value: 'claude opus' } });
    expect(screen.getByText('1 of 4 models')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /Sonnet/ })).toBeNull();
    fireEvent.change(box, { target: { value: '' } });
    expect(screen.getByText('4 models')).toBeInTheDocument();
  });

  it('says so plainly when nothing matches', () => {
    render(<Harness />);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search models' }), { target: { value: 'zzz' } });
    expect(screen.getByText('0 of 4 models')).toBeInTheDocument();
    expect(screen.getByText(/No models match/)).toBeInTheDocument();
  });

  it('ticking a model selects it and the right pane shows it', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('checkbox', { name: /Kimi K3/ }));
    expect(screen.getByRole('heading', { name: 'Available to users (2)' })).toHaveClass('ax-sr-only');
    expect(screen.getByRole('button', { name: 'Actions for Kimi K3' })).toBeInTheDocument();
  });

  it('offers "Select all N shown" only while searching, and it selects every match', () => {
    render(<Harness />);
    expect(screen.queryByRole('button', { name: /Select all/ })).toBeNull();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search models' }), { target: { value: 'openrouter' } });
    fireEvent.click(screen.getByRole('button', { name: 'Select all 2 shown' }));
    expect(screen.getByRole('heading', { name: 'Available to users (3)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Actions for Kimi K3' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Actions for xAI: Grok 4.6' })).toBeInTheDocument();
  });

  it('opens a matching provider group while searching even if the admin collapsed it, and closes it again when the search is cleared', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: /OpenRouter/ })); // collapse
    expect(screen.queryByRole('checkbox', { name: /Kimi K3/ })).toBeNull();
    const search = screen.getByRole('searchbox', { name: 'Search models' });
    fireEvent.change(search, { target: { value: 'kimi' } });
    expect(screen.getByRole('button', { name: /OpenRouter/ })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('checkbox', { name: /Kimi K3/ })).toBeInTheDocument();

    // The admin's collapse outlives the search.
    fireEvent.change(search, { target: { value: '' } });
    expect(screen.getByRole('button', { name: /OpenRouter/ })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('checkbox', { name: /Kimi K3/, hidden: true })).toBeNull();
  });

  it('a provider we could not reach shows a plain message and a working Try again', () => {
    const onRetry = vi.fn();
    const providers = PROVIDERS.map((p) => (p.id === 'openrouter' ? { ...p, status: 'fallback' as const } : p));
    render(<Harness providers={providers} onRetry={onRetry} />);
    expect(screen.getByText("We couldn't reach OpenRouter just now, so we're showing a shorter list.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('a cached list says how old it is', () => {
    const providers = PROVIDERS.map((p) => (p.id === 'openrouter' ? { ...p, status: 'cached' as const, fetchedAt: beforeNoon(10 * 60_000) } : p));
    render(<Harness providers={providers} />);
    expect(screen.getByText('Showing models from 10 min ago.')).toBeInTheDocument();
  });

  it('a provider with no key says what to do, and the link opens the keys tab', () => {
    const onOpenKeys = vi.fn();
    const providers = PROVIDERS.map((p) => (p.id === 'openrouter' ? { ...p, status: 'no-key' as const, models: [] } : p));
    render(<Harness providers={providers} onOpenKeys={onOpenKeys} />);
    expect(screen.getByText(/Add an API key to see OpenRouter's models\./)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open AI model keys' }));
    expect(onOpenKeys).toHaveBeenCalledOnce();
  });
});

describe('SelectedModelsPane', () => {
  it('each row shows its ref under its name', () => {
    render(<Harness initial={{ allowed: [SONNET, KIMI], default: SONNET }} />);
    expect(rowOf('Kimi K3')).toHaveTextContent(KIMI);
    expect(rowOf('Claude Sonnet 4.6')).toHaveTextContent(SONNET);
    // The ref is a text node: a menu opens on demand and the selection is unchanged.
    expect(screen.queryByRole('menu')).toBeNull();
    expect(rowOf('Kimi K3')).toHaveTextContent('Enabled');
  });

  it('the default-model help shows once, under the list', () => {
    render(<Harness initial={{ allowed: [SONNET, KIMI], default: SONNET }} />);
    const help = screen.getAllByText(/The Default is what new agents start with/);
    expect(help).toHaveLength(1);
    const list = screen.getByRole('list', { name: 'Available to users' });
    expect(list).not.toContainElement(help[0]!);
    expect(list.compareDocumentPosition(help[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('explains the Default and shows the empty state when nothing is selected', () => {
    render(<Harness initial={{ allowed: [], default: '' }} />);
    expect(screen.getByRole('heading', { name: 'Available to users (0)' })).toBeInTheDocument();
    expect(screen.getByText('No models yet')).toBeInTheDocument();
    expect(screen.getByText('Pick at least one model in Catalog so people can create agents.')).toBeInTheDocument();
    expect(screen.queryByText(/The Default is what new agents start with/)).toBeNull();
  });

  it('"Make default" is in each menu except the default row\'s, and it moves the Default', async () => {
    render(<Harness initial={{ allowed: [SONNET, KIMI], default: SONNET }} />);
    expect(rowOf('Claude Sonnet 4.6')).toHaveTextContent('Default');

    fireEvent.pointerDown(screen.getByRole('button', { name: 'Actions for Claude Sonnet 4.6' }), { button: 0, ctrlKey: false });
    expect((await screen.findAllByRole('menuitem')).map((i) => i.textContent)).toEqual(['Remove model']);
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());

    fireEvent.pointerDown(screen.getByRole('button', { name: 'Actions for Kimi K3' }), { button: 0, ctrlKey: false });
    expect((await screen.findAllByRole('menuitem')).map((i) => i.textContent)).toEqual(['Make default', 'Remove model']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Make default' }));
    await waitFor(() => expect(rowOf('Kimi K3')).toHaveTextContent('Default'));
    expect(rowOf('Claude Sonnet 4.6')).toHaveTextContent('Enabled');
  });

  it('removing the Default promotes the first remaining model, visibly', async () => {
    render(<Harness initial={{ allowed: [SONNET, KIMI], default: SONNET }} />);
    await pickModelAction('Claude Sonnet 4.6', 'Remove model');
    expect(rowOf('Kimi K3')).toHaveTextContent('Default');
  });

  it('shows when a model is no longer listed or its provider has no key', () => {
    const providers = PROVIDERS.map((p) => (p.id === 'anthropic' ? { ...p, status: 'no-key' as const, models: [] } : p));
    render(<Harness providers={providers} initial={{ allowed: [SONNET, 'openrouter/gone/model'], default: SONNET }} />);
    expect(rowOf(SONNET)).toHaveTextContent('Needs an API key');
    expect(rowOf('openrouter/gone/model')).toHaveTextContent('No longer listed');
  });

  it('"Remove model" removes it and focus lands on the next row\'s actions', async () => {
    render(<Harness initial={{ allowed: [SONNET, KIMI], default: SONNET }} />);
    await pickModelAction('Claude Sonnet 4.6', 'Remove model');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Actions for Kimi K3' })).toHaveFocus());
    await pickModelAction('Kimi K3', 'Remove model');
    expect(screen.getByText('No models yet')).toBeInTheDocument();
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    // With no row left, focus parks on the pane's title (read by screen readers only).
    expect(screen.getByRole('heading', { name: 'Available to users (0)' })).toHaveFocus();
  });
});
