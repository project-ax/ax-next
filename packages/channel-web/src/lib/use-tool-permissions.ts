/**
 * State for the connector editor's "Tool permissions" section (TASK-737).
 *
 * The editor owns this hook so its Save can PUT the changed rows after the
 * connector PATCH succeeds; the section component just renders it. Edits are
 * kept apart from the loaded data so a "Check again" reload doesn't wipe what
 * the person already picked.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ConnectorWriteBase } from './connectors';
import {
  changedRows,
  getToolPermissions,
  initialVerdicts,
  savedVerdicts,
  ToolPermissionsError,
  type ToolPermissions,
  type ToolVerdict,
  type VerdictChange,
} from './connector-tool-permissions';

export type ToolPermissionsLoad =
  /** Nothing to show: a new connector, or one this person can't edit (403). */
  | { kind: 'hidden' }
  | { kind: 'loading' }
  | { kind: 'error' }
  | { kind: 'ready'; data: ToolPermissions };

export interface ToolPermissionsState {
  load: ToolPermissionsLoad;
  verdicts: ReadonlyMap<string, ToolVerdict>;
  setVerdict: (toolKey: string, verdict: ToolVerdict) => void;
  /** Reload; `refresh` asks the server to check the connector again. */
  reload: (refresh?: boolean) => void;
  /** Rows to PUT on Save — empty unless the section has loaded. */
  changes: VerdictChange[];
  /** Tools still showing the untouched prefill: no saved default, and the
   *  person hasn't picked a choice for them. Save writes these too, so the
   *  section marks them "Suggested" until then (TASK-764). */
  suggested: ReadonlySet<string>;
  /** The person has picked a verdict, on a row this load shows, other than the one it showed: their own unsaved edit.
   *  Pending suggestions are not (they are `changes` all the same). */
  edited: boolean;
  /** Drops the person's edits: every row shows its saved default or its suggestion again. */
  resetEdits: () => void;
}

export function useToolPermissions(
  connectorId: string | undefined,
  base: ConnectorWriteBase,
): ToolPermissionsState {
  const [load, setLoad] = useState<ToolPermissionsLoad>(
    connectorId ? { kind: 'loading' } : { kind: 'hidden' },
  );
  const [edits, setEdits] = useState<ReadonlyMap<string, ToolVerdict>>(new Map());
  const [request, setRequest] = useState({ n: 0, refresh: false });

  useEffect(() => {
    if (!connectorId) {
      setLoad({ kind: 'hidden' });
      return;
    }
    let stale = false;
    setLoad({ kind: 'loading' });
    void getToolPermissions(connectorId, base, { refresh: request.refresh }).then(
      (data) => {
        if (!stale) setLoad({ kind: 'ready', data });
      },
      (err: unknown) => {
        if (stale) return;
        setLoad(
          err instanceof ToolPermissionsError && err.status === 403
            ? { kind: 'hidden' }
            : { kind: 'error' },
        );
      },
    );
    return () => {
      stale = true;
    };
  }, [connectorId, base, request]);

  const data = load.kind === 'ready' ? load.data : null;
  // What each row shows without the person's edits: its saved default, else its suggestion.
  const shown = useMemo(() => new Map(data ? initialVerdicts(data) : []), [data]);
  const verdicts = useMemo(() => {
    const out = new Map(shown);
    // An edit only applies to a row the current load still shows.
    for (const [k, v] of edits) if (out.has(k)) out.set(k, v);
    return out;
  }, [shown, edits]);
  const changes = useMemo(
    () => (data ? changedRows(savedVerdicts(data), verdicts) : []),
    [data, verdicts],
  );
  const suggested = useMemo(() => {
    if (!data) return new Set<string>();
    const saved = new Set(data.defaults.map((d) => d.toolKey));
    return new Set(
      data.tools
        .map((t) => t.toolKey)
        .filter((k) => !saved.has(k) && !edits.has(k)),
    );
  }, [data, edits]);
  const edited = useMemo(() => {
    for (const [k, v] of edits) if (shown.has(k) && shown.get(k) !== v) return true;
    return false;
  }, [shown, edits]);
  const setVerdict = useCallback((toolKey: string, verdict: ToolVerdict) => {
    setEdits((current) => new Map(current).set(toolKey, verdict));
  }, []);
  const reload = useCallback((refresh = false) => {
    setRequest((r) => ({ n: r.n + 1, refresh }));
  }, []);
  const resetEdits = useCallback(() => setEdits(new Map()), []);

  return { load, verdicts, setVerdict, reload, changes, suggested, edited, resetEdits };
}
