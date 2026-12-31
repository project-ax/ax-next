// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Columns2, FileText, ListTodo } from 'lucide-react';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Fieldset, ToggleGroup } from '../index.js';
import type { ToggleGroupItem } from '../index.js';

afterEach(cleanup);

// Radix popper (the item tooltips) measures with ResizeObserver, which jsdom lacks.
beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

type Verdict = 'allow' | 'ask' | 'never';
const VERDICTS: ToggleGroupItem<Verdict>[] = [
  { value: 'allow', label: 'Allow' },
  { value: 'ask', label: 'Ask' },
  { value: 'never', label: 'Never' },
];

type Day = 'mon' | 'tue' | 'wed';
const DAYS: ToggleGroupItem<Day>[] = [
  { value: 'mon', label: 'Mon' },
  { value: 'tue', label: 'Tue' },
  { value: 'wed', label: 'Wed' },
];

// Read the description the way the browser does: the text of each aria-describedby target.
function description(el: HTMLElement): string {
  return (el.getAttribute('aria-describedby') ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ')
    .trim();
}

describe('ToggleGroup single', () => {
  // Radix renders single mode as role="radio" + aria-checked inside role="group" (no aria-pressed). Callers' tests
  // query the same way: getByRole('radio', { name }) and aria-checked.
  it('pressing an item calls onChange with its value, and the pressed item is checked', () => {
    const onChange = vi.fn();
    render(<ToggleGroup type="single" label="Permission" items={VERDICTS} value="ask" onChange={onChange} />);
    const group = screen.getByRole('group', { name: 'Permission' });
    const ask = within(group).getByRole('radio', { name: 'Ask' });
    expect(ask.getAttribute('aria-checked')).toBe('true');
    expect(ask.hasAttribute('aria-pressed')).toBe(false);
    expect(screen.getByRole('radio', { name: 'Allow' }).getAttribute('aria-checked')).toBe('false');
    fireEvent.click(screen.getByRole('radio', { name: 'Never' }));
    expect(onChange).toHaveBeenCalledWith('never');
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('value null: nothing is checked', () => {
    render(<ToggleGroup type="single" label="Panel" items={VERDICTS} value={null} onChange={() => {}} />);
    for (const r of screen.getAllByRole('radio')) expect(r.getAttribute('aria-checked')).toBe('false');
  });

  it('required: pressing the chosen item does not call onChange', () => {
    const onChange = vi.fn();
    render(<ToggleGroup type="single" required label="Permission" items={VERDICTS} value="ask" onChange={onChange} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Ask' }));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole('radio', { name: 'Ask' }).getAttribute('aria-checked')).toBe('true');
  });

  it('not required: pressing the chosen item calls onChange(null)', () => {
    const onChange = vi.fn();
    render(<ToggleGroup type="single" label="Panel" items={VERDICTS} value="ask" onChange={onChange} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Ask' }));
    expect(onChange).toHaveBeenCalledWith(null);
  });
});

describe('ToggleGroup multiple', () => {
  it('pressing toggles membership, and onChange receives the values in items order', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <ToggleGroup type="multiple" label="Active days" items={DAYS} value={['wed']} onChange={onChange} />,
    );
    const mon = screen.getByRole('button', { name: 'Mon' });
    expect(mon.getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByRole('button', { name: 'Wed' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(mon);
    expect(onChange).toHaveBeenLastCalledWith(['mon', 'wed']);
    rerender(<ToggleGroup type="multiple" label="Active days" items={DAYS} value={['wed', 'mon']} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Wed' }));
    expect(onChange).toHaveBeenLastCalledWith(['mon']);
    fireEvent.click(screen.getByRole('button', { name: 'Tue' }));
    expect(onChange).toHaveBeenLastCalledWith(['mon', 'tue', 'wed']);
  });
});

describe('ToggleGroup types', () => {
  it('infers the value type from items alone, so a typed setter fits either type', () => {
    const setDays = vi.fn<(days: Day[]) => void>();
    const setVerdict = vi.fn<(verdict: Verdict | null) => void>();
    render(
      <>
        <ToggleGroup type="multiple" label="Active days" items={DAYS} value={['mon']} onChange={setDays} />
        <ToggleGroup type="single" label="Permission" items={VERDICTS} value={null} onChange={setVerdict} />
      </>,
    );
    // @ts-expect-error not one of the items' values
    void (<ToggleGroup type="multiple" label="Active days" items={DAYS} value={['sun']} onChange={setDays} />);
    fireEvent.click(screen.getByRole('button', { name: 'Tue' }));
    expect(setDays).toHaveBeenCalledWith(['mon', 'tue']);
  });
});

describe('ToggleGroup states', () => {
  const REASON = 'Your admin set this connector to Ask at most.';

  it('disabledReason: the item stays focusable, is aria-disabled, is described by the reason, and a press does not call onChange', async () => {
    const onChange = vi.fn();
    const items: ToggleGroupItem<Verdict>[] = [
      { value: 'allow', label: 'Allow', disabledReason: REASON },
      { value: 'ask', label: 'Ask' },
    ];
    render(<ToggleGroup type="single" required label="Permission" items={items} value="ask" onChange={onChange} />);
    const allow = screen.getByRole('radio', { name: 'Allow', description: REASON });
    expect(allow.getAttribute('aria-disabled')).toBe('true');
    expect((allow as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(allow);
    expect(onChange).not.toHaveBeenCalled();
    await act(async () => {
      allow.focus();
    });
    expect(document.activeElement).toBe(allow);
    expect((await screen.findByRole('tooltip')).textContent).toContain(REASON);
    expect(description(allow)).toBe(REASON);
  });

  it('busy: aria-busy on the group, and no press calls onChange', () => {
    const onChange = vi.fn();
    render(<ToggleGroup type="multiple" busy label="Active days" items={DAYS} value={['mon']} onChange={onChange} />);
    expect(screen.getByRole('group', { name: 'Active days' }).getAttribute('aria-busy')).toBe('true');
    for (const b of screen.getAllByRole('button')) fireEvent.click(b);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('busy single: no press calls onChange', () => {
    const onChange = vi.fn();
    render(<ToggleGroup type="single" busy label="Permission" items={VERDICTS} value="ask" onChange={onChange} />);
    for (const r of screen.getAllByRole('radio')) fireEvent.click(r);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('disabled: every item is disabled', () => {
    render(<ToggleGroup type="multiple" disabled label="Active days" items={DAYS} value={[]} onChange={() => {}} />);
    for (const b of screen.getAllByRole('button')) expect((b as HTMLButtonElement).disabled).toBe(true);
  });

  it('icon item: the accessible name is label, and the tooltip shows label on focus', async () => {
    type Panel = 'files' | 'tasks';
    render(
      <ToggleGroup<Panel>
        type="single"
        label="Side panel"
        items={[
          { value: 'files', label: 'Files', icon: FileText },
          { value: 'tasks', label: 'Tasks', icon: ListTodo },
        ]}
        value={null}
        onChange={() => {}}
      />,
    );
    const files = screen.getByRole('radio', { name: 'Files' });
    expect(files.textContent).toBe('');
    expect(files.querySelector('svg')!.getAttribute('aria-hidden')).toBe('true');
    expect(screen.queryByRole('tooltip')).toBeNull();
    await act(async () => {
      files.focus();
    });
    expect((await screen.findByRole('tooltip')).textContent).toBe('Files');
  });

  it('dot: a mark that is aria-hidden; the label carries the news', () => {
    render(
      <ToggleGroup
        type="single"
        label="Side panel"
        items={[{ value: 'tasks', label: 'Tasks, new updates', icon: Columns2, dot: true }]}
        value={null}
        onChange={() => {}}
      />,
    );
    const tasks = screen.getByRole('radio', { name: 'Tasks, new updates' });
    const dot = tasks.querySelector('[data-dot]');
    expect(dot).not.toBeNull();
    expect(dot!.getAttribute('aria-hidden')).toBe('true');
  });

  it('arrow keys move focus between items', async () => {
    render(<ToggleGroup type="multiple" label="Active days" items={DAYS} value={[]} onChange={() => {}} />);
    const [mon, tue, wed] = screen.getAllByRole('button');
    act(() => mon!.focus());
    // Radix's roving focus moves focus on the next tick.
    fireEvent.keyDown(mon!, { key: 'ArrowRight' });
    await waitFor(() => expect(document.activeElement).toBe(tue));
    fireEvent.keyDown(tue!, { key: 'ArrowRight' });
    await waitFor(() => expect(document.activeElement).toBe(wed));
    fireEvent.keyDown(wed!, { key: 'ArrowLeft' });
    await waitFor(() => expect(document.activeElement).toBe(tue));
  });

  it('focusing the group lands on the pressed item, which becomes the one item Tab stop', () => {
    render(<ToggleGroup type="multiple" label="Active days" items={DAYS} value={['tue']} onChange={() => {}} />);
    const group = screen.getByRole('group', { name: 'Active days' });
    // Radix keeps the group itself focusable (tabIndex 0) and hands its focus to the pressed item.
    expect(group.tabIndex).toBe(0);
    expect(screen.getAllByRole('button').map((b) => b.tabIndex)).toEqual([-1, -1, -1]);
    act(() => group.focus());
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Tue' }));
    expect(screen.getAllByRole('button').map((b) => b.tabIndex)).toEqual([-1, 0, -1]);
  });

  it('arrow keys move focus between icon items too (each wrapped in its tooltip trigger)', async () => {
    type Panel = 'files' | 'tasks' | 'learned';
    render(
      <ToggleGroup<Panel>
        type="single"
        label="Side panel"
        items={[
          { value: 'files', label: 'Files', icon: FileText },
          { value: 'tasks', label: 'Tasks', icon: ListTodo, dot: true },
          { value: 'learned', label: 'Learned', icon: Columns2 },
        ]}
        value={null}
        onChange={() => {}}
      />,
    );
    const [files, tasks, learned] = screen.getAllByRole('radio');
    act(() => files!.focus());
    fireEvent.keyDown(files!, { key: 'ArrowRight' });
    await waitFor(() => expect(document.activeElement).toBe(tasks));
    fireEvent.keyDown(tasks!, { key: 'ArrowRight' });
    await waitFor(() => expect(document.activeElement).toBe(learned));
    // loop: past the last item focus wraps to the first.
    fireEvent.keyDown(learned!, { key: 'ArrowRight' });
    await waitFor(() => expect(document.activeElement).toBe(files));
    fireEvent.keyDown(files!, { key: 'ArrowLeft' });
    await waitFor(() => expect(document.activeElement).toBe(learned));
  });

  it('multiple: a disabledReason item ignores a press and is described by its reason', () => {
    const onChange = vi.fn();
    const REASON_DAY = 'Routines never run on Wednesdays.';
    const items: ToggleGroupItem<Day>[] = [
      { value: 'mon', label: 'Mon' },
      { value: 'wed', label: 'Wed', disabledReason: REASON_DAY },
    ];
    render(<ToggleGroup type="multiple" label="Active days" items={items} value={['mon']} onChange={onChange} />);
    const wed = screen.getByRole('button', { name: 'Wed', description: REASON_DAY });
    expect(wed.getAttribute('aria-disabled')).toBe('true');
    expect((wed as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(wed);
    expect(onChange).not.toHaveBeenCalled();
    expect(wed.getAttribute('aria-pressed')).toBe('false');
    // The pressable item still works.
    fireEvent.click(screen.getByRole('button', { name: 'Mon' }));
    expect(onChange).toHaveBeenCalledWith([]);
  });

  // Off and on differ by the fill, the weight and, in high contrast, which drops the fill, the outline.
  it('on is a stronger fill and medium weight, off is plain words; neither changes colour', () => {
    render(<ToggleGroup type="multiple" label="Active days" items={DAYS} value={['mon']} onChange={() => {}} />);
    const cls = screen.getAllByRole('button')[0]!.getAttribute('class')!.split(' ');
    expect(cls).toEqual(
      expect.arrayContaining(['ax-bg-transparent', 'ax-text-fg', 'ax-border', 'ax-border-solid', 'ax-border-transparent']),
    );
    for (const on of ['aria-pressed:', 'aria-checked:']) {
      expect(cls).toEqual(expect.arrayContaining([`${on}ax-bg-fill-hover`, `${on}ax-text-body-strong`]));
      expect(cls).toContain(`forced-colors:${on}ax-border-system-text`);
    }
    expect(cls).toContain('forced-colors:ax-border-system-canvas');
    expect(cls.filter((c) => /accent|ax-text-fg-muted|ax-border-line/.test(c))).toEqual([]);
  });

  it('a blocked or busy item gets no hover fill and a not-allowed or wait cursor', () => {
    const items: ToggleGroupItem<Day>[] = [
      { value: 'mon', label: 'Mon' },
      { value: 'tue', label: 'Tue', disabledReason: 'No.' },
    ];
    const { rerender } = render(<ToggleGroup type="multiple" label="Days" items={items} value={[]} onChange={() => {}} />);
    const cls = (name: string) => screen.getByRole('button', { name }).getAttribute('class')!.split(' ');
    expect(cls('Mon')).toContain('hover:ax-bg-fill');
    expect(cls('Tue')).not.toContain('hover:ax-bg-fill');
    expect(cls('Tue')).toContain('aria-disabled:ax-cursor-not-allowed');
    rerender(<ToggleGroup type="multiple" busy label="Days" items={items} value={[]} onChange={() => {}} />);
    for (const name of ['Mon', 'Tue']) {
      expect(cls(name)).not.toContain('hover:ax-bg-fill');
      expect(cls(name)).toContain('ax-cursor-wait');
    }
  });

  it('invalid + aria-describedby land on the group', () => {
    render(
      <>
        <p id="days-error">Pick at least one day.</p>
        <ToggleGroup
          type="multiple"
          invalid
          aria-describedby="days-error"
          label="Active days"
          items={DAYS}
          value={[]}
          onChange={() => {}}
        />
      </>,
    );
    const group = screen.getByRole('group', { name: 'Active days', description: 'Pick at least one day.' });
    expect(group.getAttribute('aria-invalid')).toBe('true');
  });

  it('ssr: renderToString does not throw and emits no inline style', () => {
    const html = renderToString(<ToggleGroup type="multiple" label="Days" items={DAYS} value={['mon']} onChange={() => {}} />);
    expect(html).toContain('aria-pressed="true"');
    expect(html).not.toContain('style=');
  });
});

describe('ToggleGroup inFieldset', () => {
  const setup = (extra: object = {}) =>
    render(
      <Fieldset legend="Active days" description="Pick the days it runs.">
        <ToggleGroup type="multiple" inFieldset items={DAYS} value={[]} onChange={() => {}} {...extra} />
      </Fieldset>,
    );

  it('exactly one group is named "Active days" (the fieldset); the toggle root has no accessible name and no aria-label', () => {
    setup();
    expect(screen.getAllByRole('group', { name: 'Active days' })).toHaveLength(1);
    const root = screen.getAllByRole('group').find((g) => g.querySelector('button') && g.tagName !== 'FIELDSET')!;
    expect(root.getAttribute('role')).toBe('group');
    expect(root.hasAttribute('aria-label')).toBe(false);
    expect(screen.getAllByRole('group')).toHaveLength(2);
  });

  it('keeps invalid and aria-describedby on the root, and arrow keys still reach every item', async () => {
    setup({ invalid: true, 'aria-describedby': 'err' });
    const root = screen.getAllByRole('group').find((g) => g.querySelector('button') && g.tagName !== 'FIELDSET')!;
    expect(root.getAttribute('aria-invalid')).toBe('true');
    expect(root.getAttribute('aria-describedby')).toBe('err');
    const items = screen.getAllByRole('button');
    act(() => items[0]!.focus());
    for (let i = 1; i < items.length; i++) {
      fireEvent.keyDown(items[i - 1]!, { key: 'ArrowRight' });
      await waitFor(() => expect(document.activeElement).toBe(items[i]));
    }
  });
});
