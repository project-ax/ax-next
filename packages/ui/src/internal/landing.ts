// A place code moves focus to when it has an answer to show; the ring shows on keyboard focus only.
export const LANDING_RING =
  'focus-visible:ax-outline focus-visible:ax-outline-2 focus-visible:ax-outline-offset-2 focus-visible:ax-outline-line-ring';

// A landing on words: the ring, with corners rounded a little so the outline follows them (Text, a plain ListRow title).
export const TEXT_LANDING = `ax-rounded-sm ${LANDING_RING}`;
