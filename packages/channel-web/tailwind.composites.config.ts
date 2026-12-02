// packages/channel-web/tailwind.composites.config.ts
import type { Config } from 'tailwindcss';
import axPreset from '@project-ax/ui/tailwind-preset';

export default {
  presets: [axPreset],
  content: {
    relative: true,
    files: ['./src/composites/**/*.tsx', '!./src/composites/**/__tests__/**', '!./src/composites/**/*.test.tsx'],
  },
} satisfies Config;
