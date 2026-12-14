/**
 * ConnectorsTab — the Admin › Connectors surface: the connector
 * DEFINITIONS (what a service is and how we reach it), one list.
 *
 * Signing in and adding keys are NOT here. A person connects a service where
 * they use it — an agent's Connectors tab in the side rail (Sign in / Add
 * key) — so there is no Connect / Update key here, and no Ready / Needs a key
 * status that would only be true for whoever happens to be looking. A shared
 * (workspace) key is part of the definition and is set in its editor. Nor is
 * there a Test button: the rail checks a connector's health where it's used.
 *
 * Each row is the service's name, what it needs (a key each agent adds, or
 * one shared key) and, when the server allows it, Edit and Delete — nothing
 * else.
 *
 * AUTHORING (slice 2a): only admins define connectors, so this tab is mounted
 * only for an admin (AdminShell gates it; the server gates every write), and
 * every read and write goes through `/admin/connectors`. Any admin may edit or
 * delete a connector; the server says so per row (`canEdit`). The site
 * lists that used to sit at the bottom moved to Settings › Sites.
 *
 * AWAITING APPROVAL (slice 2c): an agent that needs a connector nobody has
 * defined files a request, and every admin sees every person's requests here.
 * Approval is creation — "Set it up" opens the normal create editor prefilled
 * from the request, and the server clears the request when the
 * connector is created. "Dismiss" clears it without creating anything.
 *
 * FIND IN DIRECTORY (TASK-1101): "Find in directory" swaps this list for the
 * directory subview (`ConnectorDirectory`), which searches the host's copy of
 * the public MCP registry. Since S6b-3c the directory has its own address
 * (`…/connectors/directory`): the view comes from the route, Find in directory
 * pushes it, and the directory's Back pushes the list's. Its "Set it up"
 * opens the same create editor as a request does, prefilled from the
 * listing; nothing is saved until the admin
 * presses Add. The editor opens OVER the subview, so Cancel returns to the
 * search as it was. The button hides when the directory is turned off. Listing
 * text is written by strangers: it renders as text only. Full connector
 * records are read only while the subview is open, so the list view still
 * reads none.
 *
 * NEW CONNECTOR (TASK-1239): "New connector" (here, and the directory's
 * by-hand buttons) first asks what kind (`NewConnectorChooser`). An MCP
 * server opens the remote-server form. Services, an API or a command-line
 * tool open the general editor blank, the only editor with the compose
 * paste. The editor opens once the chooser has closed, so it hands focus
 * back to the button that started it. "Set it up" skips the question: a
 * request or a listing already says what it is.
 *
 * Untrusted text (connector name / description, and everything in a request,
 * which an agent wrote) renders through React text nodes (auto-escaped) —
 * never raw HTML. shadcn primitives + semantic tokens
 * only (invariant #6).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { MoreHorizontal } from 'lucide-react';
import { AsyncState, Button as AxButton, ConfirmAction, EmptyState, IconButton, List, ListPage, ListRow, Menu, MenuItem, Notice, Section, Stack, Text, Timestamp } from '@project-ax/ui';
import { focusAfterRemoval } from '@/lib/focus-after-removal';
import {
  listConnectors,
  deleteConnector,
  isConnectorGone,
  CONNECTOR_GONE_MESSAGE,
  listAuthoredProposals,
  dismissAuthoredProposal,
  prefillFromProposal,
  proposalReach,
  type AuthoredProposal,
  type ConnectorPrefill,
  type ConnectorSummary,
  type ConnectorWriteBase,
} from '@/lib/connectors';
import { searchDirectory, prefillFromDirectoryEntry } from '@/lib/connector-directory';
import { logRequestFailure } from '@/lib/http';
import { currentPath, pushPath } from '@/lib/app-history';
import { settingsRoutePath } from '@/lib/settings-route';
import { ConnectorEditDialog, type NewConnectorKind } from './ConnectorEditDialog';
import { NewConnectorChooser } from './NewConnectorChooser';
import { ConnectorDirectory } from './ConnectorDirectory';
import { RoleCard } from '@/components/admin/RoleCard';
import { useAdminPage } from '@/components/admin/admin-page';
import { Button } from '@/components/ui/button';

/**
 * Mechanism-free "what it needs" caption — keyMode only, no transport vocab.
 * The stored value is still `'personal'` (not renamed, slice 2a ruling); a
 * per-person key is added per agent, so that is what the words say. The shared
 * wording matches the editor's own choice ("One shared key for everyone").
 */
function needsCaption(keyMode: ConnectorSummary['keyMode']): string {
  return keyMode === 'workspace'
    ? 'One shared key for everyone'
    : 'Each agent adds its own key';
}

/**
 * One shelf row per requested connector id. Several people may ask for the
 * same one; the row shows (and "Set it up" starts from) the newest request,
 * and its caption says whose that is. Dismiss clears them all (the server
 * clears every request with that id).
 */
interface RequestGroup {
  connectorId: string;
  newest: AuthoredProposal;
  /** Who asked, de-duplicated, in list order. */
  people: string[];
}

function groupRequests(requests: readonly AuthoredProposal[]): RequestGroup[] {
  const groups = new Map<string, RequestGroup>();
  for (const r of requests) {
    const g = groups.get(r.connectorId);
    if (!g) {
      groups.set(r.connectorId, {
        connectorId: r.connectorId,
        newest: r,
        people: [r.proposedBy.label],
      });
      continue;
    }
    if (r.updatedAt > g.newest.updatedAt) g.newest = r;
    if (!g.people.includes(r.proposedBy.label)) g.people.push(r.proposedBy.label);
  }
  return [...groups.values()];
}

/** "Alice", "Alice and Bob", "Alice, Bob and Carol". */
function namesList(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * Who asked. With one person, plainly that. With several, the row shows the
 * NEWEST request (its name, reach and prefill), so the caption says whose
 * request that is and that the others asked too, rather than crediting one
 * person's wording to everyone.
 */
function askedByCaption(g: RequestGroup): string {
  const shown = g.newest.proposedBy.label;
  const others = g.people.filter((p) => p !== shown);
  if (others.length === 0) return `Asked for by ${shown} for one of their agents`;
  return `Showing ${shown}’s request. ${namesList(others)} also asked for this.`;
}

/** Every read and write here is the admin bundle (slice 2a). */
const base: ConnectorWriteBase = '/admin/connectors';

const LIST_PATH = settingsRoutePath({ kind: 'settings', tab: 'connectors' });
const DIRECTORY_PATH = settingsRoutePath({ kind: 'connector-directory' });

/** `view`: the list, or the directory subview that replaces it — read from the address (`AdminShell`). */
export function ConnectorsTab({ view }: { view: 'list' | 'directory' }) {
  const page = useAdminPage('connectors');
  // The page's primary action: where focus parks after a removal.
  const newRef = useRef<HTMLButtonElement>(null);
  const [connectors, setConnectors] = useState<ConnectorSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Authoring: the connector being created/edited (null = closed).
  const [editing, setEditing] = useState<ConnectorSummary | 'new' | null>(null);
  // "Set it up": the request the create editor starts from (null = blank).
  const [prefill, setPrefill] = useState<ConnectorPrefill | null>(null);
  // "New connector" asks what kind first (TASK-1239): the chooser is open.
  const [choosing, setChoosing] = useState(false);
  // What the chooser picked: the blank editor a new connector opens.
  const [newKind, setNewKind] = useState<NewConnectorKind>('remote');
  // Whether to offer "Find in directory": null until the first answer, then
  // the directory's own `enabled`. A failed check offers it anyway; the
  // subview says plainly if it can't load.
  const [directoryOffered, setDirectoryOffered] = useState<boolean | null>(null);
  // Authoring: the connector awaiting delete confirmation (null = none).
  const [pendingDelete, setPendingDelete] = useState<ConnectorSummary | null>(
    null,
  );

  // Awaiting approval: every person's open connector requests, and the one
  // awaiting dismiss confirmation (null = dialog closed).
  const [requests, setRequests] = useState<AuthoredProposal[]>([]);
  const [dismissing, setDismissing] = useState<RequestGroup | null>(null);
  // The requests didn't load. A preset without the connectors plugin is not a
  // failure (the lib answers an empty list for its 404); anything else is, and
  // saying so beats an empty shelf that looks like "nobody asked".
  const [requestsFailed, setRequestsFailed] = useState(false);
  const [retryingRequests, setRetryingRequests] = useState(false);

  /** Reload the requests. A failure never blocks the tab: it shows a Notice
   *  with Try again where the shelf would be. */
  const refreshRequests = useCallback(() => {
    return listAuthoredProposals()
      .then((drafts) => {
        setRequests(drafts);
        setRequestsFailed(false);
      })
      .catch(() => {
        setRequests([]);
        setRequestsFailed(true);
      });
  }, []);

  /** Reload the connector list (after a curation write). */
  const refreshConnectors = useCallback(() => {
    setError(null);
    return listConnectors(base)
      .then((list) => setConnectors(list))
      .catch((e: unknown) => {
        setError(e instanceof Error ? e.message : String(e));
        setConnectors([]);
      });
  }, []);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    listConnectors(base)
      .then((list) => {
        if (!cancelled) setConnectors(list);
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : String(e));
          setConnectors([]);
        }
      });
    listAuthoredProposals()
      .then((drafts) => {
        if (!cancelled) setRequests(drafts);
      })
      .catch(() => {
        if (!cancelled) setRequestsFailed(true);
      });
    searchDirectory('')
      .then((page) => {
        if (!cancelled) setDirectoryOffered(page.enabled);
      })
      .catch((e: unknown) => {
        // Fail open: offer the button, and let the subview say what's wrong.
        if (cancelled) return;
        logRequestFailure(e, 'connector-directory');
        setDirectoryOffered(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // --- admin curation actions ----------------------------------------------

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    try {
      await deleteConnector(pendingDelete.id, base);
    } catch (e: unknown) {
      if (!isConnectorGone(e)) throw e;
      // Another admin got there first: drop it from the list, then say so
      // (the reload clears any earlier error, so it goes first). The dialog closes.
      await refreshConnectors();
      setError(CONNECTOR_GONE_MESSAGE);
      focusAfterRemoval(() => newRef.current);
      return;
    }
    await refreshConnectors();
    // The row that opened this is gone; park focus on the tab's primary action.
    focusAfterRemoval(() => newRef.current);
  };
  const confirmDismiss = async () => {
    if (!dismissing) return;
    await dismissAuthoredProposal(dismissing.connectorId);
    void refreshRequests();
    focusAfterRemoval(() => newRef.current);
  };

  const list = connectors ?? [];
  const groups = groupRequests(requests);

  /** One connector row: name, what it needs, and Edit / Delete when allowed. */
  const renderTile = (c: ConnectorSummary) => {
    // The server decides per row (any admin may edit a shared connector). A
    // row without the flag is the admin's to edit, as it always was here.
    const canEdit = c.canEdit ?? true;
    return (
      <ListRow
        key={c.id}
        title={c.name}
        meta={needsCaption(c.keyMode)}
        {...(canEdit ? {
          trailing: (
            <Menu trigger={<IconButton icon={MoreHorizontal} label={`Actions for ${c.name}`} intent="quiet" />}>
              <MenuItem onSelect={() => setEditing(c)}>Edit</MenuItem>
              <MenuItem tone="danger" onSelect={() => setPendingDelete(c)}>Delete</MenuItem>
            </Menu>
          ),
        } : {})}
      />
    );
  };

  // The page's actions belong to the list; the directory is a screen in place of it, under the same title.
  const listView = view === 'list';
  return (
    <ListPage
      {...page}
      actions={listView && directoryOffered ? (
        <AxButton intent="secondary" onClick={() => pushPath(DIRECTORY_PATH, { returnTo: currentPath() })}>
          Find in directory
        </AxButton>
      ) : undefined}
      primaryAction={listView ? (
        <AxButton intent="primary" ref={newRef} onClick={() => setChoosing(true)}>New connector</AxButton>
      ) : undefined}
    >
      {view === 'directory' ? (
        <ConnectorDirectory
          connectors={connectors ?? []}
          onBack={() => pushPath(LIST_PATH)}
          onSetUp={(entry) => {
            setPrefill(prefillFromDirectoryEntry(entry));
            setEditing('new');
          }}
          onNewConnector={() => setChoosing(true)}
        />
      ) : (
        <>
          {error && (
            <Notice
              tone="danger"
              {...(error === CONNECTOR_GONE_MESSAGE
                ? {}
                : { action: { label: 'Try again', onClick: () => void refreshConnectors() } })}
            >
              {error}
            </Notice>
          )}

          {connectors === null && !error && (
            <AsyncState status="loading" skeleton="rows" loadingLabel="Loading connectors" />
          )}

          {connectors !== null && list.length === 0 && !error && (
            <EmptyState
              title="No connectors yet"
              description="Add one to make it available to the workspace."
            />
          )}

          {requestsFailed && (
            <Notice
              tone="danger"
              action={{
                label: 'Try again',
                busy: retryingRequests,
                onClick: () => {
                  setRetryingRequests(true);
                  void refreshRequests().finally(() => setRetryingRequests(false));
                },
              }}
            >
              Couldn’t load requests waiting for approval.
            </Notice>
          )}

          {/* Awaiting approval — every person's connector requests. Rendered only
              when there is at least one. */}
          {groups.length > 0 && (
            <Section title={`Awaiting approval (${groups.length})`}>
              {groups.map((g) => {
                const r = g.newest;
                const reach = proposalReach(r.proposal);
                return (
                  <div
                    key={g.connectorId}
                    data-testid={`connector-request-${g.connectorId}`}
                  >
                    <RoleCard
                      pill="request"
                      title={r.name}
                      caption={askedByCaption(g)}
                    >
                      <Stack gap="md">
                        {/* Requests from before an upgrade surface too, so the
                            age helps an admin spot (and Dismiss) a stale one. */}
                        <Text role="meta">
                          Requested <Timestamp value={r.updatedAt} />
                        </Text>
                        {reach.length > 0 && (
                          <p className="break-words text-sm text-muted-foreground">
                            {`Would reach ${reach.join(', ')}`}
                          </p>
                        )}
                        <div className="flex flex-wrap items-center justify-end gap-2">
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setDismissing(g)}
                          >
                            Dismiss
                          </Button>
                          <Button
                            size="sm"
                            onClick={() => {
                              setPrefill(prefillFromProposal(r));
                              setEditing('new');
                            }}
                          >
                            Set it up
                          </Button>
                        </div>
                      </Stack>
                    </RoleCard>
                  </div>
                );
              })}
            </Section>
          )}

          {connectors !== null && list.length > 0 && (
            <Stack gap="sm">
              <Text role="meta">People sign in from each agent’s Connectors tab.</Text>
              <List label="Connectors">
                {list.map((c) => renderTile(c))}
              </List>
            </Stack>
          )}
        </>
      )}

      {/* "New connector" asks what kind first (TASK-1239). The chooser hands
          over only once it has closed; see NewConnectorChooser. */}
      {choosing && (
        <NewConnectorChooser
          onCancel={() => setChoosing(false)}
          onChosen={(kind) => {
            setChoosing(false);
            setPrefill(null);
            setNewKind(kind);
            setEditing('new');
          }}
        />
      )}

      {/* Admin curation: create / edit the connector definition. "Set it up"
          is the same create, started from a request; the server clears the
          request when it's created, so both lists refresh. */}
      {editing !== null && (
        <ConnectorEditDialog
          target={editing}
          {...(editing === 'new' && prefill ? { prefill } : {})}
          {...(editing === 'new' && !prefill ? { kind: newKind } : {})}
          open
          onOpenChange={(o) => {
            if (!o) setEditing(null);
          }}
          onSaved={() => {
            setEditing(null);
            // A connector added from the directory lands on the list, as it did before the directory had an address.
            if (view === 'directory') pushPath(LIST_PATH);
            void refreshConnectors();
            void refreshRequests();
          }}
        />
      )}

      {/* Admin curation: delete confirmation. */}
      <ConfirmAction
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDelete(null);
        }}
        title="Delete connector?"
        description={`Delete ${pendingDelete?.name ?? ''}? This cannot be undone. Agents that rely on it will lose access.`}
        confirmLabel="Delete"
        errorMessage={(e) => (e instanceof Error ? e.message : String(e))}
        onConfirm={confirmDelete}
      />

      {/* Dismiss a request: nothing is created, and the person isn't told.
          Their agent can ask again if it still needs it. */}
      <ConfirmAction
        open={dismissing !== null}
        onOpenChange={(open) => {
          if (!open) setDismissing(null);
        }}
        title="Dismiss this request?"
        description={
          dismissing?.people.length === 1
            ? 'The person who asked won’t be notified.'
            : 'The people who asked won’t be notified.'
        }
        confirmLabel="Dismiss"
        errorMessage={(e) => (e instanceof Error ? e.message : String(e))}
        onConfirm={confirmDismiss}
      />
    </ListPage>
  );
}
