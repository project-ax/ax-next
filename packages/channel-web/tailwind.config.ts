// packages/channel-web/tailwind.config.ts
import type { Config } from 'tailwindcss';
import axPreset from '@project-ax/ui/tailwind-preset';

export default {
  presets: [axPreset],
  content: {
    relative: true,
    files: ['./src/composites/**/*.tsx', '!./src/composites/**/__tests__/**', '!./src/composites/**/*.test.tsx'],
  },
  // The preset turns Preflight off (the package's CSS doesn't need it); the app keeps it,
  // so index.css's `@tailwind base` is the base layer it always was.
  corePlugins: { preflight: true },
} satisfies Config;
