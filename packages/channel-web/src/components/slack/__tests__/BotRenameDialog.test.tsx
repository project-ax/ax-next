/** What the dialog itself promises. Each page's own refusals are pinned in its tests. */
import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { BotRenameDialog } from '../BotRenameDialog';

it("a second refusal doesn't leave the first one's words under the field", async () => {
  const rename = vi.fn().mockRejectedValueOnce(new Error('name')).mockRejectedValueOnce(new Error('other'));
  render(
    <BotRenameDialog
      open
      onOpenChange={vi.fn()}
      current="Fern"
      description="Only the name changes."
      rename={rename}
      errorCopy={(err) =>
        (err as Error).message === 'name' ? { field: 'botName', message: 'Taken.' } : { field: null, message: 'Try later.' }
      }
      isStale={() => false}
      onRenamed={vi.fn()}
      onStale={vi.fn()}
    />,
  );
  const dialog = screen.getByRole('dialog');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Rename' }));
  expect(await within(dialog).findByText('Taken.')).toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Rename' }));
  expect(await within(dialog).findByText('Try later.')).toBeInTheDocument();
  expect(within(dialog).queryByText('Taken.')).toBeNull();
  expect(rename).toHaveBeenCalledTimes(2);
});
