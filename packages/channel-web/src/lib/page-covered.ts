import { createContext } from 'react';

/**
 * Another page covers this one, which stays mounted (`KeptMountedPage`). What a page draws over everything, such as a
 * popover, isn't inside it on the screen, so it has to close by itself.
 */
export const PageCovered = createContext(false);
