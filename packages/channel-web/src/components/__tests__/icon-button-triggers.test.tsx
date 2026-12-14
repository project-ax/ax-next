/**
 * `IconButton` sits under Radix triggers (`asChild`) all over channel-web, so it must forward their
 * ref, handlers and aria attributes. A trigger that is off with a reason (`aria-disabled`, still
 * focusable) must not open its menu. (The Popover cases moved to the package's popover.test.tsx with
 * the anchored Popover, S6b-4.)
 */
import { createRef } from 'react';
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MoreHorizontal } from 'lucide-react';
import { IconButton, Menu, MenuItem } from '@project-ax/ui';

describe('IconButton as a Menu trigger', () => {
  it('opens the menu from the keyboard, and takes the trigger’s ref and aria attributes', async () => {
    const ref = createRef<HTMLButtonElement>();
    render(
      <Menu trigger={<IconButton ref={ref} icon={MoreHorizontal} label="More actions" />}>
        <MenuItem onSelect={() => {}}>Edit</MenuItem>
      </Menu>,
    );
    const trigger = screen.getByRole('button', { name: 'More actions' });
    expect(ref.current).toBe(trigger);
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    expect(await screen.findByRole('menuitem', { name: 'Edit' })).toBeInTheDocument();
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
  });

  it('with a disabledReason it is still a focusable, described trigger, and its menu will not open', () => {
    render(
      <Menu trigger={<IconButton icon={MoreHorizontal} label="More actions" disabled disabledReason="Only an owner can." />}>
        <MenuItem onSelect={() => {}}>Edit</MenuItem>
      </Menu>,
    );
    const trigger = screen.getByRole('button', { name: 'More actions' });
    expect(trigger).toHaveAttribute('aria-disabled', 'true');
    expect(trigger).toHaveAccessibleDescription('Only an owner can.');
    trigger.focus();
    expect(document.activeElement).toBe(trigger);
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: 'mouse' });
    expect(screen.queryByRole('menu')).toBeNull();
  });
});
