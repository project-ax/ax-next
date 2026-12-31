import * as RadixToggleGroup from '@radix-ui/react-toggle-group';
import type { LucideIcon } from 'lucide-react';
import { Fragment, useId } from 'react';
import type { MouseEvent } from 'react';
import { BUTTON_GLYPH } from '../internal/ButtonBase.js';
import { cx } from '../internal/cx.js';
import { TooltipWithReason } from './Tooltip.js';
import { FOCUS_RING } from '../internal/focus.js';

export interface ToggleGroupItem<V extends string> {
  value: V;
  /** The item's accessible name: its visible text, or, with `icon`, its tooltip. */
  label: string;
  /** An icon-only item: `label` names it and shows as its tooltip, as on IconButton. */
  icon?: LucideIcon;
  /** Why it can't be pressed: the item stays focusable, is aria-disabled and described by the reason (also its tooltip). */
  disabledReason?: string;
  /** A small unread mark, aria-hidden: the caller puts the news in `label`. */
  dot?: boolean;
}

interface ToggleGroupCommonProps<V extends string> {
  items: readonly ToggleGroupItem<V>[];
  size?: 'sm' | 'md';
  disabled?: boolean;
  /** A change is being saved: the group is aria-busy and every press is ignored. */
  busy?: boolean;
  invalid?: boolean;
  'aria-describedby'?: string | undefined;
}

interface ToggleGroupSingleProps<V extends string> extends ToggleGroupCommonProps<V> {
  type: 'single';
  value: NoInfer<V> | null;
  onChange: (value: NoInfer<V> | null) => void;
  /** One item is always chosen: pressing the chosen item does nothing (otherwise it clears the choice). */
  required?: boolean;
}

interface ToggleGroupMultipleProps<V extends string> extends ToggleGroupCommonProps<V> {
  type: 'multiple';
  value: readonly NoInfer<V>[];
  /** The pressed values, in `items` order. */
  onChange: (value: NoInfer<V>[]) => void;
  required?: never;
}

type ToggleGroupName =
  | {
      /** Names the group. */
      label: string;
      inFieldset?: never;
    }
  | {
      /** Inside a `Fieldset` whose legend names it: the group keeps role="group", aria-invalid and aria-describedby,
       *  but no name of its own, so the legend's name is said once. */
      inFieldset: true;
      label?: never;
    };

// V is inferred from `items` alone (NoInfer elsewhere): inferring it from a single group's `value` as well would widen a
// multiple group's V to string.
export type ToggleGroupProps<V extends string> = (ToggleGroupSingleProps<V> | ToggleGroupMultipleProps<V>) & ToggleGroupName;

// Items wrap onto the next line on a narrow screen rather than scrolling the page sideways. Radix's roving focus group
// parks focus on the root for a moment on the way to an item; the class hides that, as in Tabs.
const ROOT = 'ax-flex ax-max-w-full ax-min-w-none ax-flex-wrap ax-items-center ax-gap-xs focus:ax-outline-none';
// The pressed look keys off aria-pressed (multiple) and aria-checked (single, where Radix uses role="radio"), so it
// never drifts from the state. Not data-state: the item tooltip's trigger writes its own data-state over the toggle's.
// Off is plain words, on a fill and medium weight, both in the text colour. Not a row's `selected` fill: in dark that is
// all but the colour of the dialogs these sit in.
// High contrast drops fills, so there the item that is on gets an outline, in the system's text colour as Nav's current
// row does. It is the border, not an outline like Nav's: that would take the place of the focus ring, and the keyboard
// would look like nothing on the item that is on. An item that is off hides its border, so only one looks picked.
const ITEM =
  'ax-relative ax-box-border ax-inline-flex ax-items-center ax-justify-center ax-shrink-0 ax-min-w-none ax-rounded-md ' +
  'ax-border ax-border-solid ax-border-transparent ax-bg-transparent ax-text-fg ax-font-sans ax-text-body ' +
  'ax-cursor-pointer ax-transition-colors ax-duration-fast ax-min-h-touch md:ax-min-h-none aria-disabled:ax-cursor-not-allowed ' +
  'aria-pressed:ax-bg-fill-hover aria-pressed:ax-text-body-strong aria-checked:ax-bg-fill-hover aria-checked:ax-text-body-strong ' +
  'forced-colors:ax-border-system-canvas ' +
  'forced-colors:aria-pressed:ax-border-2 forced-colors:aria-pressed:ax-border-system-text ' +
  'forced-colors:aria-checked:ax-border-2 forced-colors:aria-checked:ax-border-system-text ' +
  'disabled:ax-pointer-events-none disabled:ax-opacity-50 aria-disabled:ax-opacity-50 ' +
  FOCUS_RING;
// Only an item a press would change gets the hover fill. A blocked item (disabledReason) shows not-allowed; every item
// of a busy group shows the wait cursor (a blocked item keeps not-allowed: its aria-disabled rule is more specific).
const PRESSABLE = 'hover:ax-bg-fill';
const BUSY = 'ax-cursor-wait';
const TEXT_SIZE = { sm: 'ax-h-control-sm ax-px-sm', md: 'ax-h-control-md ax-px-md' } as const;
const ICON_SIZE = {
  sm: 'ax-h-control-sm ax-w-control-sm ax-min-w-touch md:ax-min-w-none',
  md: 'ax-h-control-md ax-w-control-md ax-min-w-touch md:ax-min-w-none',
} as const;
// Every package-rendered string: isolated (bdi).
const TEXT = 'ax-block ax-whitespace-nowrap';
const DOT = 'ax-absolute ax-right-xs ax-top-xs ax-h-sm ax-w-sm ax-rounded-full ax-bg-accent';

// Radix's roving focus group always writes style="outline:none". An explicit undefined outline overrides it, so
// neither the server HTML nor the DOM carries a style attribute; ROOT's focus:ax-outline-none does the job.
const NO_INLINE_OUTLINE = { outline: undefined };

// A press on a busy group or a blocked item: Radix's toggle skips its own handler when the default is prevented.
function ignore(e: MouseEvent<HTMLButtonElement>) {
  e.preventDefault();
}

export function ToggleGroup<V extends string>(props: ToggleGroupProps<V>) {
  const { items, size = 'md', disabled, busy, invalid, 'aria-describedby': describedBy } = props;
  const base = useId();
  const reasonId = (i: number) => `${base}-reason-${i}`;
  const known = (v: string): v is V => items.some((item) => item.value === v);

  const children = items.map((item, i) => {
    const reason = item.disabledReason || undefined;
    const Icon = item.icon;
    const node = (
      <RadixToggleGroup.Item
        value={item.value}
        aria-label={Icon ? item.label : undefined}
        aria-disabled={reason ? true : undefined}
        aria-describedby={reason ? reasonId(i) : undefined}
        onClick={busy || reason ? ignore : undefined}
        className={cx(ITEM, busy ? BUSY : !reason && PRESSABLE, Icon ? ICON_SIZE[size] : TEXT_SIZE[size])}
      >
        {Icon ? <Icon aria-hidden="true" className={BUTTON_GLYPH} /> : <bdi className={TEXT}>{item.label}</bdi>}
        {item.dot ? <span data-dot="" aria-hidden="true" className={DOT} /> : null}
      </RadixToggleGroup.Item>
    );
    // The tooltip: an icon item's label (and reason), or a text item's reason. The item's own aria-describedby (the
    // hidden reason) wins over the tooltip's, so the reason is described once.
    let control = node;
    if (Icon) {
      control = (
        <TooltipWithReason label={item.label} repeatsName reason={reason}>
          {node}
        </TooltipWithReason>
      );
    } else if (reason) {
      control = (
        <TooltipWithReason label={reason} repeatsName>
          {node}
        </TooltipWithReason>
      );
    }
    return (
      <Fragment key={item.value}>
        {control}
        {/* hidden, as IconButton's: read as the description only, never again when reading the page line by line. */}
        {reason ? (
          <span id={reasonId(i)} hidden>
            {reason}
          </span>
        ) : null}
      </Fragment>
    );
  });

  const common = {
    'aria-label': props.inFieldset ? undefined : props.label,
    'aria-busy': busy ? true : undefined,
    'aria-invalid': invalid ? true : undefined,
    'aria-describedby': describedBy,
    disabled: Boolean(disabled),
    className: ROOT,
    style: NO_INLINE_OUTLINE,
  };

  if (props.type === 'single') {
    const { value, onChange, required } = props;
    // Radix reports a cleared choice as ''.
    const change = (next: string) => {
      if (next === '') {
        if (!required) onChange(null);
      } else if (known(next)) {
        onChange(next);
      }
    };
    return (
      <RadixToggleGroup.Root type="single" value={value ?? ''} onValueChange={change} {...common}>
        {children}
      </RadixToggleGroup.Root>
    );
  }

  const { value, onChange } = props;
  const change = (next: string[]) => {
    const pressed = new Set(next);
    onChange(items.filter((item) => pressed.has(item.value)).map((item) => item.value));
  };
  return (
    <RadixToggleGroup.Root type="multiple" value={[...value]} onValueChange={change} {...common}>
      {children}
    </RadixToggleGroup.Root>
  );
}
