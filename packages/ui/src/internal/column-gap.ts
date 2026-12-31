import { createContext } from 'react';
import type { SpaceToken } from '../foundation/tokens.js';

/**
 * The room the column around a part leaves between its blocks. A Section tops it up, so its title never sits as close to
 * the block above as to its own first line. `section` where nothing says otherwise: a page's own column, or side by side.
 *
 * The gap isn't known inside a caller's own wrapper, `Message`, `Tabs`, `Disclosure`, `Card`, `Popover` or an opened
 * `ListRow`: a Section there goes by the column further out. Nor in a one-column `Grid`, which counts as side by side.
 * With something above the Section, put the two in a `Stack`.
 */
export const ColumnGapContext = createContext<SpaceToken>('section');
