/**
 * Where a grant row's FOCUS LANDING is, asked in a way that does not depend on how it is drawn (S7b-4).
 *
 * A grant that is answered and leaves a sentence behind moves focus onto that sentence (TASK-427): the line saying the
 * agent did not start again (TASK-374), or the failure saying the answer did not land. Tests used to find the first by a
 * test id on the line itself (`grant-not-resumed`), and that id can't survive the move onto package parts, because no
 * package part passes `data-*` through.
 *
 * So these ask for what a landing IS: a node inside the row's own scope that code can focus and Tab never stops on
 * (`tabindex="-1"`). The scope id (`grant-<key>`) stays. The query holds on the old DOM and the new one, so a test
 * written against it shows the refactor kept the behaviour, not just the names:
 *
 *   - the stalled line was a `p` with `tabIndex={-1}`, and becomes a `Text landing`;
 *   - the failure was a `section` with `tabIndex={-1}` around the danger `Notice`, and becomes the `Notice` itself.
 *
 * A row has at most one of them at a time (a failure clears when the stall arrives), so more than one is a bug, and
 * these throw on it rather than guess. A test that needs to know WHICH ending it got pins the words as well.
 *
 * Mirrors `decision-landing.ts` beside it.
 */
import { screen } from '@testing-library/react';

const LANDING = '[tabindex="-1"]';

/** The same query as `grantLanding`, or null when the row or its landing is absent. Throws on more than one. */
export function queryGrantLanding(key: string): HTMLElement | null {
  // `queryByTestId` rather than a bare selector: two rows for one grant throw here, and a key holding quotes or
  // brackets (a model-chosen host) needs no escaping.
  const scope = screen.queryByTestId(`grant-${key}`);
  if (scope === null) return null;
  const landings = Array.from(scope.querySelectorAll<HTMLElement>(LANDING));
  if (landings.length > 1) {
    throw new Error(`grant-${key} has ${landings.length} focus landings; a row says one thing back at a time`);
  }
  return landings[0] ?? null;
}

/** The grant row's one focus landing inside `grant-<key>`: the stalled sentence or the failure. Throws unless exactly one. */
export function grantLanding(key: string): HTMLElement {
  const landing = queryGrantLanding(key);
  if (landing === null) throw new Error(`no focus landing in grant-${key}`);
  return landing;
}
