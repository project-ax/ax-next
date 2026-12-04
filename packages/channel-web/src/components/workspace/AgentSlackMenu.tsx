/**
 * The one ⋯ menu on an agent's Slack card (TASK-1187): the card's own
 * (Rename, Change picture, Remove from Slack, Cancel request).
 *
 * Two things here are load-bearing:
 * - It is not modal (Menu never is). An item's dialog can re-read the status and
 *   unmount this trigger, and a modal menu then leaves the page unclickable
 *   (production, 2026-10-19).
 * - Menu runs an item only after it has closed, with focus back on the ⋯, so
 *   a dialog it opens returns focus here on Cancel.
 */
import { MoreHorizontal } from 'lucide-react';
import { IconButton, Menu, MenuGroup, MenuItem } from '@project-ax/ui';

export interface AgentSlackMenuItem {
  label: string;
  onSelect: () => void;
  destructive?: boolean;
}

export function AgentSlackMenu({
  label,
  items,
  disabled = false,
}: {
  label: string;
  items: readonly AgentSlackMenuItem[];
  disabled?: boolean;
}) {
  // Nothing to offer: no ⋯ that opens onto an empty menu (items are hidden, never drawn disabled).
  if (items.length === 0) return null;
  const plain = items.filter((i) => i.destructive !== true);
  const takeAway = items.filter((i) => i.destructive === true);
  return (
    <Menu trigger={<IconButton icon={MoreHorizontal} label={label} intent="quiet" disabled={disabled} />}>
      {plain.length > 0 && (
        <MenuGroup>
          {plain.map((i) => (
            <MenuItem key={i.label} onSelect={i.onSelect}>
              {i.label}
            </MenuItem>
          ))}
        </MenuGroup>
      )}
      {takeAway.length > 0 && (
        <MenuGroup>
          {takeAway.map((i) => (
            <MenuItem key={i.label} tone="danger" onSelect={i.onSelect}>
              {i.label}
            </MenuItem>
          ))}
        </MenuGroup>
      )}
    </Menu>
  );
}
