/**
 * `IconButton` sits under Radix triggers (`asChild`) all over channel-web, so it must forward their
 * ref, handlers and aria attributes. A trigger that is off with a reason (`aria-disabled`, still
 * focusable) must not open a popover on click.
 */
import { createRef } from 'react';
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Info, MoreHorizontal } from 'lucide-react';
import { IconButton } from '@project-ax/ui';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';

describe('IconButton under a DropdownMenuTrigger', () => {
  it('opens the menu from the keyboard, and takes the trigger’s ref and aria attributes', async () => {
    const ref = createRef<HTMLButtonElement>();
    render(
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <IconButton ref={ref} icon={MoreHorizontal} label="More actions" />
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>Edit</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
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

  it('with a disabledReason it is still a focusable, described trigger', () => {
    render(
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <IconButton icon={MoreHorizontal} label="More actions" disabled disabledReason="Only an owner can." />
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>Edit</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    const trigger = screen.getByRole('button', { name: 'More actions' });
    expect(trigger).toHaveAttribute('aria-disabled', 'true');
    expect(trigger).toHaveAccessibleDescription('Only an owner can.');
    trigger.focus();
    expect(document.activeElement).toBe(trigger);
  });
});

describe('IconButton under a PopoverTrigger', () => {
  const popover = (props: { disabled?: boolean; disabledReason?: string }) => (
    <Popover>
      <PopoverTrigger asChild>
        <IconButton icon={Info} label="About this" {...props} />
      </PopoverTrigger>
      <PopoverContent>Some help.</PopoverContent>
    </Popover>
  );

  it('opens on click', async () => {
    render(popover({}));
    const trigger = screen.getByRole('button', { name: 'About this' });
    fireEvent.click(trigger);
    expect(await screen.findByText('Some help.')).toBeInTheDocument();
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
  });

  it('refuses to open while it is off with a reason, and says why', () => {
    render(popover({ disabled: true, disabledReason: 'Not yet.' }));
    const trigger = screen.getByRole('button', { name: 'About this' });
    fireEvent.click(trigger);
    expect(screen.queryByText('Some help.')).toBeNull();
    expect(trigger).toHaveAccessibleDescription('Not yet.');
  });
});
