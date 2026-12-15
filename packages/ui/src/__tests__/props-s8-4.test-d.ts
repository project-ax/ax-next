// S8-4's prop contracts, apart from props.test-d.ts while S8-2 edits it; fold in at S8-6.
import { createRef } from 'react';
import { describe, it } from 'vitest';
import { Button, EmptyState, Switch } from '../index.js';

describe('S8-4 props', () => {
  type P<T extends (props: never) => unknown> = Parameters<T>[0];
  it('Button tone, EmptyState action.ref, Switch hideDescription', () => {
    const ok1: P<typeof Button> = { children: 'Remove', tone: 'danger' };
    const ok2: P<typeof Button> = { children: 'Remove', tone: 'danger', intent: 'quiet' };
    // @ts-expect-error a danger tone is quiet or secondary only
    const bad1: P<typeof Button> = { children: 'Remove', tone: 'danger', intent: 'primary' };
    // @ts-expect-error the link form has no tone
    const bad2: P<typeof Button> = { children: 'Remove', href: '/x', tone: 'danger' };
    // @ts-expect-error only danger exists
    const bad3: P<typeof Button> = { children: 'Remove', tone: 'warning' };
    const e: P<typeof EmptyState> = { title: 't', action: { label: 'Go', onClick: () => {}, ref: createRef<HTMLButtonElement>() } };
    const s: P<typeof Switch> = { label: 'l', checked: true, onChange: () => {}, hideDescription: true };
    void [ok1, ok2, bad1, bad2, bad3, e, s];
  });
});
