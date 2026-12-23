import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { vendorAliasEntries } from '../vendor-aliases';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: [{ find: '@', replacement: resolve(import.meta.dirname, '../src') }, ...vendorAliasEntries],
  },
});
