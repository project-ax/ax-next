// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Combobox } from '../index.js';
import type { ComboboxGroup, ComboboxOption, ComboboxProps } from '../index.js';
import { describeFieldContract } from './field-contract.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// Radix popper measures with ResizeObserver and cmdk's list does too; jsdom has neither it nor scrollIntoView (cmdk
// scrolls the highlighted option into view) nor pointer capture. jsdom also lacks PointerEvent: alias it to MouseEvent.
beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  (window as unknown as { PointerEvent: unknown }).PointerEvent ??= window.MouseEvent;
  Element.prototype.scrollIntoView ??= function scrollIntoView() {};
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
});

const MODELS: readonly ComboboxOption[] = [
  { value: 'anthropic/claude-sonnet', label: 'Claude Sonnet', description: 'Anthropic' },
  { value: 'anthropic/claude-opus', label: 'Claude Opus', description: 'Anthropic' },
  { value: 'openai/gpt-5', label: 'GPT-5', description: 'OpenAI' },
];

const GROUPS: readonly ComboboxGroup[] = [
  { label: 'Anthropic', options: [{ value: 'anthropic/shared', label: 'Shared model' }, { value: 'anthropic/opus', label: 'Opus' }] },
  { label: 'OpenRouter', options: [{ value: 'openrouter/shared', label: 'Shared model' }, { value: 'openrouter/llama', label: 'Llama' }] },
];

const base: ComboboxProps = {
  label: 'Model',
  value: null,
  onChange: () => {},
  placeholder: '— Select a model —',
  searchLabel: 'Search models',
  emptyText: 'No model matches.',
  options: MODELS,
};

// Holds the value, as a caller does, so a pick shows on the trigger.
function Controlled(props: Partial<ComboboxProps>) {
  const merged = { ...base, ...props };
  const [value, setValue] = useState(merged.value);
  return (
    <Combobox
      {...merged}
      value={value}
      onChange={(v) => {
        setValue(v);
        merged.onChange(v);
      }}
    />
  );
}

describeFieldContract('Combobox', 'BUTTON', (p) => (
  <Combobox {...p} value={null} onChange={() => {}} placeholder="Pick one" searchLabel="Search" emptyText="Nothing." options={MODELS} />
));

const trigger = (name = 'Model') => screen.getByRole('combobox', { name });
const search = (name = 'Search models') => screen.getByRole('combobox', { name }) as HTMLInputElement;
const optionNames = () => screen.getAllByRole('option').map((o) => o.textContent);
// The search box keeps focus while arrows move the highlight (aria-activedescendant), as cmdk does.
const highlighted = () => screen.getAllByRole('option').find((o) => o.getAttribute('aria-selected') === 'true');

async function open(name = 'Model') {
  fireEvent.click(trigger(name));
  return screen.findByRole('listbox');
}

function type(text: string) {
  fireEvent.change(search(), { target: { value: text } });
}

describe('Combobox', () => {
  it('the trigger shows the chosen label, else the raw value, else the placeholder (Review Focus 1)', () => {
    const { rerender } = render(<Combobox {...base} value="anthropic/claude-opus" />);
    const t = trigger();
    expect(t.tagName).toBe('BUTTON');
    expect(t.getAttribute('type')).toBe('button');
    expect(t.textContent).toBe('Claude Opus');

    // #401: a model that is no longer offered shows itself, never another option.
    rerender(<Combobox {...base} value="anthropic/claude-2.1" />);
    expect(trigger().textContent).toBe('anthropic/claude-2.1');

    rerender(<Combobox {...base} value={null} />);
    expect(trigger().textContent).toBe('— Select a model —');
    // '' means nothing chosen, like null (a caller's "none" value).
    rerender(<Combobox {...base} value="" />);
    expect(trigger().textContent).toBe('— Select a model —');

    // A grouped option's label shows too.
    rerender(<Combobox {...base} options={GROUPS} value="openrouter/llama" />);
    expect(trigger().textContent).toBe('Llama');
  });

  it('typing filters static options; a pick calls onChange, closes the popover and returns focus to the trigger', async () => {
    const onChange = vi.fn();
    render(<Controlled onChange={onChange} />);
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
    await open();
    expect(trigger().getAttribute('aria-expanded')).toBe('true');
    // The search box has focus on open.
    await waitFor(() => expect(document.activeElement).toBe(search()));
    expect(optionNames()).toHaveLength(3);

    // cmdk's matching is fuzzy and ranked: the best match comes first, a non-match goes.
    type('opus');
    await waitFor(() => expect(optionNames()[0]).toBe('Claude Opus Anthropic'));
    expect(optionNames()).not.toContain('GPT-5 OpenAI');
    type('gpt');
    await waitFor(() => expect(optionNames()).toEqual(['GPT-5 OpenAI']));

    fireEvent.click(screen.getByRole('option', { name: 'GPT-5 OpenAI' }));
    expect(onChange).toHaveBeenCalledWith('openai/gpt-5');
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger()));
    expect(trigger().textContent).toBe('GPT-5');
  });

  it('the keyboard: arrows move the highlight from the chosen option, Enter picks, Escape closes back to the trigger', async () => {
    const onChange = vi.fn();
    render(<Controlled value="anthropic/claude-opus" onChange={onChange} />);
    await open();
    // The highlight starts on the current choice.
    await waitFor(() => expect(highlighted()?.textContent).toBe('Claude Opus Anthropic'));
    fireEvent.keyDown(search(), { key: 'ArrowDown' });
    await waitFor(() => expect(highlighted()?.textContent).toBe('GPT-5 OpenAI'));
    fireEvent.keyDown(search(), { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('openai/gpt-5');
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger()));

    await open();
    fireEvent.keyDown(search(), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger()));
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('filtering matches the description and the value too (a model picker: search by provider and by model ref)', async () => {
    const shared: readonly ComboboxOption[] = [
      { value: 'm-1', label: 'Shared model', description: 'OpenRouter' },
      { value: 'm-2', label: 'Shared model', description: 'Bedrock' },
    ];
    render(<Combobox {...base} options={shared} />);
    await open();
    type('bedrock');
    await waitFor(() => expect(optionNames()).toEqual(['Shared model Bedrock']));
    type('m-1');
    await waitFor(() => expect(optionNames()).toEqual(['Shared model OpenRouter']));
  });

  it('the chosen option is checked: aria-checked plus a decorative check; the others carry no aria-checked', async () => {
    render(<Combobox {...base} value="anthropic/claude-sonnet" />);
    await open();
    const chosen = screen.getByRole('option', { name: 'Claude Sonnet Anthropic' });
    expect(chosen.getAttribute('aria-checked')).toBe('true');
    expect(chosen.querySelector('svg')!.getAttribute('aria-hidden')).toBe('true');
    for (const name of ['Claude Opus Anthropic', 'GPT-5 OpenAI']) {
      const other = screen.getByRole('option', { name });
      expect(other.hasAttribute('aria-checked')).toBe(false);
      expect(other.querySelector('svg')).toBeNull();
    }
  });

  it('groups render with headings; options in two groups with one label are told apart by group', async () => {
    const onChange = vi.fn();
    render(<Combobox {...base} options={GROUPS} onChange={onChange} />);
    await open();
    const anthropic = screen.getByRole('group', { name: 'Anthropic' });
    const openrouter = screen.getByRole('group', { name: 'OpenRouter' });
    expect(within(anthropic).getAllByRole('option').map((o) => o.textContent)).toEqual(['Shared model', 'Opus']);
    expect(within(openrouter).getAllByRole('option').map((o) => o.textContent)).toEqual(['Shared model', 'Llama']);

    // The group's label is a search keyword: "openrouter" finds both of its models.
    type('openrouter');
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(2));
    expect(screen.queryByRole('group', { name: 'Anthropic' })).toBeNull();
    fireEvent.click(within(screen.getByRole('group', { name: 'OpenRouter' })).getByRole('option', { name: 'Shared model' }));
    expect(onChange).toHaveBeenCalledWith('openrouter/shared');
  });

  it('custom offers the typed text when nothing matches exactly', async () => {
    const onChange = vi.fn();
    const connectors: readonly ComboboxOption[] = [{ value: 'github', label: 'github' }, { value: 'linear', label: 'linear' }];
    render(
      <Combobox
        {...base}
        label="Connectors"
        placeholder="Add connector"
        searchLabel="Search or type a connector id"
        emptyText="No connectors found."
        options={connectors}
        onChange={onChange}
        custom={(q) => (q === 'linear-old' ? null : `Add “${q}”`)}
      />,
    );
    await open('Connectors');
    const box = () => search('Search or type a connector id');
    // Nothing typed: no custom choice.
    expect(screen.queryByRole('option', { name: /^Add/ })).toBeNull();

    // An exact match offers no custom choice.
    fireEvent.change(box(), { target: { value: 'github' } });
    await waitFor(() => expect(optionNames()).toEqual(['github']));

    // Nothing matches: the custom choice is offered and highlighted, and "no matches" is not shown.
    fireEvent.change(box(), { target: { value: '  my-thing ' } });
    const add = await screen.findByRole('option', { name: 'Add “my-thing”' });
    expect(optionNames()).toEqual(['Add “my-thing”']);
    expect(screen.getByRole('status').textContent).toBe('');
    await waitFor(() => expect(add.getAttribute('aria-selected')).toBe('true'));

    // custom returns null ("already added"): no custom choice, and the empty text shows.
    fireEvent.change(box(), { target: { value: 'linear-old' } });
    await waitFor(() => expect(screen.queryByRole('option', { name: /^Add/ })).toBeNull());
    expect(screen.getByRole('status').textContent).toBe('No connectors found.');
    expect(screen.queryByRole('listbox')).toBeNull();

    fireEvent.change(box(), { target: { value: 'my-thing' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Add “my-thing”' }));
    expect(onChange).toHaveBeenCalledWith('my-thing');
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
  });

  it('remote search: onQueryChange gets each query; options are not filtered locally; notice is a status; emptyText shows when there are no options', async () => {
    const onQueryChange = vi.fn();
    const { rerender } = render(<Combobox {...base} options={MODELS} onQueryChange={onQueryChange} />);
    await open();
    type('zz');
    type('zzz');
    expect(onQueryChange.mock.calls.map((c) => c[0])).toEqual(['zz', 'zzz']);
    // The caller filters: every option it passes is shown, whatever was typed.
    expect(screen.getAllByRole('option')).toHaveLength(3);

    // The status region is always there, so a notice is announced when it appears.
    const status = screen.getByRole('status');
    expect(status.textContent).toBe('');
    rerender(<Combobox {...base} options={[]} onQueryChange={onQueryChange} notice="Searching…" />);
    expect(screen.getByRole('status').textContent).toBe('Searching…');
    // "No matches" is not shown while a notice says why.
    expect(screen.queryByText('No model matches.')).toBeNull();

    // While a notice shows, an empty listbox is hidden (a listbox needs options); with none, the empty text is the status.
    expect(screen.queryByRole('listbox')).toBeNull();
    rerender(<Combobox {...base} options={[]} onQueryChange={onQueryChange} />);
    expect(screen.getByRole('status').textContent).toBe('No model matches.');
    expect(screen.queryByRole('listbox')).toBeNull();
    // Options back: the list shows again and the status clears.
    rerender(<Combobox {...base} options={MODELS} onQueryChange={onQueryChange} />);
    await screen.findByRole('listbox');
    expect(screen.getByRole('status').textContent).toBe('');

    // Closing clears the query, and the caller hears so (it can drop a search in flight).
    fireEvent.keyDown(search(), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    expect(onQueryChange).toHaveBeenLastCalledWith('');
    await open();
    expect(search().value).toBe('');
  });

  it('the search box is named by searchLabel, with it as its placeholder; searchMaxLength caps it', async () => {
    render(<Combobox {...base} searchMaxLength={64} />);
    await open();
    const box = search();
    expect(box.getAttribute('placeholder')).toBe('Search models');
    expect(box.maxLength).toBe(64);
    // The listbox and the popover are named by the field's label.
    expect(screen.getByRole('listbox', { name: 'Model' })).toBeTruthy();
    expect(screen.getByRole('dialog', { name: 'Model' })).toBeTruthy();
  });

  it('searchDisabled turns off only the search box: options are still picked by pointer and keyboard', async () => {
    const onChange = vi.fn();
    render(<Combobox {...base} searchDisabled onChange={onChange} />);
    await open();
    expect(search().disabled).toBe(true);
    // Focus sits on the listbox: named by the field's label, it carries aria-activedescendant, so a screen reader hears
    // each option the arrows reach; its keys reach cmdk's handler, so the arrows and Enter still work.
    const listbox = screen.getByRole('listbox', { name: 'Model' });
    await waitFor(() => expect(document.activeElement).toBe(listbox));
    const active = () => document.getElementById(listbox.getAttribute('aria-activedescendant') ?? '');
    await waitFor(() => expect(highlighted()?.textContent).toBe('Claude Sonnet Anthropic'));
    // cmdk 1.1.1 sets aria-activedescendant from the first move on (the option highlighted on open isn't one yet, on
    // the search box either); from then on it names the highlighted option.
    fireEvent.keyDown(listbox, { key: 'ArrowDown' });
    await waitFor(() => expect(highlighted()?.textContent).toBe('Claude Opus Anthropic'));
    await waitFor(() => expect(active()).toBe(highlighted()));
    fireEvent.keyDown(listbox, { key: 'ArrowDown' });
    await waitFor(() => expect(active()?.textContent).toBe('GPT-5 OpenAI'));
    fireEvent.keyDown(listbox, { key: 'ArrowUp' });
    await waitFor(() => expect(active()?.textContent).toBe('Claude Opus Anthropic'));
    expect(active()).toBe(highlighted());
    expect(document.activeElement).toBe(listbox);
    fireEvent.keyDown(listbox, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('anthropic/claude-opus');
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());

    await open();
    fireEvent.click(screen.getByRole('option', { name: 'GPT-5 OpenAI' }));
    expect(onChange).toHaveBeenLastCalledWith('openai/gpt-5');
  });

  it('searchDisabled with nothing to pick: focus lands on the popover, named by the field label, and its status says why', async () => {
    render(<Combobox {...base} searchDisabled options={[]} onQueryChange={() => {}} />);
    fireEvent.click(trigger());
    const dialog = await screen.findByRole('dialog', { name: 'Model' });
    await waitFor(() => expect(document.activeElement).toBe(dialog));
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(within(dialog).getByRole('status').textContent).toBe('No model matches.');
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger()));
  });

  it('disabled: the trigger is disabled and never opens', () => {
    render(<Combobox {...base} disabled />);
    const t = trigger() as HTMLButtonElement;
    expect(t.disabled).toBe(true);
    fireEvent.click(t);
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('labels are inert, isolated text and wrap (Review Focus 4)', async () => {
    const hostile = '<img src=x onerror=alert(1)>';
    const rlo = '‮gnp.exe';
    const long = 'x'.repeat(200);
    const groups: readonly ComboboxGroup[] = [
      { label: hostile, options: [{ value: 'a', label: hostile, description: rlo }, { value: 'b', label: long }] },
      { label: rlo, options: [{ value: 'c', label: rlo, description: hostile }] },
    ];
    const { rerender } = render(<Combobox {...base} options={groups} value="a" notice={long} />);
    const isolated = (el: Element | null | undefined, text: string) => {
      const bdi = el?.tagName === 'BDI' ? el : el?.querySelector('bdi');
      expect(bdi, text).toBeTruthy();
      expect(bdi!.textContent).toBe(text);
      expect(bdi!.className).toContain('ax-min-w-none');
      expect(bdi!.className).toContain('ax-break-words');
    };
    // The trigger's text: the chosen label, the raw value, the placeholder.
    isolated(trigger(), hostile);
    rerender(<Combobox {...base} options={groups} value={long} notice={long} />);
    isolated(trigger(), long);
    rerender(<Combobox {...base} options={groups} value={null} placeholder={rlo} notice={long} />);
    isolated(trigger(), rlo);

    await open();
    expect(document.querySelector('img')).toBeNull();
    const options = screen.getAllByRole('option');
    expect(options).toHaveLength(3);
    const bdis = (el: Element) => [...el.querySelectorAll('bdi')].map((b) => b.textContent);
    expect(bdis(options[0]!)).toEqual([hostile, rlo]);
    expect(bdis(options[1]!)).toEqual([long]);
    expect(bdis(options[2]!)).toEqual([rlo, hostile]);
    for (const b of options.flatMap((o) => [...o.querySelectorAll('bdi')])) {
      expect(b.className).toContain('ax-min-w-none');
      expect(b.className).toContain('ax-break-words');
    }
    // Named by the label then the description, as text.
    expect(options[0]!.getAttribute('aria-labelledby')!.split(' ').map((id) => document.getElementById(id)!.textContent)).toEqual([hostile, rlo]);
    isolated(screen.getByRole('group', { name: hostile }).parentElement!.querySelector('[cmdk-group-heading]'), hostile);
    isolated(screen.getByRole('group', { name: rlo }).parentElement!.querySelector('[cmdk-group-heading]'), rlo);
    isolated(screen.getByRole('status'), long);

    rerender(<Combobox {...base} options={[]} emptyText={hostile} />);
    await waitFor(() => expect(screen.queryAllByRole('option')).toHaveLength(0));
    isolated(screen.getByText(hostile, { selector: 'bdi' }).parentElement, hostile);
    expect(document.querySelector('img')).toBeNull();
  });

  it('the trigger has the same outline and corners as a TextField', () => {
    render(<Combobox {...base} />);
    const cls = screen.getByRole('combobox', { name: 'Model' }).className.split(' ');
    expect(cls).toEqual(expect.arrayContaining(['ax-rounded-md', 'ax-border', 'ax-border-solid', 'ax-border-line-input']));
  });

  it('the custom choice is isolated text too, and typed markup stays text', async () => {
    render(<Combobox {...base} custom={(q) => `Add “${q}”`} />);
    await open();
    await act(async () => type('<img src=x>'));
    const add = await screen.findByRole('option', { name: 'Add “<img src=x>”' });
    expect(document.querySelector('img')).toBeNull();
    const bdi = add.querySelector('bdi')!;
    expect(bdi.textContent).toBe('Add “<img src=x>”');
    expect(bdi.className).toContain('ax-break-words');
  });
});
