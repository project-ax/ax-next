import { useContext } from 'react';
import { ShellContext } from './shell.js';

// The one content column of the app frame, shared by every page type and Thread, so nothing moves sideways between
// pages. Internal: not exported from the package.
export const COLUMN = 'ax-mx-auto ax-w-full ax-max-w-wide';

/**
 * The column's side padding: narrower below md. It goes on a box around the column, never on the column itself: padded
 * inside, the content would be narrower than the token.
 */
export function useGutter(): string {
  return useContext(ShellContext)?.compact ? 'ax-px-lg' : 'ax-px-xl';
}
