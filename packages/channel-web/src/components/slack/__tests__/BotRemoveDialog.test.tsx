/** The words the two pages share. What each page does with the answer is pinned in its own tests. */
import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { BotRemoveDialog } from '../BotRemoveDialog';

function dialog(props: Partial<Parameters<typeof BotRemoveDialog>[0]>) {
  render(
    <BotRemoveDialog open onOpenChange={vi.fn()} botName="Fern" handle="fern" remove={vi.fn()} errorMessage={() => ''} {...props} />,
  );
  return screen.getByRole('dialog');
}

describe('BotRemoveDialog', () => {
  it('names the bot by its @handle', () => {
    const d = dialog({});
    expect(within(d).getByRole('heading', { name: 'Remove @fern from Slack?' })).toBeInTheDocument();
    expect(d).toHaveTextContent("Fern leaves every Slack channel it's in, and @fern stops working. We'll delete its Slack app.");
    expect(within(d).getByRole('button', { name: 'Remove' })).toBeInTheDocument();
  });

  it('names it by its name when we have no handle', () => {
    const d = dialog({ handle: null });
    expect(within(d).getByRole('heading', { name: 'Remove Fern from Slack?' })).toBeInTheDocument();
    expect(d).toHaveTextContent('and mentioning it stops working.');
  });

  it('an unfinished one is stopped, not removed', () => {
    const d = dialog({ pending: true, handle: null });
    expect(within(d).getByRole('heading', { name: 'Stop setting up Fern?' })).toBeInTheDocument();
    expect(d).not.toHaveTextContent('leaves every Slack channel');
    expect(within(d).getByRole('button', { name: 'Stop setting up' })).toBeInTheDocument();
  });
});
