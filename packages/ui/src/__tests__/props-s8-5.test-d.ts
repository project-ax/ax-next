// S8-5's prop contracts, apart from props.test-d.ts while S8-3 runs in parallel; fold in at S8-6.
import { describe, it } from 'vitest';
import { BulletItem, BulletList } from '../index.js';

describe('S8-5 props', () => {
  type P<T extends (props: never) => unknown> = Parameters<T>[0];
  it('BulletList: a label that names it, and items; no className', () => {
    const ok: P<typeof BulletList> = { label: 'Items', children: null };
    // @ts-expect-error the label is required: it names the list
    const bad1: P<typeof BulletList> = { children: null };
    // @ts-expect-error no className: the look is the package's
    const bad2: P<typeof BulletList> = { label: 'Items', children: null, className: 'x' };
    const item: P<typeof BulletItem> = { children: 'One' };
    // @ts-expect-error no className on an item either
    const bad3: P<typeof BulletItem> = { children: 'One', className: 'x' };
    void [ok, bad1, bad2, item, bad3];
  });
});
