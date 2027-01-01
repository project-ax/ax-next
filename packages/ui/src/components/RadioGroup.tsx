import type { LucideIcon } from 'lucide-react';
import { useId } from 'react';
import type { KeyboardEvent, KeyboardEventHandler, Ref } from 'react';
import { preventEnter, RADIO } from '../internal/checkable.js';
import { FieldFrame, TEXT } from '../internal/FieldFrame.js';
import type { FieldBaseProps } from '../internal/FieldFrame.js';
import { FieldsetFrame } from '../internal/FieldsetFrame.js';

export interface RadioOption<V extends string> {
  value: V;
  label: string;
  /** Describes this option's radio. */
  description?: string;
  /** Segmented only, decorative: before the label. */
  icon?: LucideIcon;
  disabled?: boolean;
}

export interface RadioGroupProps<V extends string> extends Omit<FieldBaseProps, 'id'> {
  /** `null`, or a value no option holds: nothing is checked. */
  value: V | null;
  /** Gets only the value of an option this group rendered. */
  onChange: (value: V) => void;
  options: readonly RadioOption<V>[];
  /** `list` (default): one option per row, each with its description. `segmented`: one wrapping row of buttons-like options, still radios. */
  appearance?: 'list' | 'segmented';
  /** Disables the whole group (the native fieldset's `disabled`). */
  disabled?: boolean;
  required?: boolean;
  /** Shared by every radio. Defaults to a generated one. */
  name?: string;
  /** Every radio's keydown, after Enter's default is prevented (TaskForm's agent picker closes on Enter). */
  onKeyDown?: KeyboardEventHandler<HTMLInputElement>;
  /** Lands on the checked radio, or the first enabled one when nothing (or a disabled option) is checked (focus-the-first-invalid). */
  ref?: Ref<HTMLInputElement>;
}

const LIST = 'ax-flex ax-min-w-none ax-flex-col ax-gap-sm';
const SEGMENTS = 'ax-flex ax-min-w-none ax-flex-wrap ax-gap-xs';
// The label wraps its radio: a click anywhere on the option picks it. Relative, so the visually hidden radio stays
// inside the option (no scroll jump on focus).
const SEGMENT_LABEL = 'ax-group ax-relative ax-flex ax-min-w-none ax-max-w-full';
// The look follows the radio's own state (peer-*), so it never drifts from it. It is ToggleGroup's: off is plain words,
// checked a fill and medium weight, focus the ring, disabled dims. High contrast drops fills, so there the checked
// option has a border, as ToggleGroup's does, and the others hide theirs.
const SEGMENT =
  'ax-box-border ax-flex ax-min-w-none ax-items-center ax-gap-sm ax-rounded-md ax-border ax-border-solid ax-border-transparent ' +
  'ax-bg-transparent ax-px-md ax-py-xs ax-min-h-touch md:ax-min-h-control-sm ax-cursor-pointer ax-font-sans ax-text-body ax-text-fg ' +
  'ax-transition-colors ax-duration-fast hover:ax-bg-fill ' +
  'peer-checked:ax-bg-fill-hover peer-checked:ax-text-body-strong ' +
  'forced-colors:ax-border-system-canvas forced-colors:peer-checked:ax-border-2 forced-colors:peer-checked:ax-border-system-text ' +
  'peer-focus-visible:ax-outline peer-focus-visible:ax-outline-2 peer-focus-visible:ax-outline-offset-2 peer-focus-visible:ax-outline-line-ring ' +
  'peer-disabled:ax-cursor-not-allowed peer-disabled:ax-opacity-50';
const SEGMENT_TEXT = 'ax-flex ax-min-w-none ax-flex-col';
// Muted words are too faint on a fill, so an option's description is muted only while its option has none.
const SEGMENT_DESCRIPTION = { on: 'ax-text-caption ax-text-fg', off: 'ax-text-caption ax-text-fg-muted group-hover:ax-text-fg' } as const;
const GLYPH = 'ax-h-lg ax-w-lg ax-shrink-0';

/**
 * A named group of native radios in a `fieldset role="radiogroup"`: one tab stop, arrow keys move and pick (the
 * browser's own radio group), Enter never submits the form. `segmented` is the same radios, drawn as a row of options.
 */
export function RadioGroup<V extends string>({
  label,
  hideLabel,
  description,
  error,
  invalid,
  'aria-describedby': describedBy,
  value,
  onChange,
  options,
  appearance = 'list',
  disabled,
  required,
  name,
  onKeyDown,
  ref,
}: RadioGroupProps<V>) {
  const auto = useId();
  const group = name ?? auto;
  const checkedIndex = options.findIndex((o) => o.value === value);
  // Focus-the-first-invalid: the checked radio, else (nothing checked, or the checked one is disabled) the first one
  // that can take focus.
  const refIndex =
    checkedIndex >= 0 && !options[checkedIndex]?.disabled ? checkedIndex : Math.max(0, options.findIndex((o) => !o.disabled));
  const keyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    preventEnter(e);
    onKeyDown?.(e);
  };
  const radio = (o: RadioOption<V>, i: number) => ({
    type: 'radio' as const,
    name: group,
    value: o.value,
    checked: i === checkedIndex,
    onChange: () => onChange(o.value),
    onKeyDown: keyDown,
    disabled: o.disabled,
    required,
    ref: i === refIndex ? ref : undefined,
  });
  return (
    <FieldsetFrame
      role="radiogroup"
      legend={label}
      hideLegend={hideLabel}
      description={description}
      error={error}
      invalid={invalid}
      aria-describedby={describedBy}
      required={required}
      disabled={disabled}
    >
      {appearance === 'segmented' ? (
        <div className={SEGMENTS}>
          {options.map((o, i) => {
            const Icon = o.icon;
            const labelId = `${auto}-${i}-label`;
            const descriptionId = `${auto}-${i}-description`;
            return (
              <label key={o.value} className={SEGMENT_LABEL}>
                {/* Named by its label text alone: the description describes it, it isn't part of its name. */}
                <input
                  {...radio(o, i)}
                  aria-labelledby={labelId}
                  aria-describedby={o.description ? descriptionId : undefined}
                  className="ax-peer ax-sr-only"
                />
                <span className={SEGMENT}>
                  {Icon ? <Icon aria-hidden="true" className={GLYPH} /> : null}
                  <span className={SEGMENT_TEXT}>
                    <bdi id={labelId} className={TEXT}>
                      {o.label}
                    </bdi>
                    {o.description ? (
                      <span id={descriptionId} className={SEGMENT_DESCRIPTION[i === checkedIndex ? 'on' : 'off']}>
                        <bdi className={TEXT}>{o.description}</bdi>
                      </span>
                    ) : null}
                  </span>
                </span>
              </label>
            );
          })}
        </div>
      ) : (
        <div className={LIST}>
          {options.map((o, i) => (
            <FieldFrame key={o.value} layout="inline" label={o.label} description={o.description}>
              {(a11y) => <input {...a11y} {...radio(o, i)} className={RADIO} />}
            </FieldFrame>
          ))}
        </div>
      )}
    </FieldsetFrame>
  );
}
