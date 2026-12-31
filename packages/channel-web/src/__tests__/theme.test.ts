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

  it('marks selected text with the green wash, in both themes', () => {
    const src = readFileSync(join(__dirname, '../index.css'), 'utf-8');
    expect(src).toMatch(/\n::selection \{ background: hsl\(155 48% 82%\);/);
    expect(src).toContain(":root:not([data-theme='light']) ::selection { background: hsl(162 40% 27%); }");
    expect(src).toContain(":root[data-theme='dark'] ::selection { background: hsl(162 40% 27%); }");
  });

  it('gives agents the validated chart colours, the same in both dark blocks', () => {
    const src = readFileSync(join(__dirname, '../index.css'), 'utf-8');
    const sets = [...src.matchAll(/(?:--chart-\d: [^;]+;\s*){5}/g)].map((m) =>
      [...m[0].matchAll(/: ([^;]+);/g)].map((v) => v[1]),
    );
    const light = ['164 70% 31%', '28 90% 42%', '201 90% 37%', '340 70% 47%', '262 50% 58%'];
    const dark = ['160 60% 42%', '28 76% 49%', '205 75% 53%', '340 70% 62%', '262 65% 70%'];
    expect(sets).toEqual([light, dark, dark]);
  });
});
