/**
 * The connector editor pages (S6b-3c), inside Settings › Connectors. Each is an address of its own (see
 * `lib/settings-route.ts`), and this page decides which editor it opens, as the old `ConnectorEditDialog` router did:
 *
 *   - `…/connectors/new` is the remote MCP server form, blank; `…/connectors/new/general` is the general editor, blank
 *     (TASK-1239).
 *   - `…/connectors/<id>/edit` reads the connector in full, then opens the editor it needs: one with an MCP server
 *     goes to the remote form, anything else to the general editor. A failed read never falls back to saving a summary:
 *     it shows its error, with Try again.
 *   - `…/connectors/requests/<id>/set-up` reads the requests again (so a reload or a pasted link works), takes the
 *     newest request with that id, the way the list groups them, and opens the create editor prefilled from it. A
 *     request that is no longer waiting says so instead.
 *   - `…/connectors/directory/set-up` opens the create editor prefilled from the listing the directory handed over in
 *     memory (`lib/connector-setup-handoff`). After a reload there is none, and the page says so.
 *
 * A prefill picks the editor by what it carries: an MCP server opens the remote form, anything else the general editor,
 * and each editor gets only what it shows (`lib/connector-request-prefill`). Request and listing text is agent- or
 * stranger-written and stays text.
 *
 * Until S6b-3c Task 3 the remote form is still a dialog: it opens over a page of its own, and closing it leaves.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { AsyncState, Button, Inline, Notice, Stack } from '@project-ax/ui';
import {
  emptyCapabilities,
  getConnector,
  listAuthoredProposals,
  prefillFromProposal,
  type Connector,
  type ConnectorPrefill,
} from '@/lib/connectors';
import { prefillFromDirectoryEntry } from '@/lib/connector-directory';
import { prefillForGeneralForm, prefillForRemoteForm } from '@/lib/connector-request-prefill';
import { groupRequests } from '@/lib/connector-requests';
import { heldListing } from '@/lib/connector-setup-handoff';
import { currentPath, pushPath } from '@/lib/app-history';
import { settingsRoutePath, type SettingsRoute } from '@/lib/settings-route';
import { EditorPage, useEditorExit } from '@/components/editor/EditorPage';
import { GeneralConnectorForm } from './GeneralConnectorForm';
import { RemoteMcpConnectorForm } from './RemoteMcpConnectorForm';

export type ConnectorEditorRoute = Extract<
  SettingsRoute,
  { kind: 'connector-new' | 'connector-edit' | 'connector-request' | 'connector-listing' }
>;

export type NewConnectorKind = 'remote' | 'general';

/** What each connector editor is given. Each renders its own `EditorPage`. */
export interface ConnectorFormProps {
  /** A create. Explicit, because a general create from a request starts from a draft `connector`. */
  isNew: boolean;
  /** The loaded connector (an edit), or the draft a create starts from. */
  connector?: Connector | undefined;
  /** "Set it up": what the request or listing asked for, cut to what this editor shows. Agent- or stranger-written. */
  prefill?: ConnectorPrefill | undefined;
  /** Where back goes when the page was reached by a link: a canonical app path. */
  fallback: string;
  /** Where a landed save goes; by default back to where the page was opened from. */
  doneTo?: string | undefined;
}

// Made when used, not at import (settings-route imports the admin sidebar's labels).
const listPath = () => settingsRoutePath({ kind: 'settings', tab: 'connectors' });
const directoryPath = () => settingsRoutePath({ kind: 'connector-directory' });

/**
 * Slice 2c — a request with no MCP server (hosts / keys / packages) opens the general editor, which reads a connector
 * to start from. This is that starting point: NOT a saved connector — the page is a create, so Save creates it.
 */
function draftFromPrefill(prefill: ConnectorPrefill): Connector {
  return {
    id: prefill.connectorId,
    name: prefill.name,
    description: '',
    usageNote: prefill.usageNote,
    keyMode: prefill.keyMode,
    createdAt: '',
    updatedAt: '',
    capabilities: prefill.capabilities,
  };
}

/**
 * TASK-1239: the general editor's blank start. Not saved: the page is a create. Empty capabilities open it on Direct
 * API; the empty id makes Save derive the id from the name.
 */
function blankGeneralDraft(): Connector {
  return {
    id: '',
    name: '',
    description: '',
    usageNote: '',
    keyMode: 'personal',
    createdAt: '',
    updatedAt: '',
    capabilities: emptyCapabilities(),
  };
}

/**
 * Until Task 3: the remote form's dialog, open over its page. Closing it is the page's Cancel; a save that landed is the
 * page's `done()`. Only the first of the two counts: the form reports a save and then closes.
 */
function RemoteDialog({ isNew, connector, prefill, doneTo }: Omit<ConnectorFormProps, 'fallback'>) {
  const exit = useEditorExit();
  const left = useRef(false);
  return (
    <RemoteMcpConnectorForm
      target={isNew || connector === undefined ? 'new' : connector}
      open
      onOpenChange={(open) => {
        if (open || left.current) return;
        left.current = true;
        exit.cancel();
      }}
      onSaved={() => {
        if (left.current) return;
        left.current = true;
        exit.done(doneTo);
      }}
      {...(!isNew && connector !== undefined ? { connector } : {})}
      {...(prefill !== undefined ? { prefill } : {})}
    />
  );
}

function RemoteConnectorPage(props: ConnectorFormProps) {
  const { fallback, ...rest } = props;
  return (
    <EditorPage title={props.isNew ? 'Add connector' : 'Edit connector'} fallback={fallback}>
      <RemoteDialog {...rest} />
    </EditorPage>
  );
}

/** A create started from a request or a listing: the editor its prefill needs, given only what that editor shows. */
function SetUpFrom({ prefill, fallback, doneTo }: { prefill: ConnectorPrefill; fallback: string; doneTo?: string }) {
  // Worked out once: each editor starts its form from these.
  const routed = useMemo(() => {
    if (prefill.capabilities.mcpServers.length > 0)
      return { kind: 'remote' as const, prefill: prefillForRemoteForm(prefill) };
    const general = prefillForGeneralForm(prefill);
    return { kind: 'general' as const, prefill: general, draft: draftFromPrefill(general) };
  }, [prefill]);
  if (routed.kind === 'remote')
    return (
      <RemoteConnectorPage isNew prefill={routed.prefill} fallback={fallback} doneTo={doneTo} />
    );
  return <GeneralConnectorForm isNew connector={routed.draft} prefill={routed.prefill} fallback={fallback} doneTo={doneTo} />;
}

function EditConnector({ connectorId }: { connectorId: string }) {
  const [loaded, setLoaded] = useState<Connector | null>(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let stale = false;
    setFailed(false);
    // Admin › Connectors only (slice 2a): the admin bundle, the one the editors write through.
    void getConnector(connectorId, '/admin/connectors').then(
      (connector) => {
        if (!stale) setLoaded(connector);
      },
      () => {
        if (!stale) setFailed(true);
      },
    );
    return () => {
      stale = true;
    };
  }, [connectorId, retry]);
  if (loaded !== null) {
    return loaded.capabilities.mcpServers.length > 0 ? (
      <RemoteConnectorPage isNew={false} connector={loaded} fallback={listPath()} />
    ) : (
      <GeneralConnectorForm isNew={false} connector={loaded} fallback={listPath()} />
    );
  }
  return (
    <EditorPage title="Edit connector" fallback={listPath()}>
      <AsyncState
        status={failed ? 'error' : 'loading'}
        skeleton="lines"
        loadingLabel="Loading connector"
        error={{
          message: 'We couldn’t load this connector. Your existing settings are safe.',
          onRetry: () => setRetry((n) => n + 1),
        }}
      />
    </EditorPage>
  );
}

function RequestSetUp({ connectorId }: { connectorId: string }) {
  // undefined: still reading; null: not waiting any more.
  const [prefill, setPrefill] = useState<ConnectorPrefill | null | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let stale = false;
    setFailed(false);
    void listAuthoredProposals().then(
      (requests) => {
        if (stale) return;
        const group = groupRequests(requests).find((g) => g.connectorId === connectorId);
        setPrefill(group === undefined ? null : prefillFromProposal(group.newest));
      },
      () => {
        if (!stale) setFailed(true);
      },
    );
    return () => {
      stale = true;
    };
  }, [connectorId, retry]);
  if (prefill) return <SetUpFrom prefill={prefill} fallback={listPath()} />;
  return (
    <EditorPage title="New connector" fallback={listPath()}>
      {prefill === null ? (
        <Notice tone="danger">This request isn’t waiting any more. Someone may have set it up or dismissed it.</Notice>
      ) : (
        <AsyncState
          status={failed ? 'error' : 'loading'}
          skeleton="lines"
          loadingLabel="Loading request"
          error={{ message: 'Couldn’t load requests waiting for approval.', onRetry: () => setRetry((n) => n + 1) }}
        />
      )}
    </EditorPage>
  );
}

function ListingSetUp() {
  // Read once: the page keeps the listing it opened with.
  const [entry] = useState(heldListing);
  const prefill = useMemo(() => (entry === null ? null : prefillFromDirectoryEntry(entry)), [entry]);
  // Added from the directory: it lands on the Connectors list, as it always has.
  if (prefill !== null) return <SetUpFrom prefill={prefill} fallback={directoryPath()} doneTo={listPath()} />;
  return (
    <EditorPage title="New connector" fallback={directoryPath()}>
      <Stack gap="sm">
        <Notice tone="info">Open this listing again from the directory.</Notice>
        <Inline>
          <Button intent="secondary" onClick={() => pushPath(directoryPath(), { returnTo: currentPath() })}>
            Find in directory
          </Button>
        </Inline>
      </Stack>
    </EditorPage>
  );
}

function NewConnector({ form }: { form: NewConnectorKind }) {
  // Stable for the page's life: the general editor starts its form from it once.
  const [blank] = useState(blankGeneralDraft);
  if (form === 'general') return <GeneralConnectorForm isNew connector={blank} fallback={listPath()} />;
  return <RemoteConnectorPage isNew fallback={listPath()} />;
}

export function ConnectorEditorPage({ route }: { route: ConnectorEditorRoute }) {
  switch (route.kind) {
    case 'connector-new':
      return <NewConnector form={route.form} />;
    case 'connector-edit':
      return <EditConnector connectorId={route.connectorId} />;
    case 'connector-request':
      return <RequestSetUp connectorId={route.connectorId} />;
    case 'connector-listing':
      return <ListingSetUp />;
  }
}
