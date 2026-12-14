import { useEffect, useId, useRef, useState } from 'react';
import { Trash2 } from 'lucide-react';
import {
  AsyncState,
  Button,
  Disclosure,
  Fieldset,
  Form,
  FormActions,
  Grid,
  Inline,
  Notice,
  RadioGroup,
  SaveBar,
  Stack,
  Text,
  TextArea,
  TextField,
} from '@project-ax/ui';
import {
  createConnector,
  patchConnector,
  isConnectorSignOutFailure,
  CONNECTOR_SIGN_OUT_FAILED_MESSAGE,
  isToolPermissionsResetFailure,
  TOOL_PERMISSIONS_RESET_FAILED_MESSAGE,
  isOwnerOnlyChange,
  OWNER_ONLY_CHANGE_MESSAGE,
  isConnectorIdTaken,
  isReservedCredentialNameRefusal,
  CONNECTOR_ID_TAKEN_DIRECTORY_MESSAGE,
  CONNECTOR_ID_TAKEN_MESSAGE,
  CONNECTOR_ID_TAKEN_REQUEST_MESSAGE,
  type Connector,
  type ConnectorPrefill,
} from '@/lib/connectors';
import { HTTP_FAILED, isConfirmedRefusal, userFacingMessage } from '@/lib/http';
import { connectorIdFromName, pointsSomewhereNew } from '@/lib/connector-form';
import {
  putToolPermissions,
  ToolPermissionsError,
} from '@/lib/connector-tool-permissions';
import { useToolPermissions } from '@/lib/use-tool-permissions';
import {
  discoverOAuthHosts,
  getOAuthClientMetadata,
  type OAuthDiscovery,
} from '@/lib/connectors-oauth';
import {
  adminCredentials,
  setDestinationCredential,
  refForDestination,
} from '@/lib/credentials';
import {
  OAUTH_CLIENT_SECRET_SLOT,
  newHeaderSlot,
} from '@/lib/connector-credential-slots';
import {
  remoteDraft,
  remoteDraftFromProposal,
  remoteCapabilities,
  remoteErrors,
  serverHost,
  type RemoteMcpDraft,
} from '@/lib/remote-mcp-form';
import { leaveThen, useLeaveGuard } from '@/lib/leave-guard';
import { ConnectorAccessNotice } from '@/components/credentials/ConnectorAccessNotice';
import { EditorPage, useEditorExit } from '@/components/editor/EditorPage';
import { ConnectorToolPermissions } from './ConnectorToolPermissions';
import { RequestLeftOutNotice } from './RequestLeftOutNotice';
import type { ConnectorFormProps } from './ConnectorEditorPage';

/**
 * The remote MCP server form, on its Settings page (S6b-3c; it was a dialog). `ConnectorEditorPage` opens it to add a
 * connector (blank, or "Set it up" from a request or a listing) and to edit one that has an MCP server, read in full.
 *
 * - **A create** ends with Add connector and Cancel. A connector that doesn't sign in with OAuth then stays on this page
 *   for step two, its tools (TASK-809): Save writes every choice on screen, and "Skip for now" leaves them asking first.
 *   In step two leaving asks first, since the tool defaults aren't written yet; its own two buttons don't.
 * - **An edit** saves through a `SaveBar`. It shows when the admin has changed anything, or when the tool list has
 *   suggestions waiting (Save writes those too, TASK-764). Discard puts back what the server holds, drops every typed
 *   key, header value and client secret, and the admin's tool choices.
 * - **Leaving** with the admin's own edits, or mid-save, asks first. Pending suggestions alone don't: leaving then was
 *   the dialog's Cancel, which never asked. A save that landed leaves without asking.
 * - **A partial save** (the connector saved, its client secret, key or tool permissions not) stays, with its copy. What
 *   the server now holds becomes what Discard puts back, and Save tries the rest again.
 *
 * Typed keys, header values and secrets live in this component's state only: never the address, history, or the
 * baseline Discard returns to.
 */

/** The value with every object's keys in order, so two drafts built by different spreads compare equal. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(Object.keys(record).sort().map((key) => [key, canonical(record[key])]));
  }
  return value;
}

/** What the admin has set on the page: the draft, and the two choices a create adds to it. */
interface Edits {
  draft: RemoteMcpDraft;
  usageNote: string;
  keyMode: 'personal' | 'workspace';
}

const sameEdits = (a: Edits, b: Edits): boolean => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

/** The draft with nothing typed in it: what the server can hold, since typed values go to the vault, not the connector. */
const withoutTyped = (draft: RemoteMcpDraft): RemoteMcpDraft => ({
  ...draft,
  clientSecret: '',
  headers: draft.headers.map((h) => ({ ...h, value: '' })),
});

export function RemoteMcpConnectorForm(props: ConnectorFormProps) {
  const { isNew, fallback, doneTo } = props;
  const connector = isNew ? undefined : props.connector;
  // Slice 2c — "Set it up" on a request or a listing. Only ever for a new one.
  const prefill = isNew ? props.prefill : undefined;
  // TASK-809 — the connector step one added, once step two (its tools) is showing.
  const [created, setCreated] = useState<Connector | null>(null);
  const description = connector
    ? 'Update the remote server and how we connect.'
    : created
      ? `${created.name} is added. Now choose what agents may do with its tools.`
      : prefill
        ? prefill.fromDirectory !== undefined
          ? 'Filled in from the directory. Check it over before you add it.'
          : 'Filled in from the request. Check each field before you add it.'
        : 'Connect AX to a remote MCP server.';
  return (
    <EditorPage title={isNew ? 'Add connector' : 'Edit connector'} description={description} fallback={fallback}>
      <RemoteMcpEditor
        connector={connector}
        prefill={prefill}
        doneTo={doneTo}
        created={created}
        onCreated={setCreated}
      />
    </EditorPage>
  );
}

function RemoteMcpEditor({
  connector,
  prefill,
  doneTo,
  created,
  onCreated,
}: {
  connector: Connector | undefined;
  prefill: ConnectorPrefill | undefined;
  doneTo: string | undefined;
  created: Connector | null;
  onCreated: (connector: Connector) => void;
}) {
  const exit = useEditorExit();
  const id = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const fromDirectory = prefill?.fromDirectory !== undefined;
  // What loaded (or was prefilled, or what a save's PATCH left on the server): Discard puts it back, and the page has
  // edits when it differs. Nothing typed is ever in it. A page starts from its connector once; another is another page.
  const [baseline, setBaseline] = useState<Edits>(() => ({
    draft: prefill
      ? remoteDraftFromProposal(prefill.name, prefill.capabilities)
      : remoteDraft(connector),
    // The request's note for the assistant. Agent-written, so it's shown and
    // editable here rather than saved unseen.
    usageNote: prefill?.usageNote ?? '',
    // TASK-827 — an admin adding a connector that doesn't sign in with OAuth
    // picks whose key it uses. Fixed once created (the server refuses a change).
    // A request's suggestion is only the starting choice; the admin decides.
    keyMode: prefill?.keyMode ?? 'personal',
  }));
  const [draft, setDraft] = useState(baseline.draft);
  const [usageNote, setUsageNote] = useState(baseline.usageNote);
  const [keyModeChoice, setKeyModeChoice] = useState(baseline.keyMode);
  // The two sections open themselves on discovery (TASK-887), so their state is held here.
  const [headersOpen, setHeadersOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  // Slice 2a: only admins define connectors, and this form opens only from
  // Admin › Connectors, so every read and write is the admin bundle. (The
  // `/settings/connectors` write routes are gone.)
  const base = '/admin/connectors';
  // TASK-809 — a new connector that doesn't sign in with OAuth is added in two
  // steps on this one page: Add creates it, then its tools are listed here
  // so Save gives every one an admin default. `created` is that new connector.
  // Step two lands focus at the top of its tools, once.
  const toolsStepRef = useRef<HTMLElement>(null);
  const toolsStepFocused = useRef(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  // Set the moment a save starts: a second press (or Enter) before `saving` renders sends nothing.
  const inFlight = useRef(false);
  const [saveError, setSaveError] = useState('');
  const [metadata, setMetadata] = useState<
    { clientId: string; redirectUri: string } | 'loading' | 'unavailable'
  >('loading');
  const [copied, setCopied] = useState(false);
  const [editingClientSecret, setEditingClientSecret] = useState(false);
  // What the connector pointed at when this form opened. Stays put while the
  // draft's own reference changes (Remove clears it).
  const [savedClientSecretRef] = useState(draft.clientSecretRef);
  // Slice 5 — the connector names a secret the workspace doesn't have (an
  // admin's old per-person copy was removed at boot). Then the box is simply
  // empty, ready to fill in, rather than claiming it's saved.
  const [clientSecretMissing, setClientSecretMissing] = useState(false);
  const [newId] = useState(
    () =>
      `${connectorIdFromName(connector?.name ?? 'remote').slice(0, 48)}-${crypto.randomUUID().slice(0, 8)}`,
  );
  // TASK-887 — the connector the server holds once a save's PATCH has landed.
  // A later save in this same open editor (a retry after a secret write failed)
  // is compared with it, not with the connector as loaded: the loaded one is
  // stale by then, and the server judges the next PATCH against what it holds.
  const [patched, setPatched] = useState<Connector | undefined>(undefined);
  // What a landed PATCH cleared and this editor hasn't written back yet. A
  // retry that keeps the new address points nowhere new, but the shared key
  // or client secret that save cleared is still gone, so it's still asked for.
  const [clearedBySave, setClearedBySave] = useState({ keys: false, secret: false });
  const [retry, setRetry] = useState(0);
  const [discovery, setDiscovery] = useState<
    | { url: string; status: 'loading' | 'failed' }
    | { url: string; status: 'ready'; result: OAuthDiscovery }
    | null
  >(null);
  const fieldId = (name: string) => `${id}-${name}`;
  const update = <K extends keyof typeof draft>(
    key: K,
    value: (typeof draft)[K],
  ) => setDraft((current) => ({ ...current, [key]: value }));
  const url = draft.url.trim();
  const host = serverHost(url);
  const savedUrl = connector?.capabilities.mcpServers[0]?.url ?? '';
  // TASK-755 — the server's tool permissions belong to its address. Saving a
  // new one drops them (the server resets them to Ask first), so say so before
  // Save. After a save's PATCH has landed, the address it saved is the one the
  // sentence compares with (TASK-887), as for `retargeted` below.
  const addressBaseline = (patched ?? connector)?.capabilities.mcpServers[0]?.url ?? '';
  const addressChanged = Boolean(connector) && url !== addressBaseline;
  // That sentence is about what Save does. The tool list on hand is another
  // matter: it was loaded for the address the connector had when this form
  // opened, so once a save has moved it (or this one will), the list is the
  // old address's. It's then neither shown as current nor written.
  const toolsForAnotherAddress =
    Boolean(connector) && (url !== savedUrl || addressBaseline !== savedUrl);
  const discovered =
    discovery?.url === url && discovery.status === 'ready'
      ? discovery.result
      : undefined;
  const awaitingDiscovery = Boolean(
    host &&
      (!discovery || discovery.url !== url || discovery.status === 'loading'),
  );
  const discoveryFailed = Boolean(
    host && discovery?.url === url && discovery.status === 'failed',
  );
  // When the saved server can't be reached, its saved sign-in still stands,
  // so the rest of the connector stays editable. A new or changed URL has no
  // saved answer to fall back on.
  const usingSavedSignIn = discoveryFailed && Boolean(connector) && url === savedUrl;
  // A server that offers OAuth may still take an API key in a request header;
  // the admin picks which. Without OAuth on offer there is nothing to choose.
  const offersOAuth = discovered?.auth === 'oauth';
  const useKey = discovered
    ? offersOAuth && draft.useKey
    : usingSavedSignIn && draft.useKey && draft.signIn === 'none';
  const signIn: RemoteMcpDraft['signIn'] = discovered
    ? offersOAuth && !draft.useKey
      ? 'oauth'
      : 'none'
    : draft.signIn;
  const signInKnown = Boolean(discovered) || usingSavedSignIn;
  // TASK-827 — only a new connector, never OAuth. (Only admins open this form.)
  const offerKeyModeChoice = !connector && signInKnown && signIn !== 'oauth';
  const keyMode: 'personal' | 'workspace' = connector
    ? connector.keyMode
    : offerKeyModeChoice
      ? keyModeChoice
      : 'personal';
  // TASK-809 — an OAuth connector has no admin tool permissions: each person
  // chooses per agent in the rail. So it never loads, shows or writes them.
  // (`signIn` falls back to the saved choice while discovery runs, so an
  // API-key connector's section doesn't flicker away on open.)
  const toolPermissions = useToolPermissions(
    created ? created.id : signIn === 'oauth' ? undefined : connector?.id,
    base,
  );
  // The server picks CIMD over DCR for 'auto'; CIMD also needs AX itself to be
  // reachable at a public HTTPS URL.
  const clientMetadata = typeof metadata === 'object' ? metadata : null;
  const cimdAvailable =
    metadata === 'loading' ||
    (clientMetadata?.clientId.startsWith('https://') ?? false);
  const automaticMethod =
    discovered?.auth === 'oauth'
      ? discovered.clientRegistration.cimd && cimdAvailable
        ? ('cimd' as const)
        : discovered.clientRegistration.dcr
          ? ('dcr' as const)
          : undefined
      : undefined;
  const registration: RemoteMcpDraft['registration'] = !discovered
    ? draft.registration
    : draft.registration === 'custom' || !automaticMethod
      ? 'custom'
      : 'auto';
  const effectiveDraft: RemoteMcpDraft = {
    ...draft,
    signIn,
    registration,
    useKey,
  };
  // A request is created under its own id: that is what clears it.
  const connectorId = connector?.id ?? prefill?.connectorId ?? newId;
  // A secret of only spaces is no secret.
  const writesClientSecret =
    signIn === 'oauth' && registration === 'custom' && draft.clientSecret.trim().length > 0;
  const clientSecretDestination = {
    kind: 'account' as const,
    service: connectorId,
    slot: OAUTH_CLIENT_SECRET_SLOT,
  };
  // Where a typed secret is stored is fixed, so the connector can name it
  // before the secret is written (an edit saves the connector first).
  const clientSecretRef = writesClientSecret
    ? refForDestination(clientSecretDestination)
    : draft.clientSecretRef;
  // Exactly what Save sends.
  const capabilities = remoteCapabilities(
    { ...effectiveDraft, clientSecretRef },
    connectorId,
    connector,
    discovered?.hosts ?? [],
  );
  // TASK-887 — a save that points the connector somewhere new (a new address,
  // a new or re-pointed key) signs everyone out of it: the server clears every
  // agent's sign-ins, the shared key and the client secret before the edit
  // lands. Judged on what Save sends, against what was loaded, so the warning
  // and the server agree (the contract test pins the rule to the server's).
  const retargetBaseline = patched ?? connector;
  const retargeted =
    retargetBaseline !== undefined &&
    pointsSomewhereNew(retargetBaseline, { ...retargetBaseline, capabilities });
  // What that clears and only this form can put back, so it's asked for again:
  // a shared key's saved values (a per-agent key is each agent's own), and a
  // saved client secret, unless the admin removes it. Also what an earlier
  // save's PATCH already cleared, until it's written back.
  const reenterKeys = (retargeted || clearedBySave.keys) && keyMode === 'workspace';
  const reenterSecret =
    (retargeted || clearedBySave.secret) &&
    signIn === 'oauth' &&
    registration === 'custom' &&
    draft.clientSecretRef !== '';
  const reenterSavedHeader = reenterKeys && draft.headers.some((h) => h.saved);
  const newHeader = (name = '') => ({
    slot: newHeaderSlot(),
    name,
    value: '',
    saved: false,
  });
  const addHeader = () => update('headers', [...draft.headers, newHeader()]);
  const chooseSignIn = (choice: string) => {
    const nextUseKey = choice === 'key';
    setDraft((current) => ({
      ...current,
      useKey: nextUseKey,
      headers:
        nextUseKey && current.headers.length === 0
          ? [newHeader('Authorization')]
          : current.headers,
    }));
    if (nextUseKey) setHeadersOpen(true);
  };
  // With no header to fill in, a failed save's "add the key header" problem is this button's: it takes focus, and the
  // message describes it.
  const addHeaderRef = useRef<HTMLButtonElement>(null);
  const addHeaderButton = (
    <Inline>
      <Button
        ref={addHeaderRef}
        size="sm"
        disabled={draft.headers.length >= 4}
        onClick={addHeader}
        aria-describedby={
          draft.headers.length === 0 && errors.keyHeader
            ? fieldId('key-header-error')
            : undefined
        }
      >
        Add header
      </Button>
    </Inline>
  );

  useEffect(() => {
    let stale = false;
    void getOAuthClientMetadata().then(
      (value) => {
        if (!stale) setMetadata(value);
      },
      () => {
        if (!stale) setMetadata('unavailable');
      },
    );
    return () => {
      stale = true;
    };
  }, []);
  useEffect(() => {
    if (!connector || !savedClientSecretRef) return;
    let stale = false;
    // A convenience, never a gate: if we can't tell, say nothing and keep
    // showing the saved state. Only a workspace (global) copy counts — the
    // host never reads anyone's own.
    void adminCredentials.list().then(
      (rows) => {
        if (stale || !Array.isArray(rows)) return;
        if (
          !rows.some(
            (row) =>
              typeof row === 'object' &&
              row !== null &&
              row.scope === 'global' &&
              row.ref === savedClientSecretRef,
          )
        )
          setClientSecretMissing(true);
      },
      () => {},
    );
    return () => {
      stale = true;
    };
  }, [connector, savedClientSecretRef]);
  useEffect(() => {
    if (!host) {
      setDiscovery(null);
      return;
    }
    const controller = new AbortController();
    setDiscovery({ url, status: 'loading' });
    const timer = setTimeout(() => {
      void discoverOAuthHosts(url, controller.signal).then(
        (result) => {
          if (!controller.signal.aborted)
            setDiscovery({ url, status: 'ready', result });
        },
        () => {
          if (!controller.signal.aborted)
            setDiscovery({ url, status: 'failed' });
        },
      );
    }, 500);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [url, host, retry]);
  useEffect(() => {
    // A server that wants a key but has no OAuth needs the header section.
    // So does one that sends its API key there instead of OAuth, and a save
    // that clears the shared key, so its values can be typed again (TASK-887).
    if (discovered?.auth === 'other' || useKey || reenterSavedHeader)
      setHeadersOpen(true);
  }, [discovered?.auth, useKey, reenterSavedHeader]);

  const blocked = awaitingDiscovery || (discoveryFailed && !usingSavedSignIn);
  // Step two waits for the tool list (it resolves or errors), so Save never
  // races past rows that are about to appear.
  const toolsLoading = toolPermissions.load.kind === 'loading';

  // What an edit's Save writes to the tool list: nothing for OAuth, or while the list on hand is another address's.
  const toolsWritable = !toolsForAnotherAddress && signIn !== 'oauth';
  const toolChanges = toolsWritable ? toolPermissions.changes : [];
  const edits: Edits = { draft, usageNote, keyMode: keyModeChoice };
  // The admin's own unsaved edits: the draft (a typed key, header value or client secret included), a create's note
  // and key choice, and the tool choices they picked.
  const typed = draft.clientSecret !== '' || draft.headers.some((h) => h.value !== '');
  const ownEdits =
    typed || !sameEdits(edits, baseline) || (toolsWritable && toolPermissions.edited);
  // What a partial save's PATCH cleared and this page hasn't written back (TASK-887): the connector names a shared key
  // or client secret the vault no longer holds, so Save still has it to do.
  const remainder =
    (clearedBySave.keys && keyMode === 'workspace') || (clearedBySave.secret && reenterSecret);
  // Hosts the server names (its sign-in's) that the saved connector doesn't allow yet: Save adds them, as it always has
  // on an edit with nothing else changed.
  const allowed = (patched ?? connector)?.capabilities.allowedHosts ?? [];
  const newHosts = connector ? (discovered?.hosts ?? []).filter((h) => !allowed.includes(h)) : [];
  // An edit has something to save: the admin's edits, suggestions Save would write (TASK-764), new hosts, or that
  // remainder.
  const unsaved = ownEdits || toolChanges.length > 0 || newHosts.length > 0 || remainder;
  // Leaving asks with the admin's own edits, while a save is out, and all through step two (the tool defaults aren't
  // written yet). Suggestions and new hosts alone don't ask: they're the server's, not the admin's, and leaving with
  // them never did.
  const guard = useLeaveGuard(created !== null || ownEdits || saving);
  // The edits as last rendered, for a save landing later: what was changed while it was out is not what it saved.
  const editsRef = useRef(edits);
  useEffect(() => {
    editsRef.current = edits;
  });

  useEffect(() => {
    // The tools' section draws once their list starts loading, a render after `created` is set.
    if (!created || toolsStepFocused.current || !toolsStepRef.current) return;
    toolsStepFocused.current = true;
    toolsStepRef.current.focus();
  });

  /** Puts back what the server holds: the draft, typed values dropped, and the admin's tool choices. */
  function discard() {
    setDraft(baseline.draft);
    setUsageNote(baseline.usageNote);
    setKeyModeChoice(baseline.keyMode);
    toolPermissions.resetEdits();
    setEditingClientSecret(false);
    setErrors({});
    setSaveError('');
  }

  /** A write landed: leave, to where the page was opened from. Asks only if something changed while it was out. */
  function landed(sent: Edits) {
    const strip = (e: Edits): Edits => ({ ...e, draft: { ...withoutTyped(e.draft), clientSecretRef: '' } });
    if (sameEdits(strip(editsRef.current), strip(sent))) guard.release();
    leaveThen(() => exit.done(doneTo));
  }

  /** Why a secret write was refused, when the server answered about the key
   *  itself (a leading space and the sentence), else nothing. A server error,
   *  a missing route or a dropped connection says nothing about the key, and a
   *  sentence about it ("The server ran into a problem.") would contradict
   *  "Try saving again." Nor does a refusal with no words of its own: its
   *  fallback sentence says the server couldn't be reached, which it was. */
  function secretWriteReason(err: unknown): string {
    if (!isConfirmedRefusal(err)) return '';
    const reason = userFacingMessage(err, 'connector-editor');
    return reason === HTTP_FAILED ? '' : ` ${reason}`;
  }

  function toolPermissionsSaveError(err: unknown): string {
    const status = err instanceof ToolPermissionsError ? err.status : 0;
    return status === 503
      ? 'We saved the connector, but tool permissions can’t be saved right now. Try again in a little while.'
      : status === 400
        ? 'We saved the connector, but these tool permissions didn’t look right to us. Reopen the connector and try again.'
        : status === 403
          ? // Saving again cannot help here, so don't suggest it.
            'We saved the connector, but your account can’t change its tool permissions. Ask a workspace admin to set them.'
          : 'We saved the connector, but not its tool permissions. Try saving again.';
  }

  /** Step two of adding a connector: write its tools' defaults, nothing else. */
  async function saveCreatedTools(createdId: string) {
    if (inFlight.current || toolsLoading) return;
    inFlight.current = true;
    setSaving(true);
    setSaveError('');
    try {
      // Nothing is saved yet, so `changes` holds every row on screen,
      // untouched suggestions included. A list that couldn't load has none.
      if (toolPermissions.changes.length)
        await putToolPermissions(createdId, base, toolPermissions.changes);
      // Step two's own button: it leaves without asking.
      exit.done(doneTo);
    } catch (err) {
      setSaveError(toolPermissionsSaveError(err));
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  async function submit() {
    if (created) {
      await saveCreatedTools(created.id);
      return;
    }
    if (inFlight.current || blocked) return;
    // Enter in a field submits even with no bar showing: an edit with nothing to save sends nothing.
    if (connector && !unsaved) return;
    const nextErrors = remoteErrors(effectiveDraft, keyMode, {
      reenterSavedValues: reenterKeys,
    });
    if (
      signIn === 'oauth' &&
      keyMode === 'workspace' &&
      !(
        connector?.keyMode === 'workspace' &&
        connector.capabilities.credentials.some(
          (slot) =>
            slot.kind === 'oauth' &&
            slot.server === connector.capabilities.mcpServers[0]?.name,
        )
      )
    )
      nextErrors.workspace =
        'This connector uses a workspace key, but this server signs in with OAuth. Create a separate connector for it.';
    if (reenterSecret && !draft.clientSecret.trim())
      nextErrors.clientSecret =
        'Enter the client secret again, or remove it. Changing where this connector points clears it.';
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length) {
      if (
        Object.keys(nextErrors).some(
          (key) => key.startsWith('name-') || key.startsWith('value-'),
        ) ||
        nextErrors.keyHeader
      )
        setHeadersOpen(true);
      requestAnimationFrame(() =>
        (
          formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]') ??
          (nextErrors.keyHeader ? addHeaderRef.current : null)
        )?.focus(),
      );
      return;
    }
    const sent = edits;
    inFlight.current = true;
    setSaving(true);
    setSaveError('');
    // Every secret this editor writes is the workspace's. Nothing is ever
    // stored per person (slice 5).
    const workspace = { scope: 'global' as const, ownerId: null };
    const writeClientSecret = async () => {
      if (writesClientSecret)
        await setDestinationCredential({
          destination: clientSecretDestination,
          slot: { kind: 'api-key' },
          scope: workspace,
          payload: draft.clientSecret,
        });
    };
    // A per-agent key's header values are each agent's own, added when it
    // adds the connector — so only a shared key's are written here. (A
    // value typed before switching to per-agent keys is dropped.)
    const writeKeys = async () => {
      if (keyMode !== 'workspace') return;
      for (const header of draft.headers) {
        if (header.value)
          await setDestinationCredential({
            destination: {
              kind: 'account',
              service: connectorId,
              slot: header.slot,
            },
            slot: { kind: 'api-key' },
            scope: workspace,
            payload: header.value,
          });
      }
    };
    const input = {
      connectorId,
      name: draft.name.trim(),
      capabilities,
      keyMode,
      ...(prefill ? { usageNote } : {}),
      ...(prefill?.fromDirectory ? { fromDirectory: prefill.fromDirectory } : {}),
    };
    try {
      let added: Connector | undefined;
      if (connector) {
        // TASK-887 — an edit saves the connector FIRST and its secrets after.
        // When the save points it somewhere new, the server clears the shared
        // key and client secret inside the PATCH, so a value written before it
        // would be wiped. And a refused PATCH must leave the live key alone.
        // Every edit goes this way, not only the ones `retargeted` flags, so
        // the editor's copy of the rule can never cost a typed key.
        setPatched(await patchConnector(connectorId, input, base));
        // The server holds this connector now, and none of what was typed (that goes to the vault, below): Discard
        // returns here, and what's still unsaved keeps the bar up.
        // A header's stored value is still there unless this save cleared it: Replace only opened its box, and the
        // value typed there isn't stored until the key write below lands.
        const stored = withoutTyped(draft);
        const onServer: Edits = {
          ...sent,
          draft: {
            ...stored,
            headers: reenterKeys
              ? stored.headers
              : stored.headers.map((h) => ({
                  ...h,
                  saved: baseline.draft.headers.find((before) => before.slot === h.slot)?.saved ?? h.saved,
                })),
            clientSecretRef,
          },
        };
        setBaseline(onServer);
        // Remember what this PATCH cleared, so a retry still asks for it.
        if (reenterKeys || reenterSecret)
          setClearedBySave((current) => ({
            keys: current.keys || reenterKeys,
            secret: current.secret || reenterSecret,
          }));
        // The connector now names the stored copy. A retry (of a secret or of
        // tool permissions below) must not point it back at the one it replaced.
        update('clientSecretRef', clientSecretRef);
        // Past here the connector is saved. If a secret write fails, stay open
        // with what was typed, so Save writes it. That retry sends the same
        // connector again, which points nowhere new, so nobody is signed out
        // twice.
        try {
          await writeClientSecret();
        } catch (err) {
          // The connector now names where this secret goes, and it isn't
          // there, whatever the reason it wasn't stored before (a move cleared
          // it, or it's the first one). So it's asked for, not "Saved securely".
          if (writesClientSecret)
            setClearedBySave((current) => ({ ...current, secret: true }));
          setSaveError(
            `We saved the connector, but couldn’t save the client secret. Try saving again.${secretWriteReason(err)}`,
          );
          return;
        }
        if (writesClientSecret) {
          setClientSecretMissing(false);
          setClearedBySave((current) => ({ ...current, secret: false }));
        }
        try {
          await writeKeys();
        } catch (err) {
          setSaveError(
            `We saved the connector, but couldn’t save the key. Try saving again.${secretWriteReason(err)}`,
          );
          return;
        }
        // Every shared value it asked for was typed, so all are written back.
        setClearedBySave((current) => ({ ...current, keys: false }));
        // And the vault holds each typed shared value now.
        if (keyMode === 'workspace')
          setBaseline({
            ...onServer,
            draft: {
              ...onServer.draft,
              headers: draft.headers.map((h) => ({ ...h, value: '', saved: h.saved || h.value !== '' })),
            },
          });
      } else {
        // A new connector writes its secrets first, so it never names one
        // that isn't stored. Nobody has signed in to it yet.
        await writeClientSecret();
        await writeKeys();
        added = await createConnector(input, base);
        update('clientSecretRef', clientSecretRef);
        if (writesClientSecret) setClientSecretMissing(false);
      }
      update('clientSecret', '');
      if (added && signIn !== 'oauth') {
        // TASK-809 — stay on the new connector for step two (its tools).
        onCreated(added);
        return;
      }
      if (connector && toolChanges.length) {
        try {
          await putToolPermissions(connectorId, base, toolChanges);
        } catch (err) {
          // The connector itself is saved; stay so Save can retry this.
          setSaveError(toolPermissionsSaveError(err));
          return;
        }
      }
      landed(sent);
    } catch (err) {
      setSaveError(
        isConnectorSignOutFailure(err)
          ? CONNECTOR_SIGN_OUT_FAILED_MESSAGE
          : isToolPermissionsResetFailure(err)
            ? TOOL_PERMISSIONS_RESET_FAILED_MESSAGE
            : isOwnerOnlyChange(err)
              ? OWNER_ONLY_CHANGE_MESSAGE
              : isConnectorIdTaken(err)
                ? fromDirectory
                  ? CONNECTOR_ID_TAKEN_DIRECTORY_MESSAGE
                  : prefill
                    ? CONNECTOR_ID_TAKEN_REQUEST_MESSAGE
                    : CONNECTOR_ID_TAKEN_MESSAGE
                : isReservedCredentialNameRefusal(err)
                  ? err.message
                  : 'We couldn’t save this connector. Check the settings and try again.',
      );
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  const textField = (
    name: 'name' | 'url' | 'clientId' | 'scopes',
    label: string,
    placeholder?: string,
  ) => (
    <TextField
      id={fieldId(name)}
      label={label}
      value={draft[name]}
      {...(placeholder !== undefined ? { placeholder } : {})}
      onChange={(value) => update(name, value)}
      error={errors[name]}
      autoComplete="off"
      spellCheck={false}
    />
  );

  const removeClientSecret = () => {
    update('clientSecretRef', '');
    update('clientSecret', '');
    // Nothing is left to type again (TASK-887).
    setErrors((current) => {
      const next = { ...current };
      delete next.clientSecret;
      return next;
    });
  };
  // Required once this save clears the saved one and asks for it again (TASK-887).
  const clientSecretLabel = reenterSecret ? 'Client secret' : 'Client secret (optional)';

  const signInDescription = useKey
    ? 'Add the key this server expects as a request header — usually Authorization, with a value like “Bearer <key>”.'
    : signIn === 'none'
      ? discovered?.auth === 'other'
        ? undefined
        : 'This server doesn’t need sign-in. If it expects a key, add it as a request header.'
      : registration === 'custom'
        ? automaticMethod
          ? 'Each agent connects with its own account, using the OAuth client you registered with this service.'
          : 'Each agent connects with its own account. This server doesn’t support automatic setup, so enter the OAuth client you registered with it.'
        : automaticMethod === 'cimd'
          ? 'Each agent connects with its own account. AX identifies itself with its published client details, so there’s nothing to set up.'
          : 'Each agent connects with its own account. AX registers itself with this server automatically, so there’s nothing to set up.';

  const headersSummary = draft.headers.length
    ? `${draft.headers.length} ${draft.headers.length === 1 ? 'header' : 'headers'}`
    : 'None';

  return (
    <Form ref={formRef} onSubmit={() => void submit()}>
      <Fieldset legend="Connector details" hideLegend disabled={saving}>
        <Stack>
          {!created && (
            <>
              {prefill && <RequestLeftOutNotice items={prefill.leftOut ?? []} />}
              <Stack>
                {textField('name', 'Name', 'e.g. Linear')}
                {textField('url', 'Server URL', 'https://example.com/mcp')}
                {prefill && (
                  <TextArea
                    id={fieldId('usage-note')}
                    label="How to use it"
                    rows={3}
                    value={usageNote}
                    onChange={setUsageNote}
                    description={
                      fromDirectory
                        ? 'Every assistant that uses this connector reads this note. The listing’s publisher wrote it, so rewrite it in your own words.'
                        : 'Every assistant that uses this connector reads this note.'
                    }
                  />
                )}
              </Stack>
              {(addressChanged || retargeted) && (
                // TASK-790 / TASK-887 — what Save costs (permissions reset,
                // everyone signed out). A warning: it is about loss.
                <Notice tone="warning">
                  <Stack gap="sm">
                    {retargeted && (
                      // TASK-887 — what Save costs: the server signs everyone
                      // out inside it.
                      <Text role="meta">
                        Changing where this connector points signs everyone out
                        of it.{' '}
                        {signIn === 'oauth'
                          ? 'Each agent signs in again from its Connectors tab.'
                          : keyMode === 'personal'
                            ? 'Each agent adds its key again from its Connectors tab.'
                            : 'It also clears the shared key, so enter it again below.'}
                        {reenterSecret &&
                          ' It also clears the client secret, so enter it again below.'}
                      </Text>
                    )}
                    {addressChanged && (
                      <Text role="meta">
                        Changing the address resets this server’s tool permissions.
                        Every tool goes back to asking first, and choices people made
                        for their own agents are cleared too. Once it’s saved, you can
                        choose again.
                      </Text>
                    )}
                  </Stack>
                </Notice>
              )}
              {awaitingDiscovery && (
                <AsyncState
                  status="loading"
                  skeleton="lines"
                  loadingLabel="Checking how this server signs in"
                />
              )}
              {discoveryFailed && (
                <Notice
                  tone="danger"
                  action={{ label: 'Try again', onClick: () => setRetry((n) => n + 1) }}
                >
                  {usingSavedSignIn
                    ? 'We couldn’t reach this server to check how it signs in, so we’ll keep its saved settings.'
                    : 'We couldn’t reach this server to check how it signs in. Check the URL and try again.'}
                </Notice>
              )}
              {signInKnown && (
                <>
                  <Stack gap="sm">
                    <Text role="body-strong">
                      {signIn === 'oauth'
                        ? 'Sign-in: OAuth'
                        : useKey
                          ? 'Sign-in: API key'
                          : discovered?.auth === 'other'
                            ? 'Sign-in: request header'
                            : 'Sign-in: none'}
                    </Text>
                    {signInDescription && (
                      <Text role="caption">{signInDescription}</Text>
                    )}
                    {discovered?.auth === 'other' && (
                      <Notice tone="info">
                        This server asks for credentials but doesn’t
                        support OAuth. Add the key it expects as a request
                        header.
                      </Notice>
                    )}
                    {signIn === 'oauth' && discovered && automaticMethod && (
                      // The row keeps the button at its natural width, left-aligned.
                      <Inline>
                        <Button
                          intent="quiet"
                          size="sm"
                          onClick={() =>
                            update(
                              'registration',
                              registration === 'custom' ? 'auto' : 'custom',
                            )
                          }
                        >
                          {registration === 'custom'
                            ? 'Use automatic setup instead'
                            : 'Use my own OAuth client instead'}
                        </Button>
                      </Inline>
                    )}
                  </Stack>
                  {offersOAuth && (
                    <RadioGroup
                      label="How people sign in"
                      hideLabel
                      value={useKey ? 'key' : 'oauth'}
                      onChange={chooseSignIn}
                      options={[
                        { value: 'oauth', label: 'Each agent signs in (OAuth)' },
                        { value: 'key', label: 'API key in a request header' },
                      ]}
                    />
                  )}
                  {signIn === 'oauth' && registration === 'custom' && (
                    <Stack>
                      {textField('clientId', 'Client ID')}
                      {/* A typed secret is never hidden behind "Saved
                          securely": Save would write it unseen. */}
                      {draft.clientSecretRef &&
                      !editingClientSecret &&
                      !clientSecretMissing &&
                      !reenterSecret &&
                      !draft.clientSecret ? (
                        <Stack gap="xs">
                          {/* No box to name while the secret is saved: the heading is text. */}
                          <Text role="body-strong">{clientSecretLabel}</Text>
                          <Inline wrap>
                            <Text role="meta" inline>Saved securely</Text>
                            <Button size="sm" onClick={() => setEditingClientSecret(true)}>
                              Replace
                            </Button>
                            <Button size="sm" intent="quiet" onClick={removeClientSecret}>
                              Remove
                            </Button>
                          </Inline>
                        </Stack>
                      ) : (
                        <TextField
                          id={fieldId('client-secret')}
                          label={clientSecretLabel}
                          type="password"
                          placeholder={
                            reenterSecret
                              ? 'Enter the client secret'
                              : 'Enter only if the service requires it'
                          }
                          autoComplete="new-password"
                          value={draft.clientSecret}
                          onChange={(value) => update('clientSecret', value)}
                          error={errors.clientSecret}
                          // SIGNINS-7 — the connector names a secret the
                          // workspace doesn't have, so sign-ins fail
                          // until it's entered again.
                          description={
                            clientSecretMissing &&
                            draft.clientId.trim() !== '' &&
                            draft.clientSecretRef !== '' &&
                            !errors.clientSecret
                              ? 'The client secret is missing. Enter it again so agents can sign in.'
                              : undefined
                          }
                          // TASK-887 — this save clears the saved secret: type
                          // it again, or remove it.
                          {...(reenterSecret
                            ? { action: { label: 'Remove', icon: Trash2, onClick: removeClientSecret } }
                            : {})}
                        />
                      )}
                      <Stack gap="sm">
                        <Text role="body-strong">Redirect URL</Text>
                        <Inline wrap>
                          <Text role="meta" wrap="words">
                            {clientMetadata?.redirectUri ??
                              'OAuth configuration unavailable'}
                          </Text>
                          <Button
                            size="sm"
                            aria-label="Copy redirect URL"
                            disabled={!clientMetadata}
                            onClick={() => {
                              void navigator.clipboard
                                .writeText(clientMetadata!.redirectUri)
                                .then(
                                  () => setCopied(true),
                                  () => setCopied(false),
                                );
                            }}
                          >
                            {copied ? 'Copied' : 'Copy'}
                          </Button>
                        </Inline>
                        <Text role="caption">
                          Register this URL with the service.
                        </Text>
                      </Stack>
                    </Stack>
                  )}
                  {offerKeyModeChoice && (
                    <RadioGroup
                      label="Whose key"
                      value={keyModeChoice}
                      onChange={setKeyModeChoice}
                      options={[
                        {
                          value: 'workspace',
                          label: 'One shared key for everyone',
                          description:
                            'You add the key once. Anyone can add this connector to their agent without a key.',
                        },
                        { value: 'personal', label: 'Each agent adds its own key' },
                      ]}
                    />
                  )}
                  {connector && signIn !== 'oauth' && (
                    <Text role="caption">
                      {keyMode === 'workspace'
                        ? 'Everyone uses one shared key. To change this, create a new connector.'
                        : 'Each agent adds its own key. To change this, create a new connector.'}
                    </Text>
                  )}
                  {/* Held open/closed here: discovery, a key, or a save that clears the shared key opens them (TASK-887). */}
                  <Disclosure
                    summary={
                      <>
                        <Text role="body-strong" inline>Request headers</Text>{' '}
                        <Text role="meta" inline>{headersSummary}</Text>
                      </>
                    }
                    open={headersOpen}
                    onOpenChange={setHeadersOpen}
                  >
                    <Stack>
                      {keyMode === 'workspace' ? (
                        <Text role="caption">
                          Sent with requests to this server. Values are hidden
                          after saving.
                        </Text>
                      ) : (
                        <>
                          <Text role="caption">
                            Sent with requests to this server.
                          </Text>
                          <Text role="caption">
                            Each agent adds its own value when it adds this
                            connector.
                          </Text>
                        </>
                      )}
                      {draft.headers.map((header, index) => {
                        const nameLabel = `Header name${draft.headers.length > 1 ? ` ${index + 1}` : ''}`;
                        const valueLabel = `Value${draft.headers.length > 1 ? ` ${index + 1}` : ''}`;
                        const headerName = (
                          <TextField
                            id={fieldId(`name-${header.slot}`)}
                            label={nameLabel}
                            value={header.name}
                            placeholder="X-API-Key"
                            error={errors[`name-${header.slot}`]}
                            onChange={(value) =>
                              update(
                                'headers',
                                draft.headers.map((h) =>
                                  h.slot === header.slot
                                    ? { ...h, name: value }
                                    : h,
                                ),
                              )
                            }
                            autoComplete="off"
                            spellCheck={false}
                          />
                        );
                        // TASK-887 — a save that clears the shared key asks
                        // for a saved value again. A typed value is never
                        // hidden: Save would write it unseen.
                        const headerValue = header.saved && !reenterKeys && !header.value ? (
                          <Stack gap="xs">
                            {/* No box to name while the value is saved: the heading is text. */}
                            <Text role="body-strong">{valueLabel}</Text>
                            <Inline wrap>
                              <Text role="meta" inline>Saved securely</Text>
                              <Button
                                size="sm"
                                onClick={() =>
                                  update(
                                    'headers',
                                    draft.headers.map((h) =>
                                      h.slot === header.slot
                                        ? { ...h, saved: false }
                                        : h,
                                    ),
                                  )
                                }
                              >
                                Replace
                              </Button>
                            </Inline>
                          </Stack>
                        ) : (
                          <TextField
                            id={fieldId(`value-${header.slot}`)}
                            label={valueLabel}
                            type="password"
                            value={header.value}
                            autoComplete="new-password"
                            error={errors[`value-${header.slot}`]}
                            onChange={(value) =>
                              update(
                                'headers',
                                draft.headers.map((h) =>
                                  h.slot === header.slot
                                    ? { ...h, value }
                                    : h,
                                ),
                              )
                            }
                          />
                        );
                        return (
                          <Stack key={header.slot} gap="sm">
                            {keyMode === 'workspace' ? (
                              <Grid columns={{ base: 1, md: 2 }} gap="sm">
                                {headerName}
                                {headerValue}
                              </Grid>
                            ) : (
                              headerName
                            )}
                            <Inline wrap>
                              {index === draft.headers.length - 1 &&
                                addHeaderButton}
                              <Button
                                size="sm"
                                intent="quiet"
                                aria-label={`Remove header ${index + 1}`}
                                onClick={() =>
                                  update(
                                    'headers',
                                    draft.headers.filter(
                                      (h) => h.slot !== header.slot,
                                    ),
                                  )
                                }
                              >
                                Remove header
                              </Button>
                            </Inline>
                          </Stack>
                        );
                      })}
                      {draft.headers.length === 0 && addHeaderButton}
                      {draft.headers.length === 0 && errors.keyHeader && (
                        // Describes the Add header button (aria-describedby), which takes focus on a failed save.
                        <Notice tone="danger" id={fieldId('key-header-error')}>
                          {errors.keyHeader}
                        </Notice>
                      )}
                      {/* Only a shared key is typed here, so only then is there a
                          key to warn about. */}
                      {keyMode === 'workspace' && draft.headers.length > 0 && (
                        <Text role="caption">
                          Only add a key with the permissions this assistant
                          needs.
                        </Text>
                      )}
                      {keyMode === 'workspace' && draft.headers.length > 0 && (
                        <ConnectorAccessNotice kind="author" />
                      )}
                    </Stack>
                  </Disclosure>
                  {signIn === 'oauth' && (
                    <Disclosure
                      summary={
                        <>
                          <Text role="body-strong" inline>Advanced</Text>{' '}
                          <Text role="meta" inline>
                            {draft.scopes.trim() ? 'Custom scopes' : 'Default scopes'}
                          </Text>
                        </>
                      }
                      open={advancedOpen}
                      onOpenChange={setAdvancedOpen}
                    >
                      {textField(
                        'scopes',
                        'OAuth scopes (optional)',
                        'Use the server’s defaults',
                      )}
                    </Disclosure>
                  )}
                </>
              )}
            </>
          )}
          {created ? (
            <ConnectorToolPermissions
              state={toolPermissions}
              connectorName={created.name}
              isNew={false}
              landingRef={toolsStepRef}
            />
          ) : (
            !toolsForAnotherAddress &&
            // TASK-809 — no admin tool permissions for OAuth; for a new
            // connector, only once we know it won't sign in that way.
            (connector ? signIn !== 'oauth' : signInKnown && signIn !== 'oauth') && (
              <ConnectorToolPermissions
                state={toolPermissions}
                connectorName={connector?.name ?? draft.name}
                isNew={!connector}
              />
            )
          )}
          {errors.workspace && (
            <Notice tone="danger">{errors.workspace}</Notice>
          )}
          {saveError && (
            <Notice tone="danger">{saveError}</Notice>
          )}
        </Stack>
      </Fieldset>
      {connector ? (
        <SaveBar
          dirty={unsaved}
          busy={saving}
          disabled={blocked}
          onDiscard={discard}
          onSave={() => void submit()}
        />
      ) : created ? (
        // Step two: the connector already exists, so the quiet button only skips its tools (they ask first). "Cancel"
        // would promise an undo. Both buttons leave without asking.
        <FormActions
          submitLabel="Save"
          cancelLabel="Skip for now"
          onCancel={() => exit.done(doneTo)}
          busy={saving}
          disabled={toolsLoading}
        />
      ) : (
        <FormActions submitLabel="Add connector" onCancel={exit.cancel} busy={saving} disabled={blocked} />
      )}
    </Form>
  );
}
