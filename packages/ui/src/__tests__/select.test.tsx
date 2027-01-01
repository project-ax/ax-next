// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createRef, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Select } from '../index.js';
import type { SelectOption } from '../index.js';
import { describeFieldContract } from './field-contract.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const MODELS: readonly SelectOption[] = [
  { value: 'anthropic/claude-sonnet', label: 'Claude Sonnet' },
  { value: 'anthropic/claude-opus', label: 'Claude Opus' },
  { value: 'openai/retired', label: 'Retired model', disabled: true },
];

describeFieldContract('Select', 'SELECT', (p) => <Select {...p} value="anthropic/claude-sonnet" onChange={() => {}} options={MODELS} />);

const select = (label: string) => screen.getByLabelText(label) as HTMLSelectElement;
// What the closed select shows: the selected option's text (no jest-dom here; read the DOM).
const shown = (el: HTMLSelectElement) => el.selectedOptions[0]?.textContent;
const optionTexts = (el: HTMLSelectElement) => within(el).getAllByRole('option').map((o) => o.textContent);

describe('Select', () => {
  it('has the same outline and corners as a TextField', () => {
    render(<Select label="Model" value="anthropic/claude-opus" onChange={() => {}} options={MODELS} />);
    expect(select('Model').className.split(' ')).toEqual(expect.arrayContaining(['ax-rounded-md', 'ax-border-line-input']));
  });

  it('a value that matches no option shows itself, never the first option (Review Focus 1)', () => {
    render(<Select label="Model" value="anthropic/old-model" onChange={() => {}} options={MODELS} />);
    const el = select('Model');
    expect(el.value).toBe('anthropic/old-model');
    expect(shown(el)).toBe('anthropic/old-model');
    // The stand-in is one disabled option, first; the real options follow, unchanged.
    const options = within(el).getAllByRole('option') as HTMLOptionElement[];
    expect(options[0]!.disabled).toBe(true);
    expect(options[0]!.value).toBe('anthropic/old-model');
    expect(optionTexts(el)).toEqual(['anthropic/old-model', 'Claude Sonnet', 'Claude Opus', 'Retired model']);
  });

  it('an empty value shows the placeholder; without one, an empty choice, never the first option', () => {
    render(<Select label="Agent" value="" placeholder="Pick an agent" onChange={() => {}} options={MODELS} />);
    const el = select('Agent');
    expect(el.value).toBe('');
    expect(shown(el)).toBe('Pick an agent');
    expect(optionTexts(el)).toEqual(['Pick an agent', 'Claude Sonnet', 'Claude Opus', 'Retired model']);
    cleanup();

    render(<Select label="Agent" value="" onChange={() => {}} options={MODELS} />);
    expect(select('Agent').value).toBe('');
    expect(shown(select('Agent'))).toBe('');
  });

  it('a value that matches an option adds nothing; the stand-in goes once the state holds a real option', () => {
    function Controlled() {
      const [value, setValue] = useState('');
      return <Select label="Model" value={value} placeholder="Choose a model" onChange={setValue} options={MODELS} />;
    }
    render(<Controlled />);
    expect(optionTexts(select('Model'))).toHaveLength(4);
    fireEvent.change(select('Model'), { target: { value: 'anthropic/claude-opus' } });
    expect(select('Model').value).toBe('anthropic/claude-opus');
    expect(shown(select('Model'))).toBe('Claude Opus');
    expect(optionTexts(select('Model'))).toEqual(['Claude Sonnet', 'Claude Opus', 'Retired model']);
  });

  it('a placeholder is not shown while the value matches an option', () => {
    render(<Select label="Model" value="anthropic/claude-opus" placeholder="Choose a model" onChange={() => {}} options={MODELS} />);
    expect(optionTexts(select('Model'))).toEqual(['Claude Sonnet', 'Claude Opus', 'Retired model']);
    expect(shown(select('Model'))).toBe('Claude Opus');
  });

  it('an option whose value is empty is a real option, not a stand-in', () => {
    const options = [{ value: '', label: 'Default' }, ...MODELS];
    render(<Select label="Model" value="" placeholder="Choose a model" onChange={() => {}} options={options} />);
    expect(shown(select('Model'))).toBe('Default');
    expect(optionTexts(select('Model'))).toEqual(['Default', 'Claude Sonnet', 'Claude Opus', 'Retired model']);
  });

  it('onChange gets the picked value', () => {
    const onChange = vi.fn();
    render(<Select label="Model" value="anthropic/claude-sonnet" onChange={onChange} options={MODELS} />);
    fireEvent.change(select('Model'), { target: { value: 'anthropic/claude-opus' } });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('anthropic/claude-opus');
  });

  it("disabled options can't be picked", () => {
    render(<Select label="Model" value="anthropic/claude-sonnet" onChange={() => {}} options={MODELS} />);
    // The browser never lets a user pick a disabled option; jsdom's fireEvent.change would, so assert the attribute.
    const retired = within(select('Model')).getByRole('option', { name: 'Retired model' }) as HTMLOptionElement;
    expect(retired.disabled).toBe(true);
    const sonnet = within(select('Model')).getByRole('option', { name: 'Claude Sonnet' }) as HTMLOptionElement;
    expect(sonnet.disabled).toBe(false);
  });

  it('passes the native select attributes through, and its ref is the select', () => {
    const ref = createRef<HTMLSelectElement>();
    render(
      <Select
        label="Model"
        value=""
        placeholder="Choose a model"
        onChange={() => {}}
        options={MODELS}
        name="model"
        required
        autoFocus
        ref={ref}
      />,
    );
    const el = select('Model');
    expect(ref.current).toBe(el);
    expect(el.name).toBe('model');
    expect(el.required).toBe(true);
    // React focuses an autoFocus control on mount rather than writing the attribute.
    expect(document.activeElement).toBe(el);
    // A required select whose first option is an empty placeholder: the browser's own "pick one" check applies.
    expect(el.validity.valueMissing).toBe(true);
    cleanup();

    render(<Select label="Model" value="anthropic/claude-sonnet" onChange={() => {}} options={MODELS} disabled />);
    expect(select('Model').disabled).toBe(true);
  });

  it('the chevron is decorative', () => {
    const { container } = render(<Select label="Model" value="anthropic/claude-sonnet" onChange={() => {}} options={MODELS} />);
    const svg = container.querySelector('svg')!;
    expect(svg.getAttribute('aria-hidden')).toBe('true');
  });
});
