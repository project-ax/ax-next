import { createContext, useContext, type CSSProperties, type JSX, type ReactElement, type ReactNode } from 'react';
import ReactMarkdown, { type Components, type ExtraProps } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { cx } from '../internal/cx.js';
import { HeadingLevelContext } from '../internal/heading-level.js';
import { safeUrl } from '../internal/markdown-url.js';
import { remarkHideLinks } from '../internal/remark-hide-links.js';
import { useTabStopWhileScrolling } from '../internal/scroll-stop.js';

export interface MarkdownProps {
  /** Markdown source. Untrusted: raw HTML stays text, every URL passes safeUrl, images show their alt text. */
  text: string;
  /** Links whose RAW url returns true are removed with their text, before the URL policy runs. So are reference-style
   *  links whose definition points at one, and paragraphs left holding only whitespace and emoji decoration. */
  hideLink?: (url: string) => boolean;
  /** `md` reads as body text; `sm` as meta text, for notes in a dense list. Default `md`. */
  size?: 'md' | 'sm';
}

type Size = NonNullable<MarkdownProps['size']>;

// THE SAFETY MODEL. `text` is model output or a file body: untrusted. Nothing here builds markup from it; react-markdown
// does, with its defaults narrowed, never widened:
//   - raw HTML: no rehype-raw, and react-markdown turns every raw node into a text node, so `<script>` shows as text;
//   - URLs: every href and src goes through safeUrl (the same allowlist channel-web had);
//   - images: never loaded. A remote <img> would be a request the reader's browser makes because the model asked it to
//     (a tracking pixel); its alt text stands in;
//   - links: open a new tab with no opener and no referrer, written AFTER the source's own attributes so they can't be
//     overridden.
// Text direction: each text block (paragraph, list item, heading, quote, table cell) picks its own from its first strong
// letter (dir="auto"), so an Arabic paragraph in an English reply reads right to left. The root's dir="auto" sets the
// reply's overall direction for what isn't a text block (list indents, the table's column order). Code is always LTR.
//
// Footnote ids keep remark-rehype's `user-content-` prefix, so a footnote's name can't land on an id the app uses. (Two
// documents on one page that both have a `[^1]` still share ids, as they did in channel-web.)

// Flow layout, not flex: a caller can clamp lines across paragraphs (an activity note sets them inline). Blocks space
// themselves with a bottom margin; the last one in any container drops it.
const ROOT: Record<Size, string> = {
  md: 'ax-min-w-none ax-break-anywhere ax-font-sans ax-text-body ax-text-fg',
  sm: 'ax-min-w-none ax-break-anywhere ax-font-sans ax-text-meta ax-text-fg-muted',
};
const GAP: Record<Size, string> = { md: 'ax-m-none ax-mb-md last:ax-mb-none', sm: 'ax-m-none ax-mb-sm last:ax-mb-none' };

// Markdown depth (index 0 is `#`) -> type. Never smaller than the text around it; the tag comes from the heading level.
const HEADING: Record<Size, readonly [string, string, string]> = {
  md: ['ax-text-title', 'ax-text-heading', 'ax-text-body-strong'],
  sm: ['ax-text-body-strong', 'ax-text-body-strong', 'ax-text-meta ax-font-semibold'],
};
const HEADING_SPACE: Record<Size, string> = {
  md: 'ax-m-none ax-mt-lg ax-mb-sm first:ax-mt-none last:ax-mb-none',
  sm: 'ax-m-none ax-mt-sm ax-mb-xs first:ax-mt-none last:ax-mb-none',
};
const TAGS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] as const;

const FOCUS = 'focus-visible:ax-outline focus-visible:ax-outline-2 focus-visible:ax-outline-offset-2 focus-visible:ax-outline-line-ring';
const LINK = `ax-text-fg-link ax-underline ax-underline-offset-2 ${FOCUS}`;
const ALT_TEXT = 'ax-italic ax-text-fg-muted';
const LIST = 'ax-ps-xl ax-list-outside';
const ITEM = 'ax-mb-xs last:ax-mb-none';
const CHECKBOX = 'ax-m-none ax-me-xs ax-align-middle ax-accent-action';
const QUOTE = 'ax-border-0 ax-border-s-2 ax-border-solid ax-border-line-soft ax-ps-md ax-text-fg-muted';
const RULE = 'ax-border-0 ax-border-t ax-border-solid ax-border-line-soft';
const CODE_TYPE = 'ax-font-mono ax-text-code';
const INLINE_CODE = `${CODE_TYPE} ax-rounded-sm ax-bg-muted ax-px-xs`;
// A block that can be wider than the reader's column scrolls sideways inside itself, never the page. While it overflows
// it is a Tab stop (useTabStopWhileScrolling), so a keyboard can scroll it too: not every browser makes a scroller
// focusable on its own, and axe (scrollable-region-focusable, serious) flags one that isn't. While it fits it isn't, so a
// long transcript doesn't gain a Tab stop per code block.
const SCROLLS = `ax-overflow-x-auto ${FOCUS}`;
const PRE = `${SCROLLS} ax-box-border ax-rounded-md ax-border ax-border-solid ax-border-line-border ax-bg-muted ax-p-md ${CODE_TYPE}`;
const TABLE = 'ax-border-collapse';
// A cell keeps its words whole (break-words, overriding the root's break-anywhere), so a wide table scrolls instead of
// breaking every word to squeeze into the column.
const CELL = 'ax-border ax-border-solid ax-border-line-soft ax-px-sm ax-py-xs ax-align-top ax-break-words';
const ALIGN = new Map([
  ['left', 'ax-text-left'],
  ['center', 'ax-text-center'],
  ['right', 'ax-text-right'],
]);

// remark-rehype's footnote section heading is screen-reader-only (its default is a bare `sr-only`, which this package
// doesn't define). It is the only heading that arrives with a class.
const REMARK_REHYPE = { footnoteLabelProperties: { className: ['ax-sr-only'] } };

// Set by `pre`, so `code` inside a code block doesn't draw the inline-code chip.
const InCodeBlock = createContext(false);
// Set by a task-list item: its text names its checkbox.
const TaskItemLabel = createContext<string | undefined>(undefined);

// The text of a task-list item, leaving out its checkbox and any nested list.
interface HastLike {
  type: string;
  tagName?: string;
  value?: string;
  children?: readonly HastLike[];
}
function itemText(node: HastLike): string {
  if (node.type === 'text') return node.value ?? '';
  if (node.type !== 'element' || node.tagName === 'ul' || node.tagName === 'ol') return '';
  return (node.children ?? []).map(itemText).join('');
}

type Props<T extends keyof JSX.IntrinsicElements> = JSX.IntrinsicElements[T] & ExtraProps;
interface ChildrenOnly {
  children?: ReactNode;
}

function Anchor({ node: _node, className: _className, href, children, ...rest }: Props<'a'>) {
  return (
    <a {...rest} href={href} target="_blank" rel="noopener noreferrer" className={LINK}>
      {children}
    </a>
  );
}

function AltText({ alt }: Props<'img'>) {
  return <span className={ALT_TEXT}>{alt !== undefined && alt.length > 0 ? alt : 'image'}</span>;
}

// GFM's task-list items are the only inputs markdown makes (raw HTML stays text). Never interactive.
function TaskCheckbox({ checked }: Props<'input'>) {
  const label = useContext(TaskItemLabel);
  return <input type="checkbox" checked={checked === true} disabled aria-label={label || undefined} className={CHECKBOX} />;
}

function ListItem({ node, className, children }: Props<'li'>) {
  const item = (
    <li dir="auto" className={ITEM}>
      {children}
    </li>
  );
  if (node === undefined || !(className ?? '').split(' ').includes('task-list-item')) return item;
  return <TaskItemLabel.Provider value={itemText(node).replace(/\s+/g, ' ').trim()}>{item}</TaskItemLabel.Provider>;
}

function InlineOrBlockCode({ children }: ChildrenOnly) {
  return <code className={useContext(InCodeBlock) ? CODE_TYPE : INLINE_CODE}>{children}</code>;
}

function codeBlock(gap: string) {
  return function CodeBlock({ children }: ChildrenOnly) {
    const [ref, tabIndex] = useTabStopWhileScrolling<HTMLPreElement>();
    return (
      <pre ref={ref} tabIndex={tabIndex} dir="ltr" className={cx(gap, PRE)}>
        <InCodeBlock.Provider value={true}>{children}</InCodeBlock.Provider>
      </pre>
    );
  };
}

function scrollingTable(gap: string) {
  return function ScrollingTable({ children }: ChildrenOnly) {
    const [ref, tabIndex] = useTabStopWhileScrolling<HTMLDivElement>();
    return (
      <div ref={ref} tabIndex={tabIndex} className={cx(gap, SCROLLS)}>
        <table className={TABLE}>{children}</table>
      </div>
    );
  };
}

function components(size: Size): Components {
  const gap = GAP[size];
  const [h1, h2, h3plus] = HEADING[size];

  // A `#` sits at the surrounding heading level (HeadingLevelContext, 2 by default); each `#` more is one level deeper.
  const heading = (depth: number, type: string) =>
    function MarkdownHeading({ id, className, children }: Props<'h1'>) {
      const base = Math.min(6, Math.max(1, Math.trunc(useContext(HeadingLevelContext))));
      const Tag = TAGS[Math.min(6, base + depth - 1) - 1]!;
      return (
        <Tag id={id} dir="auto" className={className === 'ax-sr-only' ? 'ax-sr-only' : cx(HEADING_SPACE[size], type)}>
          {children}
        </Tag>
      );
    };

  const cell = (Tag: 'th' | 'td') =>
    function MarkdownCell({ style, children }: { style?: CSSProperties | undefined; children?: ReactNode }) {
      // GFM alignment arrives as style.textAlign (hast-util-to-jsx-runtime); this package never ships a style attribute.
      const align = typeof style?.textAlign === 'string' ? ALIGN.get(style.textAlign) : undefined;
      return (
        <Tag dir="auto" className={cx(CELL, align ?? 'ax-text-start', Tag === 'th' && 'ax-font-semibold')}>
          {children}
        </Tag>
      );
    };

  return {
    a: Anchor,
    img: AltText,
    input: TaskCheckbox,
    li: ListItem,
    code: InlineOrBlockCode,
    h1: heading(1, h1),
    h2: heading(2, h2),
    h3: heading(3, h3plus),
    h4: heading(4, h3plus),
    h5: heading(5, h3plus),
    h6: heading(6, h3plus),
    p: ({ children }: ChildrenOnly) => (
      <p dir="auto" className={gap}>
        {children}
      </p>
    ),
    ul: ({ children }: ChildrenOnly) => <ul className={cx(gap, LIST, 'ax-list-disc')}>{children}</ul>,
    ol: ({ start, children }: Props<'ol'>) => (
      <ol start={start} className={cx(gap, LIST, 'ax-list-decimal')}>
        {children}
      </ol>
    ),
    blockquote: ({ children }: ChildrenOnly) => (
      <blockquote dir="auto" className={cx(gap, QUOTE)}>
        {children}
      </blockquote>
    ),
    hr: () => <hr className={cx(gap, RULE)} />,
    pre: codeBlock(gap),
    table: scrollingTable(gap),
    th: cell('th'),
    td: cell('td'),
  };
}

// Built once per size: a new map per render would give react-markdown new component types and remount the tree.
const COMPONENTS: Record<Size, Components> = { md: components('md'), sm: components('sm') };

export function Markdown({ text, hideLink, size = 'md' }: MarkdownProps): ReactElement {
  return (
    <div dir="auto" className={ROOT[size]}>
      <ReactMarkdown
        remarkPlugins={hideLink ? [remarkGfm, remarkHideLinks(hideLink)] : [remarkGfm]}
        urlTransform={safeUrl}
        remarkRehypeOptions={REMARK_REHYPE}
        components={COMPONENTS[size]}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
