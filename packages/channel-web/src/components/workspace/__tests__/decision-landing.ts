/**
 * Where a decision's FOCUS LANDING is, asked in a way that does not depend on how it is drawn (S7b-3).
 *
 * Answer a decision and focus moves onto the card's own answer (TASK-427): the receipt line once it is answered, the
 * question again after an Undo. Tests used to find that node by a test id on the node itself (`approval-outcome-<id>`,
 * `approval-question-<id>`, `decision-outcome-<id>`). Those ids can't survive the move onto package parts, because no
 * package part passes `data-*` through.
 *
 * So these ask for what a landing IS: the first node in the decision's own scope that code can focus and Tab never
 * stops on (`tabindex="-1"`). The scope ids (`approval-<id>`, `decision-<id>`) stay. The query holds on the old DOM and
 * the new one, so a test written against it shows the refactor kept the behaviour, not just the names:
 *
 *   - the card's first landing was the outcome `div` (or the question `div`), and becomes a `Text landing`;
 *   - the row's first landing was the icon `span` in `leading`, and becomes the row's plain title.
 *
 * A landing is only "first" among its card's or row's own nodes, so a test that needs to know WHICH node it got (the
 * receipt line, not the question) pins its words as well.
 */
import { screen } from '@testing-library/react';

const LANDING = '[tabindex="-1"]';

/** Same query as `cardLanding`, or null when the card (or its landing) is gone. */
export function queryCardLanding(id: string): HTMLElement | null {
  // `queryByTestId` rather than a bare selector: two cards for one decision throw here, as the old id queries did.
  return screen.queryByTestId(`approval-${id}`)?.querySelector<HTMLElement>(LANDING) ?? null;
}

/** The approval card's first focus landing: the receipt line once answered, the question while open. Throws when absent. */
export function cardLanding(id: string): HTMLElement {
  const landing = queryCardLanding(id);
  if (landing === null) throw new Error(`no focus landing in the approval card for ${id}`);
  return landing;
}

/** The Today row's first focus landing, inside the `li` holding `decision-<id>`: the receipt. Throws when absent. */
export function rowLanding(id: string): HTMLElement {
  const scope = screen.getByTestId(`decision-${id}`);
  // Only an answered row has its receipt as the first landing; an open row's stale reason or notice is a landing too.
  const status = scope.getAttribute('data-status');
  if (status === 'pending' || status === 'stale') throw new Error(`decision-${id} is still open: no receipt landing`);
  const row = scope.closest('li');
  if (row === null) throw new Error(`decision-${id} is not inside a list row`);
  const landing = row.querySelector<HTMLElement>(LANDING);
  if (landing === null) throw new Error(`no focus landing in the Today row for ${id}`);
  return landing;
}
