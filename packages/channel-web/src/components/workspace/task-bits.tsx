/**
 * Small shared pieces of the Tasks surfaces (the minimal redesign, 2026-10-29):
 * the kind icon, an icon-and-few-words meta chip, an icon-only action button
 * and link, a compact row time, and the status pill.
 *
 * WORDS MOVE INTO TOOLTIPS, NEVER OUT OF THE PAGE. The design replaces meta
 * text with icons, so every icon here carries its full sentence in two
 * places: a Tooltip for sighted pointer and keyboard users, and an accessible
 * name (`aria-label`, or visually hidden text) for screen readers. A chip or
 * button that dropped its words would be a guessing game for exactly the
 * non-technical people the redesign is for.
 *
 * SAID ONCE. A screen reader hears the name (or hidden text), never the open
 * tooltip as well: `Tooltip repeatsName` keeps the open tooltip from adding the
 * same words as a description.
 */
import type { ComponentProps } from 'react';
import { ListChecks, RefreshCw, Repeat2, type LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { TASK_KIND_LABELS } from '@/lib/task-kinds';
import { Text, Tooltip } from '@project-ax/ui';
import { cn } from '@/lib/utils';

type Kind = keyof typeof TASK_KIND_LABELS;

/** One glyph per kind: a loop that never ends, a checklist that does, and a job on repeat. */
export const TASK_KIND_ICONS: Record<Kind, LucideIcon> = {
  'stay-on-top': RefreshCw,
  'get-done': ListChecks,
  repeat: Repeat2,
};

/** The short word beside a kind icon; the tooltip says the whole label. */
export const TASK_KIND_SHORT: Record<Kind, string> = {
  'stay-on-top': 'Stay on top',
  'get-done': 'Get done',
  repeat: 'Repeat',
};

/**
 * An icon and at most a couple of words (“20 min”, “Nov 3”), with the whole
 * sentence in a tooltip and in hidden text. The visible words are hidden from
 * screen readers so the sentence isn't read twice.
 */
export function MetaChip({
  icon: Icon,
  label,
  description,
  emphasis = false,
  className,
}: {
  icon: LucideIcon;
  label?: string;
  /** The full sentence the icon and short label stand for. */
  description: string;
  emphasis?: boolean;
  className?: string;
}) {
  return (
    <Tooltip label={description} repeatsName>
      <span
        tabIndex={0}
        className={cn(
          'inline-flex shrink-0 items-center gap-1.5 rounded-sm text-[13px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          emphasis ? 'text-foreground' : 'text-muted-foreground',
          className,
        )}
      >
        <Icon aria-hidden="true" className="size-3.5" />
        {label !== undefined && <span aria-hidden="true">{label}</span>}
        <Text inline visuallyHidden>{description}</Text>
      </span>
    </Tooltip>
  );
}

/** The name of an entry's "See what it did" link: carries the entry's moment so a list of them says which is which. */
export function seeWhatItDidLabel(stamp: string | null): string {
  return stamp !== null ? `See what it did, ${stamp}` : 'See what it did';
}

/**
 * A link drawn as an icon-only button (ArrowUpRight "See what it did"): a real
 * `<a>`, so it opens in a new tab too. Its name is `label` in hidden text,
 * followed by `children` (more hidden words, say the entry's time, so a list
 * of them still says which is which); the tooltip says `label`.
 */
export function IconLink({
  icon: Icon,
  label,
  className,
  children,
  ...props
}: Omit<ComponentProps<'a'>, 'aria-label'> & { icon: LucideIcon; label: string }) {
  return (
    <Tooltip label={label} repeatsName>
      <Button asChild variant="ghost" size="icon" className={cn('size-7 shrink-0 text-muted-foreground', className)}>
        <a {...props}>
          <Icon aria-hidden="true" />
          <Text inline visuallyHidden>{label}</Text>
          {children}
        </a>
      </Button>
    </Tooltip>
  );
}
