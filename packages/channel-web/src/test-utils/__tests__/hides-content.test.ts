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
    const hides = [
      'sr-only',
      'invisible',
      'collapse',
      'hidden',
      'opacity-0',
      'opacity-5',
      'opacity-10',
      'scale-0',
      'scale-x-0',
      'text-transparent',
      '[display:none]',
      '[visibility:hidden]',
    ];
    for (const base of [...cuts, ...hides]) {
      for (const cls of [base, `ax-${base}`, `md:${base}`, `md:hover:ax-${base}`, `data-[state=open]:${base}`, `!${base}`, `sm:!ax-${base}`]) {
        expect(cls).toMatch(HIDING_CLASS);
      }
    }
  });

  it('catches a negative offset that moves text out of its box, behind any variant, and not a hanging indent', () => {
    for (const base of ['indent-4', 'translate-x-full', 'translate-y-2', 'inset-0', 'inset-x-2', 'left-1/2', 'top-4']) {
      for (const cls of [`-${base}`, `-ax-${base}`, `md:-${base}`, `!-${base}`, `md:hover:!-ax-${base}`, `data-[state=open]:-${base}`]) {
        expect(cls).toMatch(HIDING_CLASS);
      }
    }
    expect('ax-indent-diff-row').not.toMatch(HIDING_CLASS);
  });

  it('catches an arbitrary display or visibility behind a variant and with !', () => {
    for (const cls of ['md:[display:none]', '![display:none]', 'ax-[display:none]', 'hover:[visibility:hidden]', 'sm:!ax-[visibility:hidden]']) {
      expect(cls).toMatch(HIDING_CLASS);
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
      'opacity-100',
      'opacity-[0.5]',
      'scale-100',
      'scale-50',
      'ax-indent-diff-row',
      'ax-ps-diff-row',
      'md:ax-indent-diff-row',
      'indent-4',
      'translate-x-2',
      '[display:block]',
      '[visibility:visible]',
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

  it('names the new classes it finds, and a hanging indent is not one of them', () => {
    document.body.innerHTML = `
      <div id="root">
        <p class="ax-opacity-5">faint</p>
        <p class="ax-scale-0">tiny</p>
        <p class="-ax-indent-4">pulled left</p>
        <p class="[display:none]">none</p>
        <p class="md:[visibility:hidden]">gone</p>
        <p class="ax-indent-diff-row ax-ps-diff-row opacity-50">fine</p>
      </div>`;
    expect(hidingParts(document.getElementById('root')!)).toEqual([
      'P.ax-opacity-5',
      'P.ax-scale-0',
      'P.-ax-indent-4',
      'P.[display:none]',
      'P.md:[visibility:hidden]',
    ]);
  });

  it('flags a style attribute on any element, empty or not', () => {
    document.body.innerHTML = '<div id="root"><span style="font-size:0">x</span><i style="color:red"></i><b>ok</b></div>';
    expect(hidingParts(document.getElementById('root')!)).toEqual(['SPAN[style]', 'I[style]']);
  });

  it('checks the root itself: its class, its style and its attributes', () => {
    for (const html of [
      '<div id="root" class="ax-sr-only">x</div>',
      '<div id="root" style="display:none">x</div>',
      '<div id="root" hidden>x</div>',
      '<div id="root" aria-hidden="true">x</div>',
      '<div id="root" inert>x</div>',
    ]) {
      document.body.innerHTML = html;
      expect(hidingParts(document.getElementById('root')!), html).toHaveLength(1);
    }
  });

  it('counts hidden, aria-hidden and inert only where there is text to hide', () => {
    document.body.innerHTML = `
      <div id="root">
        <span aria-hidden="true"></span>
        <span aria-hidden="true">   </span>
        <span hidden></span>
        <div inert><span></span></div>
        <svg aria-hidden="true"><text>t</text></svg>
        <span><svg aria-hidden="true" hidden><path d="M0 0"></path></svg></span>
        <span aria-hidden="false">shown</span>
        <span aria-hidden="False">shown</span>
      </div>`;
    expect(hidingParts(document.getElementById('root')!)).toEqual([]);
    for (const [attr, tag] of [['hidden', 'P[hidden]'], ['aria-hidden="true"', 'P[aria-hidden]'], ['aria-hidden', 'P[aria-hidden]'], ['inert', 'P[inert]']] as const) {
      document.body.innerHTML = `<div id="root"><p ${attr}>words</p></div>`;
      expect(hidingParts(document.getElementById('root')!), attr).toEqual([tag]);
    }
    // The text may sit deeper than the element that hides it.
    document.body.innerHTML = '<div id="root"><div inert><p><b>deep</b></p></div></div>';
    expect(hidingParts(document.getElementById('root')!)).toEqual(['DIV[inert]']);
  });

  it('flags a closed details or dialog that holds text, and not an open one or an empty one', () => {
    document.body.innerHTML = `
      <div id="root">
        <details><summary>More</summary>secret</details>
        <details><summary>More</summary><p>secret</p></details>
        <dialog>words</dialog>
      </div>`;
    expect(hidingParts(document.getElementById('root')!)).toEqual(['DETAILS:not([open])', 'DETAILS:not([open])', 'DIALOG:not([open])']);
    document.body.innerHTML = `
      <div id="root">
        <details open><summary>More</summary>shown</details>
        <details><summary>Only a summary</summary></details>
        <dialog open>shown</dialog>
        <dialog></dialog>
      </div>`;
    expect(hidingParts(document.getElementById('root')!)).toEqual([]);
  });
});
