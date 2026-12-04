import * as RadixMenu from '@radix-ui/react-dropdown-menu';
import { Check, ChevronRight, type LucideIcon } from 'lucide-react';
import { Children, cloneElement, createContext, Fragment, isValidElement, useContext, useEffect, useId, useRef, useState } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { RemoveScroll } from 'react-remove-scroll';
import { cx } from '../internal/cx.js';

export interface MenuProps {
  /** A package Button or IconButton, or a component that forwards its props and ref to one <button>.
      Its accessible name names the menu. A trigger that is aria-disabled (busy, or disabled with a reason) never opens. */
  trigger: ReactElement;
  align?: 'start' | 'end' | undefined;
  /** 'trigger': at least as wide as the trigger. */
  width?: 'content' | 'trigger' | undefined;
  /** Non-interactive content above the items (UserMenu: name, email, usage line, version). */
  header?: ReactNode;
  /** A muted, non-interactive line after the items ("Managed by an admin"). */
  note?: string | undefined;
  open?: boolean | undefined;
  onOpenChange?: ((open: boolean) => void) | undefined;
  /** MenuGroup | MenuItem | MenuRadioGroup | MenuSub. The package draws the dividers between groups. */
  children: ReactNode;
}

type MenuItemLead = { icon?: LucideIcon | undefined; leading?: never } | { leading?: ReactNode; icon?: never };
export type MenuItemProps = MenuItemLead & {
  children: string;
  /** Runs once the menu has closed and focus is back on the trigger. */
  onSelect: () => void;
  /** A second line. */
  description?: string | undefined;
  tone?: 'danger' | undefined;
  /** A check mark, plus aria-current="true". */
  current?: boolean | undefined;
  disabled?: boolean | undefined;
};

export interface MenuGroupProps {
  label?: string | undefined;
  children: ReactNode;
}

export interface MenuRadioGroupProps<V extends string> {
  label?: string | undefined;
  value: V;
  onValueChange: (value: V) => void;
  options: readonly { value: V; label: string }[];
  /** Keep the menu open after a pick, so the next arrow press can try another (the theme picker). */
  keepOpen?: boolean | undefined;
}

export interface MenuSubProps {
  label: string;
  icon?: LucideIcon | undefined;
  children: ReactNode;
}

// Content caps its height (preset maxHeight.menu) and scrolls; max-w-narrow keeps it inside a 390px phone.
const CONTENT =
  'ax-z-50 ax-box-border ax-max-h-menu ax-max-w-narrow ax-overflow-y-auto ax-overflow-x-hidden ax-rounded-md ax-border ax-border-solid ax-border-line-border ' +
  'ax-bg-overlay ax-p-xs ax-shadow-overlay ax-font-sans ax-text-fg focus:ax-outline-none';
// Radix moves focus to the highlighted item, so focus: is the highlight. aria-expanded: is an open submenu's trigger.
const ITEM =
  'ax-relative ax-box-border ax-flex ax-cursor-default ax-select-none ax-items-center ax-gap-sm ax-rounded-sm ax-px-sm ax-py-xs ' +
  'ax-min-h-touch md:ax-min-h-control-sm ax-text-body ax-outline-none focus:ax-bg-muted aria-expanded:ax-bg-muted ' +
  'aria-disabled:ax-pointer-events-none aria-disabled:ax-opacity-50';
const ITEM_TONE = { default: 'ax-text-fg', danger: 'ax-text-status-danger' } as const;
// Every package-rendered string: isolated (bdi) and allowed to wrap.
const TEXT = 'ax-block ax-min-w-none ax-break-words';
const BODY = 'ax-flex ax-min-w-none ax-flex-1 ax-flex-col';
// 12px lines use fg-muted, never fg-subtle (under 4.5:1, ruling R7).
const DESCRIPTION = 'ax-block ax-min-w-none ax-break-words ax-text-caption ax-text-fg-muted';
const QUIET_LINE = 'ax-px-sm ax-py-xs ax-text-caption ax-text-fg-muted';
const GLYPH = 'ax-h-lg ax-w-lg ax-shrink-0';
const LEAD = 'ax-flex ax-shrink-0 ax-items-center';
const HEADER = 'ax-px-sm ax-py-xs';
const DIVIDER = 'ax-my-xs ax-border-0 ax-border-t ax-border-solid ax-border-line-border';

// An item records its action here; Menu runs it once the menu has closed and focus is back on the trigger.
const RecordAction = createContext<(action: () => void) => void>((action) => action());

// A trigger that says it's unavailable (busy, or disabled with a reason) stays focusable for its tooltip but never opens.
function refusesToOpen(el: HTMLElement | null): boolean {
  if (el === null) return false;
  return el.getAttribute('aria-disabled') === 'true' || el.matches(':disabled');
}

// Menu is never modal (AXWM-3: a modal menu whose trigger unmounts leaves <body> unclickable), so Radix gives it no
// scroll lock. Inside a modal Dialog (the phone drawer) the Dialog's lock then swallows the wheel and touch over the
// portalled content. This lock, the newest while the menu is open, lets the content scroll and holds the page still, as a
// modal menu did. It sets no pointer-events and no inline style: forwardProps puts its capture handlers and ref on the
// content itself, the scroll container. A submenu needs no lock of its own: it sits inside the content in the React tree,
// so its wheel and touch events reach these capture handlers too.
function ScrollLock({ enabled, children }: { enabled: boolean; children: ReactElement }) {
  return (
    <RemoveScroll enabled={enabled} forwardProps allowPinchZoom>
      {children}
    </RemoveScroll>
  );
}

// Dev-only, SSR-safe, once per mount (copies useNestingGuard). Radix positions against, and returns focus to, this node.
function useButtonTriggerGuard(ref: { current: HTMLElement | null }) {
  const reported = useRef(false);
  useEffect(() => {
    if (reported.current || process.env.NODE_ENV === 'production') return;
    if (ref.current?.tagName === 'BUTTON') return;
    reported.current = true;
    console.error('Menu: its trigger must render one <button> and forward its props and ref to it (a package Button or IconButton).');
  });
}

// Spread fragments so `<>…</>` and `{cond && …}` children are judged item by item.
function flatten(children: ReactNode, prefix = ''): ReactNode[] {
  const out: ReactNode[] = [];
  for (const child of Children.toArray(children)) {
    if (isValidElement(child) && child.type === Fragment) {
      out.push(...flatten((child.props as { children?: ReactNode }).children, `${prefix}${String(child.key)}/`));
    } else if (isValidElement(child) && prefix) {
      out.push(cloneElement(child, { key: `${prefix}${String(child.key)}` }));
    } else {
      out.push(child);
    }
  }
  return out;
}

const isGroup = (node: ReactNode): boolean => isValidElement(node) && (node.type === MenuGroup || node.type === MenuRadioGroup);

// The one divider method: a divider between two neighbours when either is a group. Loose items run together.
function withDividers(children: ReactNode): ReactNode[] {
  const items = flatten(children);
  const out: ReactNode[] = [];
  items.forEach((node, i) => {
    if (i > 0 && (isGroup(items[i - 1]) || isGroup(node))) out.push(<RadixMenu.Separator key={`divider-${i}`} className={DIVIDER} />);
    out.push(node);
  });
  return out;
}

export function Menu({ trigger, align = 'end', width = 'content', header, note, open, onOpenChange, children }: MenuProps) {
  // Typed as the button it should be; the dev guard checks what it really is.
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const chosen = useRef<(() => void) | null>(null);
  const [innerOpen, setInnerOpen] = useState(false);
  const controlled = open !== undefined;
  const isOpen = controlled ? open : innerOpen;
  useButtonTriggerGuard(triggerRef);

  const handleOpenChange = (next: boolean) => {
    if (next && refusesToOpen(triggerRef.current)) return;
    if (!controlled) setInnerOpen(next);
    onOpenChange?.(next);
  };

  // Radix's own close returns focus to the trigger, unless the user clicked elsewhere. After an item, Menu does it
  // itself and only then runs the action, so a dialog the action opens returns focus to the trigger when it closes.
  const onCloseAutoFocus = (event: Event) => {
    const action = chosen.current;
    chosen.current = null;
    if (action === null) return;
    event.preventDefault();
    triggerRef.current?.focus();
    setTimeout(action, 0);
  };

  const items = withDividers(children);
  return (
    <RecordAction.Provider value={(action) => (chosen.current = action)}>
      <RadixMenu.Root modal={false} open={isOpen} onOpenChange={handleOpenChange}>
        <RadixMenu.Trigger asChild ref={triggerRef}>
          {trigger}
        </RadixMenu.Trigger>
        <RadixMenu.Portal>
          <ScrollLock enabled={isOpen}>
            <RadixMenu.Content
              align={align}
              sideOffset={4}
              className={cx(CONTENT, width === 'trigger' && 'ax-min-w-trigger')}
              onCloseAutoFocus={onCloseAutoFocus}
            >
              {header != null && header !== false ? (
                <>
                  <div className={HEADER}>{header}</div>
                  {items.length > 0 ? <RadixMenu.Separator className={DIVIDER} /> : null}
                </>
              ) : null}
              {items}
              {note ? (
                <RadixMenu.Label className={QUIET_LINE}>
                  <bdi className={TEXT}>{note}</bdi>
                </RadixMenu.Label>
              ) : null}
            </RadixMenu.Content>
          </ScrollLock>
        </RadixMenu.Portal>
      </RadixMenu.Root>
    </RecordAction.Provider>
  );
}

export function MenuItem({ icon: Icon, leading, children, onSelect, description, tone, current, disabled }: MenuItemProps) {
  const record = useContext(RecordAction);
  const leadId = useId();
  const labelId = useId();
  const descriptionId = useId();
  const hasLeading = leading !== undefined && leading !== null && leading !== false;
  return (
    <RadixMenu.Item
      className={cx(ITEM, ITEM_TONE[tone ?? 'default'])}
      disabled={disabled === true}
      textValue={children}
      onSelect={() => record(onSelect)}
      // The name is the label then the description: every visible word, label first (WCAG 2.5.3; tests and voice control
      // find an item by its label's start). A leading mark (a StatusMark's state word) is the item's description.
      aria-labelledby={description ? `${labelId} ${descriptionId}` : labelId}
      aria-describedby={hasLeading ? leadId : undefined}
      aria-current={current ? 'true' : undefined}
    >
      {Icon ? <Icon aria-hidden="true" className={GLYPH} /> : null}
      {hasLeading ? (
        <span id={leadId} className={LEAD}>
          {leading}
        </span>
      ) : null}
      <span className={BODY}>
        <bdi id={labelId} className={TEXT}>
          {children}
        </bdi>
        {/* A space between the lines for anything that reads the item's text run together (axe's label-in-name check);
            a whitespace-only text node in a flex column takes no space. */}
        {description ? ' ' : null}
        {description ? (
          <bdi id={descriptionId} className={DESCRIPTION}>
            {description}
          </bdi>
        ) : null}
      </span>
      {current ? <Check aria-hidden="true" className={GLYPH} /> : null}
    </RadixMenu.Item>
  );
}

function GroupLabel({ id, label }: { id: string; label: string }) {
  return (
    <RadixMenu.Label id={id} className={QUIET_LINE}>
      <bdi className={TEXT}>{label}</bdi>
    </RadixMenu.Label>
  );
}

export function MenuGroup({ label, children }: MenuGroupProps) {
  const id = useId();
  return (
    <RadixMenu.Group {...(label ? { 'aria-labelledby': id } : {})}>
      {label ? <GroupLabel id={id} label={label} /> : null}
      {children}
    </RadixMenu.Group>
  );
}

export function MenuRadioGroup<V extends string>({ label, value, onValueChange, options, keepOpen }: MenuRadioGroupProps<V>) {
  const id = useId();
  // Only a rendered option's value reaches the caller, typed as that option's.
  const pick = (next: string) => {
    const option = options.find((o) => o.value === next);
    if (option) onValueChange(option.value);
  };
  const stayOpen = keepOpen ? { onSelect: (event: Event) => event.preventDefault() } : {};
  return (
    <RadixMenu.RadioGroup value={value} onValueChange={pick} {...(label ? { 'aria-labelledby': id } : {})}>
      {label ? <GroupLabel id={id} label={label} /> : null}
      {options.map((o) => (
        <RadixMenu.RadioItem key={o.value} value={o.value} textValue={o.label} className={cx(ITEM, ITEM_TONE.default)} {...stayOpen}>
          <span className={BODY}>
            <bdi className={TEXT}>{o.label}</bdi>
          </span>
          <RadixMenu.ItemIndicator className={LEAD}>
            <Check aria-hidden="true" className={GLYPH} />
          </RadixMenu.ItemIndicator>
        </RadixMenu.RadioItem>
      ))}
    </RadixMenu.RadioGroup>
  );
}

export function MenuSub({ label, icon: Icon, children }: MenuSubProps) {
  return (
    <RadixMenu.Sub>
      <RadixMenu.SubTrigger textValue={label} className={cx(ITEM, ITEM_TONE.default)}>
        {Icon ? <Icon aria-hidden="true" className={GLYPH} /> : null}
        <span className={BODY}>
          <bdi className={TEXT}>{label}</bdi>
        </span>
        <ChevronRight aria-hidden="true" className={GLYPH} />
      </RadixMenu.SubTrigger>
      <RadixMenu.Portal>
        <RadixMenu.SubContent className={CONTENT}>{withDividers(children)}</RadixMenu.SubContent>
      </RadixMenu.Portal>
    </RadixMenu.Sub>
  );
}
