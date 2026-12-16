// S8-3's prop contracts, apart from props.test-d.ts; fold in at S8-6.
import type { ReactElement } from 'react';
import { describe, it } from 'vitest';
import { Announcer, WorkspacePage } from '../index.js';

describe('S8-3 props', () => {
  type P<T extends (props: never) => unknown> = Parameters<T>[0];
  it('WorkspacePage aside title and meta are strings', () => {
    const ok: P<typeof WorkspacePage> = {
      title: 'Quill',
      children: null,
      aside: { label: 'Files', title: 'Files', meta: '3 files', content: null },
    };
    // @ts-expect-error the title is one string, not an element
    const bad1: P<typeof WorkspacePage> = { title: 'Quill', children: null, aside: { label: 'Files', title: {} as ReactElement, content: null } };
    // @ts-expect-error the meta is a string, not a number
    const bad2: P<typeof WorkspacePage> = { title: 'Quill', children: null, aside: { label: 'Files', title: 'Files', meta: 3, content: null } };
    void [ok, bad1, bad2];
  });

  it('Announcer sequence is a number or a string', () => {
    const a: P<typeof Announcer> = { sequence: 1 };
    const b: P<typeof Announcer> = { sequence: 'a' };
    // @ts-expect-error a sequence is a number or a string
    const bad: P<typeof Announcer> = { sequence: {} };
    void [a, b, bad];
  });
});
