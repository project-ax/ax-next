/**
 * The active-days picker: seven pressable days in one group. Pressing a day toggles it; the result is always in
 * calendar order; an empty choice is the caller's error, carried by aria-invalid and the caller's description; arrow
 * keys reach every day from one tab stop.
 */
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { Fieldset } from '@project-ax/ui';
import { ActiveHoursDaySelector } from '../ActiveHoursDaySelector';

/** Both callers put the days in a Fieldset whose legend names them. */
function Days(props: Omit<ComponentProps<typeof ActiveHoursDaySelector>, 'onChange'> & { onChange?: ComponentProps<typeof ActiveHoursDaySelector>['onChange'] }) {
  return <Fieldset legend="Active days"><ActiveHoursDaySelector onChange={vi.fn()} {...props} /></Fieldset>;
}

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const group = () => screen.getByRole('group', { name: 'Active days' });

describe('ActiveHoursDaySelector', () => {
  it('shows no days chosen as every day pressed, and a press writes the rest in calendar order', () => {
    const onChange = vi.fn();
    render(<Days value={undefined} onChange={onChange} />);
    for (const day of DAYS) expect(within(group()).getByRole('button', { name: day })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(within(group()).getByRole('button', { name: 'Wednesday' }));
    expect(onChange).toHaveBeenLastCalledWith(['mon', 'tue', 'thu', 'fri', 'sat', 'sun']);
  });

  it('adds a day back in calendar order, not press order', () => {
    const onChange = vi.fn();
    render(<Days value={['sat', 'mon']} onChange={onChange} />);
    expect(within(group()).getByRole('button', { name: 'Tuesday' })).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(within(group()).getByRole('button', { name: 'Tuesday' }));
    expect(onChange).toHaveBeenLastCalledWith(['mon', 'tue', 'sat']);
  });

  it('an empty choice is invalid and described by the caller’s error', () => {
    render(
      <>
        <Days value={[]} onChange={vi.fn()} invalid describedBy="days-error" />
        <p id="days-error">Choose at least one day.</p>
      </>,
    );
    const days = within(group()).getByRole('group');
    expect(days).toHaveAttribute('aria-invalid', 'true');
    expect(days).toHaveAccessibleDescription('Choose at least one day.');
  });

  it('the days are named once', () => {
    render(<Days value={['mon']} />);
    expect(screen.getAllByRole('group', { name: 'Active days' })).toHaveLength(1);
  });

  it('reaches every day by arrow keys from one tab stop', async () => {
    render(<Days value={['mon']} onChange={vi.fn()} />);
    const days = within(group()).getAllByRole('button');
    act(() => days[0]!.focus());
    // Roving focus: one tab stop for the seven days, on the focused one.
    await waitFor(() => expect(days.filter((d) => d.getAttribute('tabindex') === '0')).toEqual([days[0]]));
    for (let i = 1; i < days.length; i += 1) {
      fireEvent.keyDown(days[i - 1]!, { key: 'ArrowRight' });
      await waitFor(() => expect(document.activeElement).toBe(days[i]));
    }
  });

  it('a disabled picker ignores presses', () => {
    const onChange = vi.fn();
    render(<Days value={['mon']} onChange={onChange} disabled />);
    fireEvent.click(within(group()).getByRole('button', { name: 'Tuesday' }));
    expect(onChange).not.toHaveBeenCalled();
  });
});
