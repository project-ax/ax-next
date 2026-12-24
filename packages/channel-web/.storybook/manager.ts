import { GLOBALS_UPDATED, STORY_PREPARED, UPDATE_GLOBALS } from 'storybook/internal/core-events';
import { addons } from 'storybook/manager-api';

const PARTS_FRAME = 'storybook-ref-parts';

// Storybook tells only its own stories about the light/dark switch, not a linked Storybook's. With `pnpm storybook`
// this passes the theme on to the building blocks: on each switch, and when one of their stories opens.
addons.register('ax/theme-for-parts', (api) => {
  let sent: unknown;
  const pass = () => {
    // The frame appears with the first building block. Until it has loaded, Storybook sends its messages to the app's
    // screen instead, which starts over on every one: an endless reload.
    if (document.querySelector(`#${PARTS_FRAME}[data-is-loaded]`) === null) return;
    sent = api.getGlobals()['theme'];
    api.emit(UPDATE_GLOBALS, { globals: { theme: sent }, options: { target: PARTS_FRAME } });
  };
  // After the manager has stored the new value. The parts answer with this same event, so an unchanged theme stops here.
  api.on(GLOBALS_UPDATED, () => setTimeout(() => { if (api.getGlobals()['theme'] !== sent) pass(); }));
  api.on(STORY_PREPARED, pass);
});
