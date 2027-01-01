import { createContext } from 'react';

// Internal: true in a row that is short of room (what a Composer puts before its text). A Button there gives way and cuts
// its words off with an ellipsis; anywhere else it keeps its width. A dialog or a popover opened from such a row turns it
// off again: React hands it down to them, and they have a row of their own.
export const TightRowContext = createContext(false);
