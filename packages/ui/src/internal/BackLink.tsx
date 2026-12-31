import { ChevronLeft, type LucideIcon } from 'lucide-react';
import type { MouseEvent, Ref } from 'react';
import { BUTTON_GLYPH, quietLookClass, type ButtonBaseSize } from './ButtonBase.js';
import { cx } from './cx.js';

/**
 * Where back goes, in words: "chat", "Tasks". It reads "‹ {label}" and is named "Back to {label}" (in a Section, by its
 * words alone). A button (`onBack`) or a real link (`href`, with the caller's `onNavigate` for plain clicks, as `ListRow`
 * does); never both.
 */
export type PageBack =
  | { label: string; onBack: () => void; href?: never; onNavigate?: never }
  | { label: string; href: string; onNavigate?: (event: MouseEvent<HTMLAnchorElement>) => void; onBack?: never };

// It may shrink below its label (the label truncates on one line; the full text stays in the name and title). Its arrow
// starts where the words under it start, and its highlight reaches out past them by 8px. An arrow's drawing starts a few
// pixels inside its box, so the box starts 3px before the words.
const BACK = 'ax-max-w-full ax-gap-sm -ax-ml-sm ax-pl-xs ax-pr-sm';

/** Internal: the one back control, above a page's or a section's title and at the top of a Sidebar. */
export function BackLink({
  back,
  backRef,
  name = `Back to ${back.label}`,
  size = 'sm',
  icon: Arrow = ChevronLeft,
}: {
  back: PageBack;
  backRef?: Ref<HTMLElement> | undefined;
  /** What a screen reader calls it. */
  name?: string | undefined;
  size?: ButtonBaseSize | undefined;
  icon?: LucideIcon | undefined;
}) {
  const className = cx(quietLookClass(size), BACK);
  const label = (
    <>
      <Arrow aria-hidden="true" className={BUTTON_GLYPH} />
      <span className="ax-min-w-none ax-truncate">{back.label}</span>
    </>
  );
  if (back.href !== undefined) {
    return (
      <a
        ref={backRef as Ref<HTMLAnchorElement> | undefined}
        href={back.href}
        aria-label={name}
        title={back.label}
        className={cx(className, 'ax-no-underline')}
        onClick={back.onNavigate}
      >
        {label}
      </a>
    );
  }
  return (
    <button
      ref={backRef as Ref<HTMLButtonElement> | undefined}
      type="button"
      aria-label={name}
      title={back.label}
      className={className}
      onClick={back.onBack}
    >
      {label}
    </button>
  );
}
