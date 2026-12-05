import * as Popover from '@radix-ui/react-popover';
import { Command, useCommandState } from 'cmdk';
import { Check, ChevronDown, Search } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import type { ReactNode, Ref } from 'react';
import { cx } from '../internal/cx.js';
import { controlBorder, FieldFrame } from '../internal/FieldFrame.js';
import type { FieldBaseProps } from '../internal/FieldFrame.js';
import { ScrollLock } from '../internal/scroll-lock.js';

export interface ComboboxOption {
  value: string;
  label: string;
  /** A second line. It is part of the option's name and a search keyword (a model picker: the provider). */
  description?: string | undefined;
}

export interface ComboboxGroup {
  /** The group's heading, and a search keyword for its options. */
  label: string;
  options: readonly ComboboxOption[];
}

export interface ComboboxProps extends FieldBaseProps {
  /** null (or ''): nothing chosen. An action picker (Add connector) keeps it null. */
  value: string | null;
  /** The popover closes and focus returns to the trigger. */
  onChange: (value: string) => void;
  /** The trigger's text while nothing is chosen ("— Select a model —", "Add connector"). */
  placeholder: string;
  /** The search box's placeholder and accessible name. */
  searchLabel: string;
  /** Shown when no option is left to pick ("No model matches."), unless `notice` says why. */
  emptyText: string;
  options: readonly ComboboxOption[] | readonly ComboboxGroup[];
  /**
   * Offer the typed text (trimmed) as a choice when no option's value or label is exactly it. Returns that choice's
   * label (SkillForm: q => `Add “${q}”`), or null to offer nothing (already added). Picking it calls onChange(text).
   */
  custom?: ((query: string) => string | null) | undefined;
  /**
   * Remote search: called with every query, and with '' when the popover closes. The options are then shown as given
   * (the caller filters), and the caller owns the debounce and drops stale responses.
   */
  onQueryChange?: ((query: string) => void) | undefined;
  /** A status line above the options ("Searching…", a rate-limit message), announced politely. */
  notice?: string | undefined;
  searchMaxLength?: number | undefined;
  /** Turns off only the search box: the options can still be picked (a full list's people search). */
  searchDisabled?: boolean | undefined;
  disabled?: boolean | undefined;
}

// Select's box, as a button: the chosen label (or the placeholder), then the chevron at the end.
const TRIGGER =
  'ax-box-border ax-m-none ax-flex ax-w-full ax-min-w-none ax-cursor-pointer ax-items-center ax-justify-between ax-gap-sm ' +
  'ax-rounded-sm ax-border ax-border-solid ax-bg-surface-raised ax-px-md ax-py-xs ax-min-h-touch md:ax-min-h-control-md ' +
  'ax-text-left ax-text-body ax-font-sans ' +
  'focus-visible:ax-outline focus-visible:ax-outline-2 focus-visible:ax-outline-offset-2 focus-visible:ax-outline-line-ring ' +
  'disabled:ax-cursor-not-allowed disabled:ax-opacity-50';
const CHEVRON = 'ax-h-lg ax-w-lg ax-shrink-0 ax-text-fg-muted';
// At least the trigger's width, never wider than a phone allows; capped in height, with the list scrolling under the
// search box (preset maxHeight.popover).
const CONTENT =
  'ax-z-50 ax-box-border ax-flex ax-max-h-popover ax-min-w-popover-trigger ax-max-w-narrow ax-flex-col ax-overflow-hidden ' +
  'ax-rounded-md ax-border ax-border-solid ax-border-line-border ax-bg-overlay ax-shadow-overlay ax-font-sans ax-text-fg ' +
  'focus:ax-outline-none';
// relative: holds cmdk's visually hidden label.
const ROOT = 'ax-relative ax-flex ax-min-h-none ax-flex-1 ax-flex-col ax-outline-none';
const SEARCH_ROW =
  'ax-box-border ax-flex ax-shrink-0 ax-items-center ax-gap-sm ax-border-0 ax-border-b ax-border-solid ax-border-line-border ' +
  'ax-px-md ax-min-h-touch md:ax-min-h-control-md';
const SEARCH_ICON = 'ax-h-lg ax-w-lg ax-shrink-0 ax-text-fg-muted';
const INPUT =
  'ax-box-border ax-m-none ax-min-w-none ax-flex-1 ax-self-stretch ax-border-0 ax-bg-transparent ax-p-none ' +
  'ax-text-body ax-text-fg ax-font-sans placeholder:ax-text-fg-muted focus:ax-outline-none ' +
  'disabled:ax-cursor-not-allowed disabled:ax-opacity-50';
const LIST = 'ax-min-h-none ax-flex-1 ax-overflow-y-auto ax-overflow-x-hidden ax-p-xs ax-outline-none';
// cmdk marks the highlighted option aria-selected="true"; the chosen one is aria-checked and carries the check. Focus
// stays in the search box, so the highlight is the only sign of what Enter picks: accent-soft, as shadcn's command item
// had (bg-muted is the overlay's own colour in dark), plus an inset ring, as Menu's (a hue-only fill in dark, and
// repainted away under forced colours).
const ITEM =
  'ax-relative ax-box-border ax-flex ax-cursor-default ax-select-none ax-items-center ax-gap-sm ax-rounded-sm ax-px-sm ax-py-xs ' +
  'ax-min-h-touch md:ax-min-h-control-sm ax-text-body ax-text-fg aria-selected:ax-bg-accent-soft ' +
  'aria-selected:ax-outline aria-selected:ax-outline-2 aria-selected:ax-outline-offset-inset aria-selected:ax-outline-line-ring';
// Every package-rendered string: isolated (bdi) and allowed to wrap. Labels carry untrusted text (people's names,
// model and connector names).
const TEXT = 'ax-block ax-min-w-none ax-break-words';
const BODY = 'ax-flex ax-min-w-none ax-flex-1 ax-flex-col';
// 12px lines use fg-muted, never fg-subtle (under 4.5:1).
const DESCRIPTION = 'ax-block ax-min-w-none ax-break-words ax-text-caption ax-text-fg-muted';
const HEADING = 'ax-block ax-min-w-none ax-break-words ax-px-sm ax-py-xs ax-text-caption ax-text-fg-muted';
const NOTICE = 'ax-m-none ax-px-md ax-pt-sm ax-text-caption ax-text-fg-muted';
const EMPTY = 'ax-m-none ax-px-md ax-py-md ax-text-center ax-text-body ax-text-fg-muted';
const GLYPH = 'ax-h-lg ax-w-lg ax-shrink-0';

const isGrouped = (options: ComboboxProps['options']): options is readonly ComboboxGroup[] =>
  options.length > 0 && 'options' in options[0]!;

interface OptionItemProps {
  option: ComboboxOption;
  group: string | undefined;
  checked: boolean;
  onPick: (value: string) => void;
}

function OptionItem({ option, group, checked, onPick }: OptionItemProps) {
  const labelId = useId();
  const descriptionId = useId();
  const keywords = [option.label, option.description, group].filter((k): k is string => Boolean(k));
  return (
    <Command.Item
      value={option.value}
      keywords={keywords}
      onSelect={() => onPick(option.value)}
      className={ITEM}
      // The name is the label then the description, as Menu's items are: two models with one label from two providers
      // are told apart by name.
      aria-labelledby={option.description ? `${labelId} ${descriptionId}` : labelId}
      aria-checked={checked ? 'true' : undefined}
    >
      <span className={BODY}>
        <bdi id={labelId} className={TEXT}>
          {option.label}
        </bdi>
        {/* A space between the lines for anything that reads the option's text run together. */}
        {option.description ? ' ' : null}
        {option.description ? (
          <bdi id={descriptionId} className={DESCRIPTION}>
            {option.description}
          </bdi>
        ) : null}
      </span>
      {checked ? <Check aria-hidden="true" className={GLYPH} /> : null}
    </Command.Item>
  );
}

interface ResultsProps {
  label: string;
  notice: string | undefined;
  emptyText: string;
  /** The custom choice is on offer: cmdk doesn't count it, but the list isn't empty. */
  offersCustom: boolean;
  listRef: Ref<HTMLDivElement>;
  children: ReactNode;
}

// The status line, then the list. A listbox with nothing in it is no listbox (axe aria-required-children), so it hides
// while empty and the status says why: the notice ("Searching…"), or else the empty text. Either is a status message,
// announced politely as the user types.
function Results({ label, notice, emptyText, offersCustom, listRef, children }: ResultsProps) {
  const empty = useCommandState((state) => state.filtered.count === 0) && !offersCustom;
  const status = notice || (empty ? emptyText : '');
  return (
    <>
      {/* Always present while open, so a message is announced when it appears. */}
      <div role="status">
        {status ? (
          <p className={notice ? NOTICE : EMPTY}>
            <bdi className={TEXT}>{status}</bdi>
          </p>
        ) : null}
      </div>
      <Command.List ref={listRef} label={label} className={LIST} hidden={empty}>
        {children}
      </Command.List>
    </>
  );
}

/**
 * A field whose control is a button (`role="combobox"`) that opens a searchable list in a popover: a value picker
 * (a model) or an action picker (Add connector, add a person). The trigger shows the chosen option's label; a value
 * that matches no option shows itself, never another option (#401); nothing chosen shows the placeholder.
 *
 * Never modal (AXWM-3), with its own scroll lock while open, so the list scrolls by wheel and touch inside a modal
 * Dialog. Typing filters the options by value, label, description and group, unless `onQueryChange` takes the search
 * remote. On the server it renders only its closed trigger.
 */
export function Combobox({
  label,
  hideLabel,
  description,
  error,
  invalid,
  id,
  'aria-describedby': describedBy,
  value,
  onChange,
  placeholder,
  searchLabel,
  emptyText,
  options,
  custom,
  onQueryChange,
  notice,
  searchMaxLength,
  searchDisabled,
  disabled,
}: ComboboxProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLElement>(null);
  // The custom choice's cmdk value: generated, so it can't collide with an option's value.
  const customValue = `${useId()}custom`;

  const groups: readonly ComboboxGroup[] | null = isGrouped(options) ? options : null;
  const flat: readonly ComboboxOption[] = groups ? groups.flatMap((g) => g.options) : (options as readonly ComboboxOption[]);
  const current = value === '' ? null : value;
  const chosen = current === null ? undefined : flat.find((o) => o.value === current);
  const shown = chosen?.label ?? current ?? placeholder;

  const typed = query.trim();
  const customLabel =
    custom && typed !== '' && !flat.some((o) => o.value === typed || o.label === typed) ? custom(typed) || null : null;

  const changeQuery = (next: string) => {
    setQuery(next);
    onQueryChange?.(next);
  };
  // Each opening starts from an empty search; the caller hears it cleared, so it can drop a search in flight.
  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next && query !== '') changeQuery('');
  };
  // Radix's close returns focus to the trigger.
  const pick = (next: string) => {
    onChange(next);
    handleOpenChange(false);
  };
  // Focus the search box. With it off, the listbox: named by the label and carrying aria-activedescendant, so a screen
  // reader hears each option the arrows reach, and its keys bubble to cmdk's handler on the root. With nothing to pick
  // (the listbox is hidden), the popover itself: a dialog named by the label, whose status says why it's empty. The
  // search can't change while it's off, so the options as given decide which.
  const focusPicker = (event: Event) => {
    event.preventDefault();
    if (!searchDisabled) inputRef.current?.focus();
    else (flat.length > 0 ? listRef.current : contentRef.current)?.focus();
  };

  const item = (option: ComboboxOption, group?: string) => (
    <OptionItem key={option.value} option={option} group={group} checked={option.value === chosen?.value} onPick={pick} />
  );

  return (
    <FieldFrame
      label={label}
      hideLabel={hideLabel}
      description={description}
      error={error}
      invalid={invalid}
      id={id}
      aria-describedby={describedBy}
    >
      {(a11y) => (
        <Popover.Root open={open} onOpenChange={handleOpenChange}>
          <Popover.Trigger asChild>
            <button
              {...a11y}
              type="button"
              role="combobox"
              disabled={disabled}
              className={cx(TRIGGER, controlBorder(Boolean(a11y['aria-invalid'])))}
            >
              <bdi className={cx(TEXT, chosen === undefined && current === null ? 'ax-text-fg-muted' : 'ax-text-fg')}>{shown}</bdi>
              <ChevronDown aria-hidden="true" className={CHEVRON} />
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <ScrollLock enabled={open} ref={contentRef}>
              <Popover.Content
                align="start"
                sideOffset={4}
                aria-label={label}
                className={CONTENT}
                onOpenAutoFocus={focusPicker}
              >
                <Command
                  label={searchLabel}
                  shouldFilter={onQueryChange === undefined}
                  className={ROOT}
                  // The highlight starts on the current choice.
                  {...(chosen ? { defaultValue: chosen.value } : {})}
                >
                  <div className={SEARCH_ROW}>
                    <Search aria-hidden="true" className={SEARCH_ICON} />
                    <Command.Input
                      ref={inputRef}
                      value={query}
                      onValueChange={changeQuery}
                      placeholder={searchLabel}
                      maxLength={searchMaxLength}
                      disabled={searchDisabled}
                      className={INPUT}
                    />
                  </div>
                  <Results
                    label={label}
                    notice={notice}
                    emptyText={emptyText}
                    offersCustom={customLabel !== null}
                    listRef={listRef}
                  >
                    {groups
                      ? groups.map((group, i) => (
                          <Command.Group
                            key={i}
                            heading={group.label ? <bdi className={HEADING}>{group.label}</bdi> : undefined}
                          >
                            {group.options.map((o) => item(o, group.label))}
                          </Command.Group>
                        ))
                      : flat.map((o) => item(o))}
                    {customLabel !== null ? (
                      <Command.Item forceMount value={customValue} onSelect={() => pick(typed)} className={ITEM}>
                        <span className={BODY}>
                          <bdi className={TEXT}>{customLabel}</bdi>
                        </span>
                      </Command.Item>
                    ) : null}
                  </Results>
                </Command>
              </Popover.Content>
            </ScrollLock>
          </Popover.Portal>
        </Popover.Root>
      )}
    </FieldFrame>
  );
}
