import { createContext } from 'react';
import type { SpaceToken } from '../foundation/tokens.js';

/**
 * The room the column around a part leaves between its blocks. A Section tops it up, so its title never sits as close to
 * the block above as to its own first line. `section` where nothing says otherwise: a page's own column, or side by side.
 */
export const ColumnGapContext = createContext<SpaceToken>('section');
