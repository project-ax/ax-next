import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { SettingsActions, SettingsActionsContext } from '../SettingsLayout';

describe('SettingsActions', () => {
  it('portals its children into the header target and not in place', () => {
    const target = document.createElement('div');
    target.setAttribute('data-testid', 'header-target');
    document.body.appendChild(target);
    const { container } = render(
      <SettingsActionsContext.Provider value={target}>
        <SettingsActions>
          <button type="button">Save</button>
        </SettingsActions>
      </SettingsActionsContext.Provider>,
    );
    expect(within(target).getByRole('button', { name: 'Save' })).toBeTruthy();
    expect(within(container).queryByRole('button', { name: 'Save' })).toBeNull();
    target.remove();
  });

  it('renders its children in place, in order, with no provider', () => {
    const { container } = render(
      <SettingsActions>
        <button type="button">Cancel</button>
        <button type="button">Save</button>
      </SettingsActions>,
    );
    const buttons = within(container).getAllByRole('button');
    expect(buttons.map((b) => b.textContent)).toEqual(['Cancel', 'Save']);
    expect(screen.getByRole('button', { name: 'Save' }).parentElement).toBe(buttons[0]!.parentElement);
  });
});
