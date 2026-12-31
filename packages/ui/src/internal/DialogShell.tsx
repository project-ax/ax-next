import * as Dialog from '@radix-ui/react-dialog';
import type { LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent, type ReactNode, type RefObject } from 'react';
import { Button, type ButtonSize } from '../components/Button.js';
import { Heading } from '../components/Heading.js';
import { IconButton } from '../components/IconButton.js';
import { Notice } from '../components/Notice.js';
import { Text } from '../components/Text.js';
import { ColumnGapContext } from './column-gap.js';
import { cx } from './cx.js';
import { FIELDSET } from './FieldsetFrame.js';
import { FOCUSABLE } from './focusable.js';
import { captureOpener, restoreOpener } from './opener.js';
import { useTabStopWhileScrolling } from './scroll-stop.js';
import { OVERLAY, OVERLAY_PANEL } from './overlay.js';
import { TightRowContext } from './tight-row.js';

/** What a failed request shows: a string is a danger Notice (role alert); `{ tone: 'info' }` is a quiet one (role status). */
export type DialogFailure = string | { message: string; tone: 'info' };

/** Resolve: close. Throw: show the failure and stay open. 'keep-open': stay open with no Notice (a field shows the error). */
export type DialogAction = () => Promise<void | 'keep-open'> | void | 'keep-open';

export type DialogSize = 'narrow' | 'form' | 'content';

// ConfirmActionTrigger and FormDialogTrigger: one type, two names.
export interface DialogTrigger {
  label: string;
  intent?: 'secondary' | 'quiet';
  size?: ButtonSize;
  icon?: LucideIcon;
  iconOnly?: boolean;
}

export const DEFAULT_FAILURE = "That didn't work. Try again.";

/**
 * The elements and flags the request lifecycle and the shell share. `useDialogRequest` makes them, and the shell
 * attaches them; a story view that pins a state makes its own with `useDialogParts`.
 */
export interface DialogParts {
  /** The body's fieldset: the invalid-field search, the first field, and where focus was at submit. */
  body: RefObject<HTMLFieldSetElement | null>;
  /** The footer: its last button is the primary one (the confirm, the submit). */
  footer: RefObject<HTMLDivElement | null>;
  trigger: RefObject<HTMLButtonElement | null>;
  content: { current: HTMLDivElement | null };
  /** What had focus when the dialog opened, to return to on close. */
  opener: { current: HTMLElement | null };
  /** Set when this opening ends in a close, so onClosed runs. An unmount while open isn't a close. */
  closing: { current: boolean };
}

export function useDialogParts(): DialogParts {
  const body = useRef<HTMLFieldSetElement>(null);
  const footer = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const content = useRef<HTMLDivElement | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const closing = useRef(false);
  return useRef<DialogParts>({ body, footer, trigger, content, opener, closing }).current;
}

export interface DialogRequestOptions {
  /** Controlled open state; without it the dialog keeps its own (trigger mode). */
  controlled?: { open: boolean; onOpenChange: (open: boolean) => void } | undefined;
  errorMessage?: ((err: unknown) => DialogFailure) | undefined;
  failureFocus?: RefObject<HTMLElement | null> | undefined;
}

export interface DialogRequest {
  open: boolean;
  /** Escape, the overlay, Cancel and the trigger arrive here. While a request is pending they do nothing. */
  onOpenChange: (open: boolean) => void;
  pending: boolean;
  failure: DialogFailure | null;
  /** Runs the request. A second call while one is pending (even in the same tick) does nothing. */
  run: (action: DialogAction) => void;
  parts: DialogParts;
}

const usable = (el: HTMLElement | null): HTMLElement | null => (el?.isConnected && !el.matches(':disabled') ? el : null);

function primaryButton(footer: HTMLElement | null): HTMLButtonElement | null {
  const buttons = footer?.querySelectorAll('button');
  return buttons?.length ? buttons[buttons.length - 1]! : null;
}

/**
 * Internal: the request lifecycle both dialogs share. It owns the open state (in trigger mode), the pending guard, the
 * failure, and focus around a request: parked on the primary button while pending (if it was in the body, which is
 * disabled), then after a failure on the first invalid field, else `failureFocus`, else where the person submitted from.
 *
 * Each opening has an id. A request that settles after its opening ended (the parent closed it, or it unmounted) does
 * nothing: it doesn't close a newer opening, show a stale failure, or call back into an unmounted parent.
 */
export function useDialogRequest({ controlled, errorMessage, failureFocus }: DialogRequestOptions): DialogRequest {
  const parts = useDialogParts();
  const [innerOpen, setInnerOpen] = useState(false);
  const open = controlled ? controlled.open : innerOpen;
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<DialogFailure | null>(null);
  // Bumps on every failure (thrown or 'keep-open'), so focus moves after the render that re-enables the body.
  const [failures, setFailures] = useState(0);
  // Set synchronously, before any re-render: a second click or Enter in the same tick must not run the request again.
  const pendingRef = useRef(false);
  const opening = useRef(0);
  const mounted = useRef(false);
  const submittedFrom = useRef<HTMLElement | null>(null);

  // The opening is over: whatever it had in flight is stale (its settle does nothing), and nothing is pending.
  // Mutates refs during render on purpose: a monotonic counter, so a StrictMode double-render only over-bumps it.
  function endOpening() {
    opening.current += 1;
    pendingRef.current = false;
  }

  // Each opening starts idle and without a failure, however the last one ended (a controlled parent setting open=false
  // mid-request included). The close ends the opening here, in the render that shows it closed, not in an effect: a
  // request settling before passive effects flush must already be stale. Opening clears again, for a failure that
  // landed while closed.
  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    if (!open) endOpening();
    setFailure(null);
    setPending(false);
  }

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    // A close, from inside or from the parent, ends in onClosed; a new opening starts without one pending.
    parts.closing.current = !open;
  }, [open, parts]);

  useEffect(() => {
    if (failures === 0) return;
    const from = submittedFrom.current;
    submittedFrom.current = null;
    const invalid = parts.body.current?.querySelector<HTMLElement>('[aria-invalid="true"]') ?? null;
    (usable(invalid) ?? usable(failureFocus?.current ?? null) ?? usable(from))?.focus();
    // Only a new failure moves focus (failureFocus is read when it happens, not watched).
  }, [failures]);

  const setOpen = (next: boolean) => {
    if (!next) {
      parts.closing.current = true;
      endOpening();
    }
    if (controlled) controlled.onOpenChange(next);
    else setInnerOpen(next);
  };

  const onOpenChange = (next: boolean) => {
    if (pendingRef.current) return;
    setOpen(next);
  };

  const settle = async (action: DialogAction, id: number) => {
    const stale = () => !mounted.current || id !== opening.current;
    let result: void | 'keep-open';
    try {
      result = await action();
    } catch (err) {
      if (stale()) return;
      let shown: DialogFailure;
      try {
        shown = errorMessage ? errorMessage(err) : DEFAULT_FAILURE;
      } catch {
        shown = DEFAULT_FAILURE;
      }
      pendingRef.current = false;
      setPending(false);
      setFailure(shown);
      setFailures((n) => n + 1);
      return;
    }
    if (stale()) return;
    pendingRef.current = false;
    setPending(false);
    if (result === 'keep-open') {
      setFailures((n) => n + 1);
      return;
    }
    setOpen(false);
  };

  const run = (action: DialogAction) => {
    if (pendingRef.current) return;
    pendingRef.current = true;
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    submittedFrom.current = active;
    // The body is about to be disabled, which would drop focus from a field in it to <body>.
    if (active && parts.body.current?.contains(active)) primaryButton(parts.footer.current)?.focus();
    setPending(true);
    setFailure(null);
    void settle(action, opening.current);
  };

  return { open, onOpenChange, pending, failure, run, parts };
}

// The overlay (scrim) doubles as the centering container; Content sits inside it (Radix's scrollable-overlay layout).
const CENTERING = cx(OVERLAY, 'ax-flex ax-items-center ax-justify-center ax-overflow-y-auto ax-p-md');
// At most the viewport's height, less the overlay's padding: the title and the footer stay put and the body scrolls.
// border-box, so the width and height caps include the padding and border: on a phone it fits inside the overlay.
// The box pads no sides: every part pads its own. The scrolling region clips what sticks out of it, so it needs its room
// inside: a list reaches 12px past its column on both sides, and a field's focus ring 4px.
const CONTENT = cx(
  OVERLAY_PANEL,
  'ax-box-border ax-flex ax-max-h-dialog ax-w-full ax-flex-col ax-gap-md ax-py-lg focus:ax-outline-none',
);
const WIDTH: Record<DialogSize, string> = {
  narrow: 'ax-max-w-narrow',
  form: 'ax-max-w-form',
  content: 'ax-max-w-content',
};
// A person's name, a host or a skill id can be one long token: it breaks rather than widening the dialog.
const PART = 'ax-min-w-none ax-break-words ax-px-lg';
// The form spans the body, the failure and the footer, and shrinks with the content so the region inside can scroll.
const FORM = 'ax-m-none ax-flex ax-min-h-none ax-flex-col ax-gap-md';
// min-h-none lets the region shrink below its content in the column, so it scrolls instead of pushing the footer off. It
// is as wide as the box, so its own focus ring is drawn inside it.
const REGION =
  'ax-flex ax-min-h-none ax-min-w-none ax-flex-col ax-gap-md ax-overflow-y-auto ax-break-words ax-px-lg ax-py-xs ' +
  'focus-visible:ax-outline focus-visible:ax-outline-2 focus-visible:ax-outline-offset-inset focus-visible:ax-outline-line-ring';
const BODY = 'ax-flex ax-min-w-none ax-flex-col ax-gap-md';

// While it overflows it is a Tab stop (useTabStopWhileScrolling), so a keyboard can scroll it. Its own component, so
// the hook's ref and observers attach when the dialog content mounts, not when the (closed) dialog does.
function ScrollRegion({ children }: { children: ReactNode }) {
  const [ref, tabStop] = useTabStopWhileScrolling<HTMLDivElement>('y');
  return (
    <div ref={ref} tabIndex={tabStop} className={REGION}>
      {children}
    </div>
  );
}

function TriggerButton({ label, intent, size = 'md', icon, iconOnly, ...slot }: DialogTrigger) {
  // `slot` carries what Dialog.Trigger (asChild) adds: onClick, ref, aria-haspopup/-expanded/-controls, data-state.
  // Button and IconButton pass unknown props through to ButtonBase, which spreads them onto the <button>.
  if (iconOnly && icon) {
    return <IconButton {...slot} label={label} icon={icon} intent={intent ?? 'quiet'} size={size} />;
  }
  return (
    <Button {...slot} intent={intent ?? 'secondary'} size={size} {...(icon ? { icon } : {})}>
      {label}
    </Button>
  );
}

export interface DialogShellProps {
  title: string;
  description?: string | undefined;
  size: DialogSize;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger?: DialogTrigger | undefined;
  pending: boolean;
  failure: DialogFailure | null;
  parts: DialogParts;
  /** Where focus starts: an element (ConfirmAction's Cancel), or the body's first control that isn't a link ('body'; its first link when that is all there is; Radix's default without either). */
  initialFocus: RefObject<HTMLElement | null> | 'body';
  onClosed?: (() => void) | undefined;
  /** Submit mode: one form around the body, the failure and the footer, so Enter in a field submits through the footer. */
  onSubmit?: (() => void) | undefined;
  children?: ReactNode;
  footer: ReactNode;
}

/** Where a dialog's focus starts. A link in the words above a field is something to read past, not where the work starts. */
function firstControl(body: HTMLElement | null): HTMLElement | null {
  const all = [...(body?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
  return all.find((el) => el.tagName !== 'A') ?? all[0] ?? null;
}

/**
 * Internal: the dialog both ConfirmAction and FormDialog draw. The title stays put at the top; the description and the
 * body scroll between it and the footer; a failure sits just above the footer. The body is a fieldset, disabled while
 * a request is pending. On close, focus returns to what opened the dialog, unless something else has already taken it,
 * and then `onClosed` runs.
 */
export function DialogShell({
  title,
  description,
  size,
  open,
  onOpenChange,
  trigger,
  pending,
  failure,
  parts,
  initialFocus,
  onClosed,
  onSubmit,
  children,
  footer,
}: DialogShellProps) {
  // Without a description, tell Radix there is none on purpose (it warns otherwise).
  const describedBy = description ? {} : { 'aria-describedby': undefined };

  const onOpenAutoFocus = (e: Event) => {
    // Still the pre-open element: FocusScope fires this before moving focus into the dialog.
    parts.opener.current = parts.trigger.current ?? captureOpener();
    const target =
      initialFocus === 'body' ? firstControl(parts.body.current) : initialFocus.current;
    if (target) {
      e.preventDefault();
      target.focus();
    }
  };

  // Radix runs this a tick after the content unmounts, even when the whole dialog unmounted with it.
  const onCloseAutoFocus = (e: Event) => {
    e.preventDefault();
    const opener = parts.opener.current;
    parts.opener.current = null;
    restoreOpener(opener, parts.content.current);
    if (parts.closing.current) {
      parts.closing.current = false;
      onClosed?.();
    }
  };

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    // React bubbles synthetic events through portals: without this, a caller's own form around the dialog submits too.
    e.stopPropagation();
    onSubmit?.();
  };

  const failureNotice =
    failure === null ? null : (
      <div className={PART}>
        {typeof failure === 'string' ? <Notice tone="danger">{failure}</Notice> : <Notice tone="info">{failure.message}</Notice>}
      </div>
    );
  const lower = (
    <TightRowContext.Provider value={false}>
      {description || children ? (
        <ScrollRegion>
          {description ? (
            <Dialog.Description asChild>
              <Text role="body" wrap="words">
                {description}
              </Text>
            </Dialog.Description>
          ) : null}
          {children ? (
            <fieldset ref={parts.body} disabled={pending} className={FIELDSET}>
              <div className={BODY}>
                <ColumnGapContext.Provider value="md">{children}</ColumnGapContext.Provider>
              </div>
            </fieldset>
          ) : null}
        </ScrollRegion>
      ) : null}
      {failureNotice}
      <div ref={parts.footer} className="ax-px-lg">
        {footer}
      </div>
    </TightRowContext.Provider>
  );

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      {trigger ? (
        <Dialog.Trigger asChild ref={parts.trigger}>
          <TriggerButton {...trigger} />
        </Dialog.Trigger>
      ) : null}
      <Dialog.Portal>
        <Dialog.Overlay className={CENTERING}>
          <Dialog.Content
            ref={(el) => {
              // Kept after unmount: the close handler runs a tick later and still asks whether focus was inside it.
              if (el) parts.content.current = el;
            }}
            className={cx(CONTENT, WIDTH[size])}
            {...describedBy}
            onOpenAutoFocus={onOpenAutoFocus}
            onCloseAutoFocus={onCloseAutoFocus}
          >
            <div className={PART}>
              <Dialog.Title asChild>
                <Heading role="heading">{title}</Heading>
              </Dialog.Title>
            </div>
            {onSubmit ? (
              <form className={FORM} onSubmit={submit}>
                {lower}
              </form>
            ) : (
              lower
            )}
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
