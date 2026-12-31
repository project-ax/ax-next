// DESIGN.md's front matter is a copy of the tokens, written by hand. This checks the copy: colours, type and corners
// (and spacing). The prose below it isn't checked.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { themeVariables } from '../theme-css.js';
import { font, radius, space, text, textPhone } from '../tokens.js';

const source = readFileSync(fileURLToPath(new URL('../../../DESIGN.md', import.meta.url)), 'utf8');
const front = /^---\n([\s\S]*?)\n---\n/.exec(source)?.[1] ?? '';

/** The `  key: value` lines under one top-level heading of the front matter. */
function section(name: string): [string, string][] {
  const body = new RegExp(`^${name}:\\n((?:  .*\\n?)*)`, 'm').exec(front)?.[1] ?? '';
  return [...body.matchAll(/^  ([\w-]+): (.*)$/gm)].map((m) => [m[1]!, m[2]!]);
}
const unquote = (value: string): string => value.replace(/^"(.*)"$/, '$1');
/** `{ a: "x, y", b: 1 }` on one line. */
const inline = (value: string): Record<string, string> =>
  Object.fromEntries([...value.matchAll(/(\w+): (?:"([^"]*)"|([^,}\s]+))/g)].map((m) => [m[1]!, m[2] ?? m[3]!]));

// The colours the file has to list, each as `light-…` and `dark-…`. It may list more; all of them are checked.
const NEEDED = [
  'bg-canvas', 'bg-surface', 'bg-overlay', 'bg-muted', 'bg-hover', 'bg-selected',
  'fg-default', 'fg-muted', 'fg-link', 'fg-inverse', 'action', 'action-hover',
  'line-input', 'line-message', 'line-border', 'line-overlay', 'line-ring',
  'brand', 'status-success', 'status-warning', 'status-danger',
];

describe("DESIGN.md's front matter", () => {
  const colours = section('colors');

  it('lists the colours a reader needs, in both themes', () => {
    const names = colours.map(([name]) => name);
    expect(names).toEqual(expect.arrayContaining(['light', 'dark'].flatMap((t) => NEEDED.map((n) => `${t}-${n}`))));
  });

  it('gives every colour the value the tokens have', () => {
    const variables = new Map(themeVariables().map((v) => [v.name, v]));
    const want = colours.map(([name]) => {
      const [, theme, token] = /^(light|dark)-(.+)$/.exec(name) ?? [];
      const value = variables.get(token ?? '')?.[theme as 'light' | 'dark'];
      return [name, value === undefined ? 'no such token' : `hsl(${value})`];
    });
    expect(colours.map(([name, value]) => [name, unquote(value)])).toEqual(want);
  });

  it('gives every type role its size, line and weight, on wide windows and phones', () => {
    const want = Object.fromEntries(
      Object.entries(text).map(([role, t]) => {
        const phone = textPhone[role as keyof typeof text];
        return [
          role,
          {
            fontFamily: `${/^"?([^",]+)/.exec(font[t.font])![1]}, ${t.font === 'mono' ? 'monospace' : 'sans-serif'}`,
            fontSize: t.size,
            fontWeight: String(t.weight),
            lineHeight: t.line,
            ...(phone ? { phoneFontSize: phone.size, phoneLineHeight: phone.line } : {}),
          },
        ];
      }),
    );
    expect(Object.fromEntries(section('typography').map(([role, value]) => [role, inline(value)]))).toEqual(want);
  });

  it.each([
    ['rounded', radius],
    ['spacing', space],
  ] as const)('has the same %s as the tokens', (name, tokens) => {
    expect(Object.fromEntries(section(name).map(([k, v]) => [k, unquote(v)]))).toEqual(tokens);
  });
});
