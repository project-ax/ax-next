import type { StorybookConfig } from '@storybook/react-vite';

const config: StorybookConfig = {
  // Its own Vite config: the app's one starts the Node mock backend, and a story must be answered only by its own data.
  framework: { name: '@storybook/react-vite', options: { builder: { viteConfigPath: '.storybook/vite.config.ts' } } },
  stories: ['../stories/**/*.stories.tsx'],
  staticDirs: ['../public'],
  addons: [],
  core: { disableTelemetry: true },
};

export default config;
