import { useState } from 'react';
import { Activity, Brain, Folder, Shapes } from 'lucide-react';
import { cn } from '@/lib/utils';
import { CompactSurfaceContext } from '@/lib/use-compact';
import type { GrantRow, GrantRef } from '@/lib/workspace-api';
import { Heading, Inline, Text } from '@project-ax/ui';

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

interface Props {
  panel: RailPanel;
  /** A muted aside next to the heading — e.g. "3 files". */
  meta?: string | null;
  /** No heading row: the content draws its own header (an open artifact's name and actions). */
  bare?: boolean;
  children: React.ReactNode;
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

/**
 * One panel body, for the desktop column (the page's aside) and the
 * phone/tablet sheet. It has no tabs and no collapse control of its own: the
 * chat header's icons open it, switch it, and (pressed again) close it, so
 * there is one place that answers "how do I get this back".
 *
 * The body scrolls itself: the panel is a bounded column, which a `Section`'s
 * flow layout can't hold, so the title is a package `Heading` (its level from
 * where the panel is placed).
 */
export function AgentRailContent({ panel, meta, bare = false, children }: Props) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {!bare && (
        <div className="flex h-14 shrink-0 items-center px-4 pr-14 lg:pr-4">
          <Inline>
            <Heading>{RAIL_PANELS[panel].label}</Heading>
            {meta && <Text role="meta" inline>{meta}</Text>}
          </Inline>
        </div>
      )}
      <CompactSurfaceContext.Provider value={true}>
        <div className={cn('min-h-0 flex-1 overflow-y-auto px-3 pb-5', bare && 'pt-2')}>{children}</div>
      </CompactSurfaceContext.Provider>
    </div>
  );
}
