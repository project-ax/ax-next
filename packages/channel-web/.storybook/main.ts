import type { StorybookConfig } from '@storybook/react-vite';

const PARTS_URL = 'http://localhost:6006';

/** Storybook checks a linked Storybook once, at startup; if it isn't up by then, its stories never load. */
async function partsAreUp(): Promise<void> {
  for (let tries = 0; tries < 120; tries += 1) {
    const up = await fetch(`${PARTS_URL}/iframe.html`).then((r) => r.ok, () => false);
    if (up) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`The building blocks' Storybook didn't start at ${PARTS_URL} within a minute.`);
}

const config: StorybookConfig = {
  // Its own Vite config: the app's one starts the Node mock backend, and a story must be answered only by its own data.
  framework: { name: '@storybook/react-vite', options: { builder: { viteConfigPath: '.storybook/vite.config.ts' } } },
  stories: ['../stories/**/*.stories.tsx'],
  staticDirs: ['../public'],
  addons: [],
  core: { disableTelemetry: true },
  // `pnpm storybook` at the repo root starts both Storybooks and sets this, so the parts show in the same sidebar.
  // Off otherwise: CI's build and the app's Storybook on its own have no second server to point at.
  ...(process.env.STORYBOOK_WITH_PARTS === '1' && {
    refs: async () => {
      await partsAreUp();
      return { parts: { title: 'Building blocks', url: PARTS_URL } };
    },
  }),
};

export default config;
