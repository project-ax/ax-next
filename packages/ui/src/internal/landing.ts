import { FOCUS_RING } from './focus.js';
// A place code moves focus to when it has an answer to show; the ring shows on keyboard focus only.
export const LANDING_RING =
  FOCUS_RING;

// A landing on words: the ring, with corners rounded a little so the outline follows them (Text, a plain ListRow title).
export const TEXT_LANDING = `ax-rounded-sm ${LANDING_RING}`;
