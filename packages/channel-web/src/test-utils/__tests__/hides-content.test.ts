/**
 * The hiding guard, guarded (S7b-1 review). A "nothing is cut" test is only as
 * good as what it can see, so each way of cutting or hiding content is handed
 * to it here, and so is each class that must NOT count: a guard that flags a
 * box that scrolls would stop the request block from scrolling at all.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { HIDING_CLASS, hidingParts } from '../hides-content';

describe('the hiding guard', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('catches every class that cuts or hides, with or without ax-, behind any variant', () => {
    const cuts = [
      'truncate',
      'text-ellipsis',
      'text-clip',
      'line-clamp-2',
      'overflow-hidden',
      'overflow-x-hidden',
      'overflow-y-hidden',
      'overflow-clip',
      'overflow-x-clip',
      'overflow-y-clip',
    ];
    const hides = ['sr-only', 'invisible', 'collapse', 'hidden', 'opacity-0', 'text-transparent'];
    for (const base of [...cuts, ...hides]) {
      for (const cls of [base, `ax-${base}`, `md:${base}`, `md:hover:ax-${base}`, `data-[state=open]:${base}`, `!${base}`, `sm:!ax-${base}`]) {
        expect(cls).toMatch(HIDING_CLASS);
      }
    }
  });

  it('lets through what shows everything: scrolling, wrapping, sizes, a line clamp undone', () => {
    for (const cls of [
      'overflow-y-auto',
      'ax-overflow-y-auto',
      'overflow-auto',
      'overflow-x-scroll',
      'overflow-visible',
      'ax-max-h-code',
      'max-h-64',
      'ax-break-anywhere',
      'whitespace-pre-wrap',
      'line-clamp-none',
      'opacity-50',
      'visible',
      'block',
      'focus-visible:ax-outline',
      'min-w-0',
      'text-fg',
    ]) {
      expect(cls).not.toMatch(HIDING_CLASS);
    }
  });

  it('names each hiding class and attribute it finds, the root included, and skips the exception', () => {
    document.body.innerHTML = `
      <div id="root" class="mt-3 max-h-10 overflow-y-hidden">
        <code class="ax-sr-only">tool</code>
        <pre class="ax-overflow-y-auto">input</pre>
        <p hidden>gone</p>
        <span aria-hidden="true">icon</span>
        <div inert>frozen</div>
        <span id="badge" class="ax-inline-flex"><span class="ax-truncate">modified</span></span>
      </div>`;
    const root = document.getElementById('root')!;
    expect(hidingParts(root, { except: document.getElementById('badge') })).toEqual([
      'DIV.overflow-y-hidden',
      'CODE.ax-sr-only',
      'P[hidden]',
      'SPAN[aria-hidden]',
      'DIV[inert]',
    ]);
    expect(hidingParts(root)).toContain('SPAN.ax-truncate');
  });

  it('finds nothing in a tree that shows everything', () => {
    document.body.innerHTML = '<div id="root" class="ax-p-md"><pre class="ax-overflow-y-auto ax-max-h-code">x</pre></div>';
    expect(hidingParts(document.getElementById('root')!)).toEqual([]);
  });
});
