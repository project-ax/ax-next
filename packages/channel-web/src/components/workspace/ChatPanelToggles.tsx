import { ToggleGroup } from '@project-ax/ui';
import { RAIL_PANELS, type RailPanel } from './AgentRail';

interface Props {
  /** The panels this chat can open — Memory is absent without facts memory. */
  panels: readonly RailPanel[];
  /** The open panel, `null` when the side panel is hidden. */
  value: RailPanel | null;
  onValueChange: (next: RailPanel | null) => void;
  /** Accessible names that say more than the label (e.g. "Memory, 2 new"). */
  labels?: Partial<Record<RailPanel, string>>;
  /** Panels with something new behind them get a small dot. */
  dots?: Partial<Record<RailPanel, boolean>>;
}

/**
 * The chat header's icon toggles — one per side-panel view.
 *
 * A single-select toggle group is the whole interaction model: pressing an
 * icon opens its panel (or switches to it), and pressing the pressed one
 * again closes the panel. That is why the panel has no close button of its
 * own; the control that opened it is always the one that puts it away, and it
 * says which view is open with its pressed state.
 */
export function ChatPanelToggles({ panels, value, onValueChange, labels, dots }: Props) {
  return (
    <ToggleGroup
      type="single"
      size="sm"
      label="Side panel"
      items={panels.map((id) => {
        const { label, Icon } = RAIL_PANELS[id];
        // The name carries any news ("Memory, 2 new"); the dot is the eye's copy of it.
        return { value: id, label: labels?.[id] ?? label, icon: Icon, dot: Boolean(dots?.[id]) };
      })}
      value={value}
      onChange={onValueChange}
    />
  );
}
