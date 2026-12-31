import { createContext, memo, useContext, type CSSProperties, type JSX, type ReactElement, type ReactNode } from 'react';
import ReactMarkdown, { type Components, type ExtraProps } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { cx } from '../internal/cx.js';
import { HeadingLevelContext } from '../internal/heading-level.js';
import { FOCUS_RING } from '../internal/focus.js';
import { TEXT_LINK } from '../internal/link.js';
import { safeUrl } from '../internal/markdown-url.js';
import { remarkHideLinks } from '../internal/remark-hide-links.js';
import { useTabStopWhileScrolling } from '../internal/scroll-stop.js';

export interface MarkdownProps {
  /** Markdown source. Untrusted: raw HTML stays text, every URL passes safeUrl, images show their alt text. */
  text: string;
  /** Links whose RAW url returns true are removed with their text, before the URL policy runs. So are reference-style
   *  links whose definition points at one, and paragraphs left holding only whitespace and emoji decoration.
   *  Keep it pure and stable (a module-level function): `Markdown` is memoised on its props, so a new function each
   *  render re-parses the whole document. */
  hideLink?: (url: string) => boolean;
}

// THE SAFETY MODEL. `text` is model output or a file body: untrusted. Nothing here builds markup from it; react-markdown
// does, with its defaults narrowed, never widened:
//   - raw HTML: no rehype-raw, and react-markdown turns every raw node into a text node, so `<script>` shows as text;
//   - URLs: every href and src goes through safeUrl (the same allowlist channel-web had), and the link component
//     checks its href again;
//   - images: never loaded. A remote <img> would be a request the reader's browser makes because the model asked it to
//     (a tracking pixel); its alt text stands in;
//   - links: open a new tab with no opener and no referrer, written AFTER the source's own attributes so they can't be
//     overridden. Footnote links are the one exception: they jump within the reply (see FOOTNOTE_LINK).
// Text direction: each text block (paragraph, list item, heading, quote, table cell) picks its own from its first strong
// letter (dir="auto"), so an Arabic paragraph in an English reply reads right to left. The root's dir="auto" sets the
// reply's overall direction for what isn't a text block (list indents, the table's column order). Code is always LTR.
//
// Footnote ids keep remark-rehype's `user-content-` prefix, so a footnote's name can't land on an id the app uses. That
// doesn't make them unique on the page: two documents that both have a `[^1]` share `user-content-fn-1`, as they did in
// channel-web, and the footnote section's heading id, `footnote-label`, is fixed and unprefixed (mdast-util-to-hast), so
// any two documents with footnotes repeat it.

// Flow layout, not flex: a caller can clamp lines across paragraphs. Blocks space themselves with a bottom margin; the
// last one in any container drops it.
const ROOT = 'ax-min-w-none ax-break-anywhere ax-font-sans ax-text-body ax-text-fg';
const GAP = 'ax-m-none ax-mb-md last:ax-mb-none';

// Markdown depth (index 0 is `#`) -> type. Never smaller than the text around it; the tag comes from the heading level.
const H1 = 'ax-text-title';
const H2 = 'ax-text-heading';
const H3_PLUS = 'ax-text-body-strong';
const HEADING_SPACE = 'ax-m-none ax-mt-lg ax-mb-sm first:ax-mt-none last:ax-mb-none';
const TAGS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] as const;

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
const SCROLLS = `ax-overflow-x-auto ${FOCUS_RING}`;
// The border is transparent: high contrast, which drops the fill, shows it.
const PRE = `${SCROLLS} ax-box-border ax-rounded-md ax-border ax-border-solid ax-border-transparent ax-bg-muted ax-p-md ${CODE_TYPE}`;
const TABLE = 'ax-border-collapse';
// The outer cells pad nothing, so the table lines up with the words around it. Its scroller clips what sticks out, so it
// reaches 4px further and pads as much, for the focus ring of a link in one of them.
const TABLE_BOX = `${SCROLLS} -ax-mx-xs ax-mb-md ax-px-xs last:ax-mb-none`;
// A cell keeps its words whole (break-words, overriding the root's break-anywhere), so a wide table scrolls instead of
// breaking every word to squeeze into the column.
const CELL = 'ax-px-sm first:ax-ps-none last:ax-pe-none ax-py-xs ax-align-top ax-break-words';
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

// react-markdown already ran href through safeUrl (urlTransform). It runs again here because which attributes count as
// URLs there comes from html-url-attributes, a transitive package on a caret range for anyone installing this one: the
// guarantee that a link never carries `javascript:` shouldn't rest on that list. safeUrl is idempotent.
// Footnote references and back-links are the only links that stay on the page: they jump within this reply. Their ids
// carry remark-rehype's `user-content-` prefix, so a fragment can never reach an id the app owns.
const FOOTNOTE_LINK = /^#user-content-fn(?:ref)?-/;

function Anchor({ node: _node, className: _className, href, children, ...rest }: Props<'a'>) {
  const safe = href === undefined ? undefined : safeUrl(href);
  if (safe !== undefined && FOOTNOTE_LINK.test(safe)) {
    return (
      <a {...rest} href={safe} className={TEXT_LINK}>
        {children}
      </a>
    );
  }
  return (
    <a {...rest} href={safe} target="_blank" rel="noopener noreferrer" className={TEXT_LINK}>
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

// `id` is a footnote's: the target its reference links to.
function ListItem({ node, id, className, children }: Props<'li'>) {
  const item = (
    <li id={id} dir="auto" className={ITEM}>
      {children}
    </li>
  );
  if (node === undefined || !(className ?? '').split(' ').includes('task-list-item')) return item;
  return <TaskItemLabel.Provider value={itemText(node).replace(/\s+/g, ' ').trim()}>{item}</TaskItemLabel.Provider>;
}

function InlineOrBlockCode({ children }: ChildrenOnly) {
  return <code className={useContext(InCodeBlock) ? CODE_TYPE : INLINE_CODE}>{children}</code>;
}

function CodeBlock({ children }: ChildrenOnly) {
  const [ref, tabIndex] = useTabStopWhileScrolling<HTMLPreElement>();
  return (
    <pre ref={ref} tabIndex={tabIndex} dir="ltr" className={cx(GAP, PRE)}>
      <InCodeBlock.Provider value={true}>{children}</InCodeBlock.Provider>
    </pre>
  );
}

function ScrollingTable({ children }: ChildrenOnly) {
  const [ref, tabIndex] = useTabStopWhileScrolling<HTMLDivElement>();
  return (
    <div ref={ref} tabIndex={tabIndex} className={TABLE_BOX}>
      <table className={TABLE}>{children}</table>
    </div>
  );
}

function components(): Components {
  // A `#` sits at the surrounding heading level (HeadingLevelContext, 2 by default); each `#` more is one level deeper.
  const heading = (depth: number, type: string) =>
    function MarkdownHeading({ id, className, children }: Props<'h1'>) {
      const base = Math.min(6, Math.max(1, Math.trunc(useContext(HeadingLevelContext))));
      const Tag = TAGS[Math.min(6, base + depth - 1) - 1]!;
      return (
        <Tag id={id} dir="auto" className={className === 'ax-sr-only' ? 'ax-sr-only' : cx(HEADING_SPACE, type)}>
          {children}
        </Tag>
      );
    };

  const cell = (Tag: 'th' | 'td') =>
    function MarkdownCell({ style, children }: { style?: CSSProperties | undefined; children?: ReactNode }) {
      // GFM alignment arrives as style.textAlign (hast-util-to-jsx-runtime); this package never ships a style attribute.
      const align = typeof style?.textAlign === 'string' ? ALIGN.get(style.textAlign) : undefined;
      return (
        <Tag dir="auto" className={cx(CELL, align ?? 'ax-text-start', Tag === 'th' && 'ax-text-body-strong')}>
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
    h1: heading(1, H1),
    h2: heading(2, H2),
    h3: heading(3, H3_PLUS),
    h4: heading(4, H3_PLUS),
    h5: heading(5, H3_PLUS),
    h6: heading(6, H3_PLUS),
    p: ({ children }: ChildrenOnly) => (
      <p dir="auto" className={GAP}>
        {children}
      </p>
    ),
    ul: ({ children }: ChildrenOnly) => <ul className={cx(GAP, LIST, 'ax-list-disc')}>{children}</ul>,
    ol: ({ start, children }: Props<'ol'>) => (
      <ol start={start} className={cx(GAP, LIST, 'ax-list-decimal')}>
        {children}
      </ol>
    ),
    blockquote: ({ children }: ChildrenOnly) => (
      <blockquote dir="auto" className={cx(GAP, QUOTE)}>
        {children}
      </blockquote>
    ),
    hr: () => <hr className={cx(GAP, RULE)} />,
    pre: CodeBlock,
    table: ScrollingTable,
    th: cell('th'),
    td: cell('td'),
  };
}

// Built once: a new map per render would give react-markdown new component types and remount the tree.
const COMPONENTS = components();

function MarkdownDocument({ text, hideLink }: MarkdownProps): ReactElement {
  return (
    <div dir="auto" className={ROOT}>
      <ReactMarkdown
        remarkPlugins={hideLink ? [remarkGfm, remarkHideLinks(hideLink)] : [remarkGfm]}
        urlTransform={safeUrl}
        remarkRehypeOptions={REMARK_REHYPE}
        components={COMPONENTS}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

// Memoized: a chat re-renders every finished message on each streamed token, and parsing is the expensive part. Callers
// pass a string and a stable hideLink (a module-level function, not an inline arrow), so equal props mean equal output.
export const Markdown = memo(MarkdownDocument);
