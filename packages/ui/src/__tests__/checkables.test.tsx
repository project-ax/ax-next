// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { Clock, Repeat } from 'lucide-react';
import { createRef, StrictMode, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Checkbox, Fieldset, RadioGroup, Switch, TextField } from '../index.js';
import type { RadioOption } from '../index.js';
import { describeFieldContract } from './field-contract.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describeFieldContract('Checkbox', 'INPUT', (p) => <Checkbox {...p} checked={false} onChange={() => {}} />);
describeFieldContract('Switch', 'INPUT', (p) => <Switch {...p} checked={false} onChange={() => {}} />);

type Kind = 'once' | 'schedule' | 'webhook';
const KINDS: readonly RadioOption<Kind>[] = [
  { value: 'once', label: 'Once', description: 'Runs one time.' },
  { value: 'schedule', label: 'On a schedule', icon: Clock },
  { value: 'webhook', label: 'From a webhook', icon: Repeat, disabled: true },
];

const box = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const radio = (name: string) => screen.getByRole('radio', { name }) as HTMLInputElement;
// An element's accessible description, read straight from aria-describedby (no jest-dom here).
const description = (el: Element) =>
  (el.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .filter(Boolean)
    .map((id) => document.getElementById(id)!.textContent)
    .join(' ');

describe('Checkbox and Switch', () => {
  it('Enter inside a form: a checkbox or radio does nothing, a switch toggles, and nothing submits (Review Focus 2)', () => {
    const onSubmit = vi.fn((e: { preventDefault: () => void }) => e.preventDefault());
    const onCheckbox = vi.fn();
    const onSwitch = vi.fn();
    const onRadio = vi.fn();
    render(
      <form onSubmit={onSubmit}>
        <Checkbox label="Remember me" checked={false} onChange={onCheckbox} />
        <Switch label="Active hours" checked={false} onChange={onSwitch} />
        <RadioGroup label="Kind of task" value="once" onChange={onRadio} options={KINDS} />
        <TextField label="Name" />
      </form>,
    );
    // jsdom never submits on a synthetic keydown (ruling 8): what stops a real browser's implicit submission is the
    // default being prevented, so that is what the test reads. A text field leaves Enter alone, so it still submits.
    expect(fireEvent.keyDown(box('Remember me'), { key: 'Enter' })).toBe(false);
    expect(fireEvent.keyDown(box('Active hours'), { key: 'Enter' })).toBe(false);
    expect(fireEvent.keyDown(radio('On a schedule'), { key: 'Enter' })).toBe(false);
    expect(fireEvent.keyDown(box('Name'), { key: 'Enter' })).toBe(true);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onSwitch).toHaveBeenCalledTimes(1);
    expect(onSwitch).toHaveBeenCalledWith(true);
    expect(onCheckbox).not.toHaveBeenCalled();
    expect(onRadio).not.toHaveBeenCalled();
    // Other keys pass: Space is the native toggle.
    expect(fireEvent.keyDown(box('Remember me'), { key: ' ' })).toBe(true);
  });

  it('checkbox and switch are found by label; role=switch; toBeChecked', () => {
    function Controlled() {
      const [on, setOn] = useState(false);
      const [remember, setRemember] = useState(true);
      return (
        <>
          <Checkbox label="Remember me" checked={remember} onChange={setRemember} name="remember" />
          <Switch label="Active hours" checked={on} onChange={setOn} />
        </>
      );
    }
    render(<Controlled />);
    const check = box('Remember me');
    expect(check.type).toBe('checkbox');
    expect(check.getAttribute('role')).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'Remember me' })).toBe(check);
    expect(check.checked).toBe(true);
    expect(check.name).toBe('remember');
    const toggle = screen.getByRole('switch', { name: 'Active hours' }) as HTMLInputElement;
    expect(toggle).toBe(box('Active hours'));
    expect(toggle.type).toBe('checkbox');
    expect(toggle.checked).toBe(false);

    fireEvent.click(toggle);
    expect(toggle.checked).toBe(true);
    fireEvent.click(check);
    expect(check.checked).toBe(false);
    // The label toggles too.
    fireEvent.click(screen.getByText('Remember me'));
    expect(check.checked).toBe(true);
    // A switch toggles on Enter, both ways.
    fireEvent.keyDown(toggle, { key: 'Enter' });
    expect(toggle.checked).toBe(false);
  });

  it('busy keeps focus, sets aria-disabled and ignores a click', () => {
    const onCheckbox = vi.fn();
    const onSwitch = vi.fn();
    render(
      <>
        <Checkbox label="Remember me" checked={false} onChange={onCheckbox} busy />
        <Switch label="Active hours" checked onChange={onSwitch} busy />
      </>,
    );
    for (const [label, checked, onChange] of [
      ['Remember me', false, onCheckbox],
      ['Active hours', true, onSwitch],
    ] as const) {
      const el = box(label);
      el.focus();
      expect(document.activeElement).toBe(el);
      expect(el.disabled).toBe(false);
      expect(el.getAttribute('aria-disabled')).toBe('true');
      fireEvent.click(el);
      fireEvent.keyDown(el, { key: 'Enter' });
      // React restores the controlled checked state.
      expect(el.checked).toBe(checked);
      expect(onChange).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(el);
    }
  });

  it('disabled is native disabled; not busy means no aria-disabled', () => {
    render(<Switch label="Active hours" checked={false} onChange={() => {}} disabled />);
    expect(box('Active hours').disabled).toBe(true);
    expect(box('Active hours').hasAttribute('aria-disabled')).toBe(false);
  });

  // A browser draws a disabled checkbox or radio dim already. Halved again, which radio was picked couldn't be told.
  it('only the switch dims itself when disabled: the browser dims a native box', () => {
    render(
      <>
        <Checkbox label="Remember me" checked onChange={() => {}} disabled />
        <RadioGroup label="Kind" value="once" onChange={() => {}} options={KINDS} disabled />
        <Switch label="Active hours" checked onChange={() => {}} disabled />
      </>,
    );
    const dims = (el: Element) => el.className.split(' ').filter((c) => c.includes('ax-opacity'));
    for (const el of [box('Remember me'), ...screen.getAllByRole('radio')]) expect(dims(el)).toEqual([]);
    expect(dims(box('Active hours'))).toEqual(['disabled:ax-opacity-50']);
  });

  it('a disabled checkbox or switch ignores a change (jsdom still toggles a disabled checkbox on click)', () => {
    const onBox = vi.fn();
    const onSwitch = vi.fn();
    render(
      <>
        <Checkbox label="Remember me" checked={false} onChange={onBox} disabled />
        <Switch label="Active hours" checked={false} onChange={onSwitch} disabled />
      </>,
    );
    fireEvent.click(box('Remember me'));
    fireEvent.click(box('Active hours'));
    expect(onBox).not.toHaveBeenCalled();
    expect(onSwitch).not.toHaveBeenCalled();
    // React puts the controlled state back.
    expect(box('Remember me').checked).toBe(false);
    expect(box('Active hours').checked).toBe(false);
  });

  // A disabled ancestor fieldset disables its controls without setting their own `disabled`: the guard must see it too.
  it('a checkbox or switch inside a disabled Fieldset ignores a change', () => {
    const onBox = vi.fn();
    const onSwitch = vi.fn();
    render(
      <Fieldset legend="Options" disabled>
        <Checkbox label="Remember me" checked={false} onChange={onBox} />
        <Switch label="Active hours" checked={false} onChange={onSwitch} />
      </Fieldset>,
    );
    expect(box('Remember me').disabled).toBe(false);
    fireEvent.click(box('Remember me'));
    fireEvent.click(box('Active hours'));
    expect(onBox).not.toHaveBeenCalled();
    expect(onSwitch).not.toHaveBeenCalled();
    expect(box('Remember me').checked).toBe(false);
    expect(box('Active hours').checked).toBe(false);
  });

  it('the ref is the input', () => {
    const ref = createRef<HTMLInputElement>();
    render(<Checkbox label="Remember me" checked={false} onChange={() => {}} ref={ref} />);
    expect(ref.current).toBe(box('Remember me'));
  });
});

describe('RadioGroup', () => {
  it('a radio group is a named radiogroup with native radios', () => {
    const onChange = vi.fn();
    const ref = createRef<HTMLInputElement>();
    const { rerender } = render(
      <RadioGroup label="Kind of task" value={null} onChange={onChange} options={KINDS} ref={ref} required />,
    );
    const group = screen.getByRole('radiogroup', { name: 'Kind of task' });
    expect(group.tagName).toBe('FIELDSET');
    const legend = group.querySelector('legend')!;
    expect(group.getAttribute('aria-labelledby')).toBe(legend.id);
    const radios = within(group).getAllByRole('radio') as HTMLInputElement[];
    expect(radios).toHaveLength(3);
    for (const r of radios) {
      expect(r.tagName).toBe('INPUT');
      expect(r.type).toBe('radio');
      expect(r.required).toBe(true);
      expect(r.checked).toBe(false);
    }
    // One shared, generated name: one tab stop, arrow keys move between them (the browser's own radio group).
    expect(new Set(radios.map((r) => r.name)).size).toBe(1);
    expect(radios[0]!.name).not.toBe('');
    expect(radios[2]!.disabled).toBe(true);
    // Nothing checked: the ref lands on the first radio.
    expect(ref.current).toBe(radios[0]);

    fireEvent.click(radio('On a schedule'));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('schedule');

    rerender(<RadioGroup label="Kind of task" value="schedule" onChange={onChange} options={KINDS} ref={ref} name="kind" />);
    expect(radio('On a schedule').checked).toBe(true);
    expect(radio('Once').checked).toBe(false);
    expect(radio('Once').name).toBe('kind');
    // Something checked: the ref lands on it.
    expect(ref.current).toBe(radio('On a schedule'));
  });

  // Focus-the-first-invalid: the ref must land on a radio that can take focus.
  it('the ref skips a disabled first option when nothing is checked, and a disabled checked option', () => {
    const options: readonly RadioOption<Kind>[] = [
      { value: 'once', label: 'Once', disabled: true },
      { value: 'schedule', label: 'On a schedule' },
      { value: 'webhook', label: 'From a webhook' },
    ];
    const ref = createRef<HTMLInputElement>();
    const { rerender } = render(<RadioGroup label="Kind of task" value={null} onChange={() => {}} options={options} ref={ref} />);
    expect(ref.current).toBe(radio('On a schedule'));
    // The checked option is disabled: the ref goes to the first enabled radio instead.
    rerender(<RadioGroup label="Kind of task" value="once" onChange={() => {}} options={options} ref={ref} />);
    expect(radio('Once').checked).toBe(true);
    expect(ref.current).toBe(radio('On a schedule'));
    // An enabled checked option keeps it.
    rerender(<RadioGroup label="Kind of task" value="webhook" onChange={() => {}} options={options} ref={ref} />);
    expect(ref.current).toBe(radio('From a webhook'));
  });

  it("invalid={false} keeps an error that isn't about the choice off the radiogroup's aria-invalid; it still describes it", () => {
    render(<RadioGroup label="Kind of task" value="once" onChange={() => {}} options={KINDS} error="We couldn’t save that." invalid={false} />);
    const group = screen.getByRole('radiogroup', { name: 'Kind of task' });
    expect(group.hasAttribute('aria-invalid')).toBe(false);
    expect(group.getAttribute('aria-describedby')).toBe(screen.getByRole('alert').id);
    cleanup();
    render(<RadioGroup label="Kind of task" value="once" onChange={() => {}} options={KINDS} error="Pick one." />);
    expect(screen.getByRole('radiogroup', { name: 'Kind of task' }).getAttribute('aria-invalid')).toBe('true');
  });

  it('Enter is default-prevented on a radio, then the caller sees it (onKeyDown)', () => {
    const onKeyDown = vi.fn((e: { key: string; defaultPrevented: boolean }) => [e.key, e.defaultPrevented]);
    render(<RadioGroup label="Agent" value="once" onChange={() => {}} options={KINDS} onKeyDown={onKeyDown} />);
    expect(fireEvent.keyDown(radio('Once'), { key: 'Enter' })).toBe(false);
    expect(onKeyDown).toHaveBeenCalledTimes(1);
    expect(onKeyDown.mock.results[0]!.value).toEqual(['Enter', true]);
    expect(fireEvent.keyDown(radio('Once'), { key: 'ArrowDown' })).toBe(true);
    expect(onKeyDown).toHaveBeenCalledTimes(2);
  });

  it('segmented renders the same radios; icons are decorative', () => {
    const onChange = vi.fn();
    render(<RadioGroup label="Kind of task" value="once" onChange={onChange} options={KINDS} appearance="segmented" />);
    const group = screen.getByRole('radiogroup', { name: 'Kind of task' });
    const radios = within(group).getAllByRole('radio') as HTMLInputElement[];
    expect(radios.map((r) => r.type)).toEqual(['radio', 'radio', 'radio']);
    expect(radios.map((r) => r.checked)).toEqual([true, false, false]);
    expect(radio('On a schedule').disabled).toBe(false);
    expect(radio('From a webhook').disabled).toBe(true);
    // Visually hidden, still a real radio: in the tab order and named by its visible label.
    expect(radios[0]!.className).toContain('ax-sr-only');
    expect(radios[0]!.tabIndex).toBe(0);
    const icons = group.querySelectorAll('svg');
    expect(icons).toHaveLength(2);
    for (const svg of icons) expect(svg.getAttribute('aria-hidden')).toBe('true');
    fireEvent.click(radio('On a schedule'));
    expect(onChange).toHaveBeenCalledWith('schedule');
    // The option's description still describes its radio.
    expect(description(radio('Once'))).toBe('Runs one time.');
  });

  // As ToggleGroup: the fill, the weight and, in high contrast, which drops the fill, the outline.
  it('segmented: the picked option is a stronger fill and medium weight, the others plain words', () => {
    render(<RadioGroup label="Kind of task" value="once" onChange={() => {}} options={KINDS} appearance="segmented" />);
    const cls = radio('Once').nextElementSibling!.className.split(' ');
    expect(cls).toEqual(
      expect.arrayContaining([
        ...['ax-bg-transparent', 'ax-text-fg', 'hover:ax-bg-fill', 'ax-border-solid', 'ax-border-transparent'],
        ...['peer-checked:ax-bg-fill-hover', 'peer-checked:ax-text-body-strong'],
        ...['forced-colors:ax-border-system-canvas', 'forced-colors:peer-checked:ax-border-2', 'forced-colors:peer-checked:ax-border-system-text'],
      ]),
    );
    expect(cls.filter((c) => /accent|ax-border-line/.test(c))).toEqual([]);
  });

  // Muted words on a fill are under 4.5:1 in dark, so they are muted only while there is none behind them.
  it('segmented: a description is not muted on a fill', () => {
    const options = [
      { value: 'a', label: 'A', description: 'The first.' },
      { value: 'b', label: 'B', description: 'The second.' },
    ] as const;
    render(<RadioGroup label="Which" value="a" onChange={() => {}} options={options} appearance="segmented" />);
    const cls = (words: string) => screen.getByText(words).parentElement!.className.split(' ');
    expect(cls('The first.')).toContain('ax-text-fg');
    expect(cls('The first.')).not.toContain('ax-text-fg-muted');
    expect(cls('The second.')).toEqual(expect.arrayContaining(['ax-text-fg-muted', 'group-hover:ax-text-fg']));
    expect(radio('B').closest('label')!.className.split(' ')).toContain('ax-group');
  });

  it('option labels are inert, isolated text, and descriptions describe their radio (Review Focus 4)', () => {
    const hostile = '<img src=x onerror=alert(1)>';
    const rlo = '‮gnp.exe';
    const long = 'x'.repeat(200);
    const options = [
      { value: 'a', label: hostile, description: rlo },
      { value: 'b', label: rlo },
      { value: 'c', label: long, description: 'Runs every hour.' },
    ] as const;
    for (const appearance of ['list', 'segmented'] as const) {
      render(<RadioGroup label="Agent" value="a" onChange={() => {}} options={options} appearance={appearance} />);
      expect(document.querySelector('img')).toBeNull();
      for (const text of [hostile, rlo, long]) {
        const bdi = Array.from(document.querySelectorAll('bdi')).find((b) => b.textContent === text)!;
        expect(bdi, `${appearance}: ${text}`).toBeTruthy();
        expect(bdi.className).toContain('ax-min-w-none');
        expect(bdi.className).toContain('ax-break-words');
        expect(radio(text).checked).toBe(text === hostile);
      }
      expect(description(radio(hostile))).toBe(rlo);
      expect(description(radio(long))).toBe('Runs every hour.');
      expect(radio(rlo).hasAttribute('aria-describedby')).toBe(false);
      cleanup();
    }
  });

  it('the group legend, description and error: all inside the fieldset; an error makes the group invalid', () => {
    render(
      <RadioGroup
        label="Use Linear from"
        description="Each tool also has to be set to Allow."
        error="Pick an agent."
        value={null}
        onChange={() => {}}
        options={KINDS}
      />,
    );
    const group = screen.getByRole('radiogroup', { name: 'Use Linear from' });
    expect(screen.getByText('Each tool also has to be set to Allow.').closest('fieldset')).toBe(group);
    expect(screen.getByRole('alert').closest('fieldset')).toBe(group);
    expect(description(group)).toBe('Each tool also has to be set to Allow. Pick an agent.');
    expect(group.getAttribute('aria-invalid')).toBe('true');
    // The legend, then the options, then the description, then the error.
    const order = Array.from(group.querySelectorAll('legend, input, [role="alert"], p')).map((n) =>
      n.tagName === 'INPUT' ? 'radio' : n.getAttribute('role') === 'alert' ? 'alert' : n.tagName === 'LEGEND' ? 'legend' : n.textContent,
    );
    expect(order).toEqual(['legend', 'radio', 'Runs one time.', 'radio', 'radio', 'Each tool also has to be set to Allow.', 'alert']);
  });

  it("hideLabel keeps the legend for screen readers; invalid with the caller's ids; disabled disables every radio", () => {
    render(
      <>
        <p id="form-error">Fix the highlighted fields.</p>
        <RadioGroup label="Kind of connector" hideLabel invalid aria-describedby="form-error" disabled value="once" onChange={() => {}} options={KINDS} />
      </>,
    );
    const group = screen.getByRole('radiogroup', { name: 'Kind of connector' }) as HTMLFieldSetElement;
    expect(group.querySelector('legend')!.className).toBe('ax-sr-only');
    expect(group.getAttribute('aria-invalid')).toBe('true');
    expect(group.getAttribute('aria-describedby')).toBe('form-error');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(group.disabled).toBe(true);
    for (const r of within(group).getAllByRole('radio') as HTMLInputElement[]) expect(r.matches(':disabled')).toBe(true);
  });

  it('the legend is isolated, inert text, and a blank one warns once', () => {
    const hostile = '<img src=x onerror=alert(1)>';
    render(<RadioGroup label={hostile} value={null} onChange={() => {}} options={KINDS} />);
    expect(document.querySelector('img')).toBeNull();
    const legend = screen.getByRole('radiogroup', { name: hostile }).querySelector('legend bdi')!;
    expect(legend.textContent).toBe(hostile);
    expect(legend.className).toContain('ax-break-words');
    cleanup();

    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { rerender } = render(<StrictMode><RadioGroup label=" " value={null} onChange={() => {}} options={KINDS} /></StrictMode>);
    rerender(<StrictMode><RadioGroup label=" " value={null} onChange={() => {}} options={KINDS} /></StrictMode>);
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0]![0])).toMatch(/blank/i);
  });
});

describe('Fieldset', () => {
  it('Fieldset names its group by its legend, disabled disables every control inside, and its error describes the group', () => {
    function Form({ disabled }: { disabled: boolean }) {
      return (
        <Fieldset legend="When to run" description="Pick at least one." error="Choose a trigger." disabled={disabled}>
          <Checkbox label="On a schedule" checked={false} onChange={() => {}} />
          <Switch label="Active hours" checked={false} onChange={() => {}} />
          <TextField label="Hours" />
        </Fieldset>
      );
    }
    const { rerender } = render(<Form disabled={false} />);
    const group = screen.getByRole('group', { name: 'When to run' }) as HTMLFieldSetElement;
    expect(group.tagName).toBe('FIELDSET');
    expect(group.getAttribute('aria-labelledby')).toBe(group.querySelector('legend')!.id);
    expect(description(group)).toBe('Pick at least one. Choose a trigger.');
    expect(screen.getByRole('alert').textContent).toBe('Choose a trigger.');
    // The description sits inside the fieldset, with the error.
    expect(screen.getByText('Pick at least one.').closest('fieldset')).toBe(group);
    expect(screen.getByRole('alert').closest('fieldset')).toBe(group);
    const controls = [box('On a schedule'), box('Active hours'), box('Hours')];
    for (const c of controls) expect(c.matches(':disabled')).toBe(false);

    rerender(<Form disabled />);
    expect(group.disabled).toBe(true);
    for (const c of controls) expect(c.matches(':disabled')).toBe(true);
  });

  it('hideLegend keeps the name for screen readers; the legend is isolated, inert text', () => {
    const hostile = '<img src=x onerror=alert(1)>';
    const rlo = '‮gnp.exe';
    render(
      <>
        <Fieldset legend="Connector details" hideLegend>
          <TextField label="Name" />
        </Fieldset>
        <Fieldset legend={hostile}>x</Fieldset>
        <Fieldset legend={rlo}>y</Fieldset>
      </>,
    );
    const hidden = screen.getByRole('group', { name: 'Connector details' });
    expect(hidden.querySelector('legend')!.className).toBe('ax-sr-only');
    expect(hidden.hasAttribute('aria-describedby')).toBe(false);
    expect(document.querySelector('img')).toBeNull();
    for (const text of [hostile, rlo]) {
      const bdi = screen.getByRole('group', { name: text }).querySelector('legend bdi')!;
      expect(bdi.textContent).toBe(text);
      expect(bdi.className).toContain('ax-min-w-none');
      expect(bdi.className).toContain('ax-break-words');
    }
  });
});
