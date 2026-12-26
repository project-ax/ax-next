import { userEvent, within } from 'storybook/test';

/** For half a second after a card came in, or after what a button says yes to changed, a press on it does nothing. */
export const settled = () => new Promise<void>((done) => setTimeout(done, 600));

/** A button by its words. Where two look alike, a screen reader hears what it is about after them: `No, Ticket triage`. */
export const named = (words: string) => (name: string) => name === words || name.startsWith(`${words}, `);

/** Presses each button in turn, wherever it is, then waits for the words that say how it went. */
export const press = (buttons: string[], then: string | RegExp) => async (): Promise<void> => {
  // Dialogs are drawn outside the page.
  const body = within(document.body);
  for (const words of buttons) {
    const button = { name: named(words) };
    await body.findByRole('button', button);
    await settled();
    await userEvent.click(body.getByRole('button', button));
  }
  // Words that are announced as well are there twice.
  await body.findAllByText(then);
};

/** Something in the page's own menu. */
export async function choose(item: string): Promise<void> {
  const body = within(document.body);
  await userEvent.click(await body.findByRole('button', { name: 'More actions' }));
  await userEvent.click(await body.findByRole('menuitem', { name: item }));
}
