// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Button, Tabs, type TabsProps } from '../index.js';

// Keep Radix's Root as it is, but remember the onValueChange Tabs gives it, so a test can call it with a value no tab
// has: the one way to see that Tabs passes on only a rendered value.
const radix = vi.hoisted(() => ({ onValueChange: null as ((value: string) => void) | null }));
vi.mock('@radix-ui/react-tabs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@radix-ui/react-tabs')>();
  const Root = (props: import('@radix-ui/react-tabs').TabsProps) => {
    radix.onValueChange = props.onValueChange ?? null;
    return <actual.Root {...props} />;
  };
  return { ...actual, Root };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  radix.onValueChange = null;
});

type V = 'skills' | 'models' | 'routines';

function Harness({ onChange, action }: { onChange?: (v: V) => void; action?: TabsProps<V>['action'] }) {
  const [value, setValue] = useState<V>('skills');
  return (
    <Tabs
      label="Settings sections"
      value={value}
      onChange={(v) => {
        onChange?.(v);
        setValue(v);
      }}
      action={action}
      tabs={[
        { value: 'skills', label: 'Skills', panel: <input aria-label="Search skills" /> },
        { value: 'models', label: 'Models', panel: <p>Model list</p> },
        { value: 'routines', label: 'Routines', panel: <p>Routine list</p> },
      ]}
    />
  );
}

const tab = (name: string) => screen.getByRole('tab', { name });

describe('Tabs', () => {
  it('names the tab list by its label', () => {
    render(<Harness />);
    expect(screen.getByRole('tablist', { name: 'Settings sections' })).toBeTruthy();
    expect(screen.getAllByRole('tab')).toHaveLength(3);
  });

  it('writes no style attribute in the browser either', () => {
    const { container } = render(<Harness action={<Button>Pick</Button>} />);
    expect(container.querySelector('[style]')).toBeNull();
  });

  it('selects by mouseDown and by arrow keys', async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    expect(tab('Skills').getAttribute('aria-selected')).toBe('true');
    expect(tab('Models').getAttribute('aria-selected')).toBe('false');

    fireEvent.mouseDown(tab('Models'), { button: 0, ctrlKey: false });
    expect(tab('Models').getAttribute('aria-selected')).toBe('true');
    expect(tab('Skills').getAttribute('aria-selected')).toBe('false');
    expect(onChange).toHaveBeenLastCalledWith('models');

    // Automatic activation: the arrow moves focus to the next tab, and focus selects it.
    act(() => tab('Models').focus());
    fireEvent.keyDown(tab('Models'), { key: 'ArrowRight' });
    await waitFor(() => expect(tab('Routines').getAttribute('aria-selected')).toBe('true'));
    expect(document.activeElement).toBe(tab('Routines'));
    expect(onChange).toHaveBeenLastCalledWith('routines');
  });

  it('panels stay mounted; inactive ones are hidden', () => {
    render(<Harness />);
    const panels = screen.getAllByRole('tabpanel', { hidden: true });
    expect(panels).toHaveLength(3);
    expect(panels.map((p) => p.hasAttribute('hidden'))).toEqual([false, true, true]);
    expect(screen.getAllByRole('tabpanel')).toHaveLength(1);

    const search = screen.getByRole('textbox', { name: 'Search skills' }) as HTMLInputElement;
    fireEvent.change(search, { target: { value: 'calendar' } });
    fireEvent.mouseDown(tab('Models'), { button: 0, ctrlKey: false });
    expect(screen.getAllByRole('tabpanel')).toHaveLength(1);
    expect(screen.getByRole('tabpanel').textContent).toBe('Model list');
    expect(screen.queryByRole('textbox', { name: 'Search skills' })).toBeNull();

    fireEvent.mouseDown(tab('Skills'), { button: 0, ctrlKey: false });
    expect((screen.getByRole('textbox', { name: 'Search skills' }) as HTMLInputElement).value).toBe('calendar');
  });

  it('tabs and panels point at each other', () => {
    render(<Harness />);
    const panels = screen.getAllByRole('tabpanel', { hidden: true });
    const tabs = screen.getAllByRole('tab');
    const ids = new Set<string>();
    tabs.forEach((t, i) => {
      const panel = panels[i]!;
      expect(t.id).not.toBe('');
      expect(panel.id).not.toBe('');
      expect(t.getAttribute('aria-controls')).toBe(panel.id);
      expect(panel.getAttribute('aria-labelledby')).toBe(t.id);
      expect(panel.getAttribute('tabindex')).toBe('0');
      expect(document.getElementById(t.id)).toBe(t);
      expect(document.getElementById(panel.id)).toBe(panel);
      ids.add(t.id).add(panel.id);
    });
    expect(ids.size).toBe(6);
    // Each panel is named by its tab.
    expect(screen.getByRole('tabpanel', { name: 'Skills' })).toBe(panels[0]);
  });

  it('the action sits outside the tab list', () => {
    render(<Harness action={<Button>Pick</Button>} />);
    const tablist = screen.getByRole('tablist');
    expect(within(tablist).queryByRole('button', { name: 'Pick' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Pick' })).toBeTruthy();
  });

  it('onChange gets only a rendered value', () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    expect(radix.onValueChange).not.toBeNull();
    act(() => radix.onValueChange!('ghost'));
    act(() => radix.onValueChange!(''));
    expect(onChange).not.toHaveBeenCalled();
    expect(tab('Skills').getAttribute('aria-selected')).toBe('true');
    act(() => radix.onValueChange!('routines'));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('routines');
  });

  it('tab labels are isolated text that wraps, never markup', () => {
    const hostile = '<img src=x onerror=alert(1)>';
    const rlo = '\u202Egnp.exe';
    const long = 'x'.repeat(200);
    render(
      <Tabs
        label="Agents"
        value="a"
        onChange={() => {}}
        tabs={[
          { value: 'a', label: hostile, panel: 'A' },
          { value: 'b', label: rlo, panel: 'B' },
          { value: 'c', label: long, panel: 'C' },
        ]}
      />,
    );
    const [a, b, c] = screen.getAllByRole('tab');
    expect(a!.querySelector('img')).toBeNull();
    expect(a!.querySelector('bdi')?.textContent).toBe(hostile);
    expect(b!.querySelector('bdi')?.textContent).toBe(rlo);
    const bdi = c!.querySelector('bdi')!;
    expect(bdi.textContent).toBe(long);
    expect(bdi.className).toMatch(/ax-break-words/);
    expect(bdi.className).toMatch(/ax-min-w-none/);
    // A tab may shrink below its label's longest word, and the list wraps rather than scrolling the page sideways.
    expect(c!.className).toMatch(/ax-min-w-none/);
    expect(screen.getByRole('tablist').className).toMatch(/ax-flex-wrap/);
  });

  it('every tab is selectable and only the selected one looks selected', () => {
    render(<Harness />);
    const [skills, models] = screen.getAllByRole('tab');
    // One selected style, keyed off aria-selected, so the look cannot drift from the state.
    expect(skills!.className).toBe(models!.className);
    expect(skills!.className).toMatch(/aria-selected:/);
  });
});

describe('Tabs: no line across', () => {
  it('the row draws no border; only the current tab is underlined, in the text colour', () => {
    render(
      <Tabs
        label="Views"
        value="one"
        onChange={() => {}}
        tabs={[
          { value: 'one', label: 'One', panel: 'a' },
          { value: 'two', label: 'Two', panel: 'b' },
        ]}
      />,
    );
    const row = screen.getByRole('tablist').parentElement!;
    expect(row.className).not.toMatch(/ax-border/);
    const current = screen.getByRole('tab', { name: 'One', selected: true });
    expect(current.className).toContain('aria-selected:ax-border-fg');
    expect(current.className).not.toContain('ax-border-action');
  });
});
