import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { VISUAL_TOKEN_NAMES } from '@/components/workspace/visual/visual-doc';

const __dirname = dirname(fileURLToPath(import.meta.url));

describe('design tokens', () => {
  it('index.css declares exactly the chat-visuals token contract', () => {
    const src = readFileSync(join(__dirname, '../index.css'), 'utf-8');
    // Every custom property index.css declares, in any block. A visual reads
    // these names from the document (visual-doc.ts), so a name added here is a
    // new thing agents can see, and a name dropped here is a visual that loses a colour.
    const declared = new Set([...src.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]!));
    expect(declared).toEqual(new Set(VISUAL_TOKEN_NAMES));
    expect(src).toContain('[data-theme=\'dark\']');
    expect(src).toContain('prefers-color-scheme: dark');
  });
});
