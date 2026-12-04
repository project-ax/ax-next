import * as RadixTabs from '@radix-ui/react-tabs';
import { useId } from 'react';
import type { ReactNode } from 'react';

export interface TabsProps<V extends string> {
  /** Names the tab list. */
  label: string;
  value: V;
  /** Gets only the value of a tab this Tabs rendered. */
  onChange: (value: V) => void;
  /** Every panel stays mounted (inactive ones are `hidden`), so state inside a panel survives a visit elsewhere. */
  tabs: readonly { value: V; label: string; panel: ReactNode }[];
  /** One control beside the tab list (SkillsAppStore's agent picker). */
  action?: ReactNode;
}

const ROOT = 'ax-flex ax-min-w-none ax-flex-col ax-gap-md';
// The tab row wraps: the action drops below the tabs on a phone rather than scrolling the page sideways.
const HEADER =
  'ax-flex ax-min-w-none ax-flex-wrap ax-items-end ax-justify-between ax-gap-sm ' +
  'ax-border-0 ax-border-b ax-border-solid ax-border-line-border';
// Roving focus parks focus on the list for a moment on the way to the selected tab; the class hides that, in place of
// the inline outline Radix would write.
const LIST = 'ax-flex ax-min-w-none ax-flex-1 ax-flex-wrap ax-gap-xs focus:ax-outline-none';
// The one selected style, keyed off aria-selected so the look never drifts from the state.
const TAB =
  'ax-relative ax-box-border ax-inline-flex ax-min-w-none ax-max-w-full ax-items-center ax-min-h-touch md:ax-min-h-control-sm ' +
  'ax-cursor-pointer ax-rounded-none ax-border-0 ax-border-b-2 ax-border-solid ax-border-transparent ax-bg-transparent ax-px-sm ax-py-xs ' +
  'ax-text-left ax-font-sans ax-text-body ax-text-fg-muted ax-transition-colors ax-duration-fast hover:ax-text-fg ' +
  'aria-selected:ax-border-action aria-selected:ax-text-fg ' +
  'focus-visible:ax-outline focus-visible:ax-outline-2 focus-visible:ax-outline-offset-2 focus-visible:ax-outline-line-ring';
// Every package-rendered string: isolated (bdi) and allowed to wrap.
const TEXT = 'ax-block ax-min-w-none ax-break-words';
const ACTION = 'ax-flex ax-shrink-0 ax-items-center ax-pb-xs';
// No display class: one would override the `hidden` attribute.
const PANEL =
  'ax-min-w-none ax-rounded-sm ' +
  'focus-visible:ax-outline focus-visible:ax-outline-2 focus-visible:ax-outline-offset-2 focus-visible:ax-outline-line-ring';

// Radix's List (its roving focus group) always writes style="outline:none". An explicit undefined outline overrides
// it, so neither the server HTML nor the DOM carries a style attribute; LIST's focus:ax-outline-none does the job.
const NO_INLINE_OUTLINE = { outline: undefined };

export function Tabs<V extends string>({ label, value, onChange, tabs, action }: TabsProps<V>) {
  const base = useId();
  const tabId = (i: number) => `${base}-tab-${i}`;
  const panelId = (i: number) => `${base}-panel-${i}`;
  // Only a rendered tab's value reaches the caller, typed as that tab's.
  const pick = (next: string) => {
    const tab = tabs.find((t) => t.value === next);
    if (tab) onChange(tab.value);
  };
  const hasAction = action !== undefined && action !== null && action !== false;
  return (
    <RadixTabs.Root value={value} onValueChange={pick} activationMode="automatic" className={ROOT}>
      <div className={HEADER}>
        <RadixTabs.List aria-label={label} className={LIST} style={NO_INLINE_OUTLINE}>
          {tabs.map((t, i) => (
            // Radix spreads these over its own value-derived ids.
            <RadixTabs.Trigger key={t.value} value={t.value} id={tabId(i)} aria-controls={panelId(i)} className={TAB}>
              <bdi className={TEXT}>{t.label}</bdi>
            </RadixTabs.Trigger>
          ))}
        </RadixTabs.List>
        {hasAction ? <div className={ACTION}>{action}</div> : null}
      </div>
      {/* The package's own panels: Radix's TabsContent always writes a style, and unmounts inactive panels. */}
      {tabs.map((t, i) => (
        <div
          key={t.value}
          role="tabpanel"
          id={panelId(i)}
          aria-labelledby={tabId(i)}
          tabIndex={0}
          hidden={t.value !== value}
          className={PANEL}
        >
          {t.panel}
        </div>
      ))}
    </RadixTabs.Root>
  );
}
