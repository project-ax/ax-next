/**
 * BrandWordmark (S8-5): the product's name drawn as its mark, at display size. `tone="brand"` is the brand colour
 * (BrandMark with no logo); `plain` is the text colour (beside an icon logo on the sign-in, boot and setup pages).
 * `dot` adds the decorative dot a custom name gets in place of the AX mark. The name is a text node: an operator's
 * name is never markup.
 *
 * A composite because no package part draws a name as a mark: `Text` stops at body size, and a `Heading` would put
 * the name in the page outline.
 *
 * The dot and the name are their own two small composites, `WordmarkDot` and `WordmarkName`, because LogoPreviewTile
 * draws the same dot and name at heading size. Lint reads a composite's classes only from literals in its own file,
 * so sharing is by composition, not by exported class strings.
 */
import { defineComposite } from '@project-ax/ui';

export interface BrandWordmarkProps {
  name: string;
  tone: 'brand' | 'plain';
  dot?: boolean | undefined;
}

const ROOT = {
  brand: 'ax-inline-flex ax-min-w-none ax-items-center ax-gap-sm ax-font-sans ax-text-display ax-text-brand',
  plain: 'ax-inline-flex ax-min-w-none ax-items-center ax-gap-sm ax-font-sans ax-text-display ax-text-fg',
} as const;
const DOT = 'ax-inline-block ax-h-sm ax-w-sm ax-shrink-0 ax-rounded-full ax-bg-current';
const NAME = 'ax-min-w-none ax-break-words';

export const WordmarkDot = defineComposite({
  name: 'WordmarkDot',
  purpose: "The decorative dot beside a custom product name: hidden from assistive tech, in the name's colour.",
  render: () => <span aria-hidden="true" className={DOT} />,
});

export const WordmarkName = defineComposite({
  name: 'WordmarkName',
  purpose: 'A product name as a text node in a mark: it shrinks and wraps rather than pushing its row wide.',
  render: ({ name }: { name: string }) => <span className={NAME}>{name}</span>,
});

export const BrandWordmark = defineComposite({
  name: 'BrandWordmark',
  purpose: "The product's name drawn as its mark: display size, in the brand colour or the text colour, with an optional dot.",
  render: ({ name, tone, dot }: BrandWordmarkProps) => (
    <span className={ROOT[tone]}>
      {dot ? <WordmarkDot /> : null}
      <WordmarkName name={name} />
    </span>
  ),
});
