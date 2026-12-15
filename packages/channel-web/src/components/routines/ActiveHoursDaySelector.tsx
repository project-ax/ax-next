import { ACTIVE_HOURS_DAYS, type ActiveHoursDay } from '@ax/routines-contract';
import { ToggleGroup } from '@project-ax/ui';
import { ACTIVE_DAY_NAMES } from '@/lib/task-schedule';

const DAY_ITEMS = ACTIVE_HOURS_DAYS.map(day => ({ value: day, label: ACTIVE_DAY_NAMES[day] }));

/**
 * Undefined means every day visually; only a person changing selection writes days. The group is always named
 * "Active days": inside a Fieldset whose legend says the same, that is a harmless repeat. The caller's error reaches it
 * through `invalid` and `describedBy`.
 */
export function ActiveHoursDaySelector({ value, onChange, disabled, invalid, describedBy }: {
  value: ActiveHoursDay[] | undefined;
  onChange: (days: ActiveHoursDay[]) => void;
  disabled?: boolean;
  invalid?: boolean;
  describedBy?: string;
}) {
  // The package reports the pressed days in `items` order, which is calendar order.
  return <ToggleGroup type="multiple" size="sm" label="Active days" items={DAY_ITEMS}
    value={value ?? ACTIVE_HOURS_DAYS} disabled={Boolean(disabled)} invalid={Boolean(invalid)} aria-describedby={describedBy}
    onChange={onChange} />;
}
