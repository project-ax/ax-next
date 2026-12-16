import { useState } from 'react';
import { Activity, Brain, Folder, Shapes } from 'lucide-react';
import type { GrantRow, GrantRef } from '@/lib/workspace-api';

/**
 * What the side panel can show, each behind one of the chat header's icon
 * toggles. Order here is the order of the icons.
 */
export const RAIL_PANELS = {
  memory: { label: 'Memory', Icon: Brain },
  files: { label: 'Files', Icon: Folder },
  activity: { label: 'Activity', Icon: Activity },
  artifacts: { label: 'Artifacts', Icon: Shapes },
} as const;
export type RailPanel = keyof typeof RAIL_PANELS;
export const RAIL_PANEL_IDS = Object.keys(RAIL_PANELS) as RailPanel[];

export function isRailPanel(value: unknown): value is RailPanel {
  return typeof value === 'string' && (RAIL_PANEL_IDS as string[]).includes(value);
}

/**
 * The revoke state for a connector list: which rows are mid-revoke, and the
 * one sentence saying how the last one went.
 *
 * Owned by the PANEL that draws the list, never by a row — a successful
 * revoke removes the row, and a row-owned notice would unmount with it
 * (TASK-406). Used by the settings page's Connectors section.
 */
export function useGrantRevoke(
  revoke: (ref: GrantRef) => Promise<'revoked' | 'already-gone' | 'failed'>,
) {
  const [revoking, setRevoking] = useState<ReadonlySet<string>>(new Set());
  const [notice, setNotice] = useState<string | null>(null);
  async function onRevoke(row: GrantRow) {
    setNotice(null);
    setRevoking((prev) => new Set(prev).add(row.source));
    const outcome = await revoke(row.ref);
    setRevoking((prev) => {
      const next = new Set(prev);
      next.delete(row.source);
      return next;
    });
    if (outcome === 'revoked')
      setNotice(
        'Revoked. Anything already running may still have it until it finishes.',
      );
    if (outcome === 'already-gone') setNotice('That one was already gone.');
    if (outcome === 'failed')
      setNotice("We couldn't take that back just now. Nothing changed.");
  }
  return { revoking, notice, onRevoke };
}
