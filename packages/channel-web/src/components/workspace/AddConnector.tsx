/**
 * The connectors rail's Add subview (TASK-740, connectors-rail slice 7).
 *
 * "‹ Connectors", "Add a connector", one line of intro, a search box, then
 * "Available <n>" — the connectors this person may use that the agent doesn't
 * have yet. A row is the connector's NAME and one action, **Add** (product
 * owner's call: no icon tiles, no subtitles).
 *
 * THE RULE THIS FILE EXISTS TO KEEP (slice 3): Add is one step that either
 * fully happens or leaves nothing. What it does depends on the connector's
 * kind (`addActionFor`), never on anybody's saved keys or sign-ins:
 *
 *   - **Sign-in connector** — Add opens the provider's sign-in popup straight
 *     away (`mode:'add'`). The server's callback saves the sign-in on the agent
 *     AND attaches the connector, or neither, so on success this view only
 *     re-reads (`onAttached`) and never attaches anything itself. While the
 *     popup is open the row shows a spinner and **Cancel**. A failure shows
 *     fixed copy for its reason (`oauthFailureMessage`) and the row stays.
 *   - **Per-agent key connector** — Add opens the key form (`AddKeyDialog`);
 *     saving sends every key WITH the attach, in one request.
 *   - **Shared-key or no-auth connector** — Add attaches straight away, with
 *     no keys in the request at all.
 *
 * A team agent's sign-in is stored ON THE AGENT, so everyone using it acts as
 * the person who signed in. That gets the same consent line the rail's Sign in
 * again shows before the sign-in starts. Whether the agent is a team agent
 * comes from the server, on the same read as its connector list (`shared`,
 * the flag Sign in again uses too — TASK-741).
 *
 * Only an admin of the team that owns a team agent may put a sign-in or a key
 * ON it (TASK-813, `sharedCredentials` on the same read). For anyone else a
 * sign-in row says "Ask the agent’s owner to sign in" and a key row "Ask the
 * agent’s owner to add its key" instead of a button. A plain Add is unchanged.
 *
 * `@project-ax/ui` parts only (invariant #6).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import {
  Announcer,
  AsyncState,
  Button,
  Card,
  EmptyState,
  List,
  ListRow,
  Notice,
  Section,
  Stack,
  Text,
  TextField,
} from '@project-ax/ui';
import { ConnectorAccessNotice } from '@/components/credentials/ConnectorAccessNotice';
import {
  addActionFor,
  addRefusalCopy,
  availableConnectors,
  matchesQuery,
  sharedSignInConsent,
  type AddAction,
  type AddProblem,
} from '@/lib/add-connector';
import {
  getConnector,
  listConnectors,
  type Connector,
  type ConnectorSummary,
} from '@/lib/connectors';
import { logRequestFailure } from '@/lib/http';
import { useOAuthPopup } from '@/lib/use-oauth-popup';
import { useUser } from '@/lib/user-context';
import { addAgentConnector, readAgentConnectors } from '@/lib/agent-connectors';
import type { AgentConnectorKey } from '@/lib/workspace-api';
import { AddKeyDialog } from './AddKeyDialog';

interface Props {
  agentId: string;
  /** The agent's display name. */
  name: string;
  /** "‹ Connectors". */
  onBack: () => void;
  /** A connector was added. The parent returns to the list and re-reads. */
  onAttached: () => void;
}

/** `checking` until the connector's details load; `unloaded` if they didn't. */
type RowAction = AddAction | 'checking' | 'unloaded';

/** A sign-in / key row on a team agent this person may not put an account on. */
const ASK_OWNER_SIGN_IN = 'Ask the agent’s owner to sign in';
const ASK_OWNER_KEY = 'Ask the agent’s owner to add its key';

/** A fresh read that the connector's details couldn't load. */
const UNLOADED = 'Couldn’t load it';

/** Where to start over when this view is behind the connector's definition. */
const ADD_AGAIN = 'Go back and open Add again.';

export function AddConnector({ agentId, name, onBack, onAttached }: Props) {
  const isAdmin = useUser()?.role === 'admin';
  const [query, setQuery] = useState('');
  const [load, setLoad] = useState<'loading' | 'ok' | 'failed'>('loading');
  const [available, setAvailable] = useState<ConnectorSummary[]>([]);
  const [actions, setActions] = useState<Record<string, RowAction>>({});
  // Each row's full record, once loaded: the key form needs its slots.
  const [details, setDetails] = useState<Record<string, Connector>>({});
  const [problems, setProblems] = useState<Record<string, AddProblem>>({});
  const [attaching, setAttaching] = useState<ReadonlySet<string>>(new Set());
  const [keying, setKeying] = useState<Connector | null>(null);
  // Until the read lands no row is drawn, so this default is never shown;
  // it errs on asking.
  const [teamAgent, setTeamAgent] = useState(true);
  // TASK-813 — may put a sign-in or key ON this (team) agent. Errs on not offering.
  const [sharedCredentials, setSharedCredentials] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // Only the newest load lands, and nothing lands after unmount.
  const scope = useRef(0);

  useEffect(() => {
    const id = ++scope.current;
    const base = isAdmin ? '/admin/connectors' : '/settings/connectors';
    setLoad('loading');
    setActions({});
    setDetails({});
    setProblems({});
    void (async () => {
      try {
        const [catalog, effective] = await Promise.all([
          listConnectors(base),
          readAgentConnectors(agentId),
        ]);
        if (scope.current !== id) return;
        const list = availableConnectors(
          catalog,
          new Set(effective.connectors.map((c) => c.id)),
        );
        setTeamAgent(effective.shared !== false);
        setSharedCredentials(effective.sharedCredentials === true);
        setAvailable(list);
        setActions(Object.fromEntries(list.map((c) => [c.id, 'checking' as const])));
        setLoad('ok');
        await Promise.all(
          list.map(async (c) => {
            let action: RowAction;
            try {
              const full = await getConnector(c.id, base);
              if (scope.current !== id) return;
              setDetails((prev) => ({ ...prev, [c.id]: full }));
              action = addActionFor(full);
            } catch (e) {
              // Never a guess: without its details we can't tell a sign-in
              // from a key from a plain Add, so the row offers nothing.
              logRequestFailure(e, 'add-connector');
              action = 'unloaded';
            }
            if (scope.current !== id) return;
            setActions((prev) => ({ ...prev, [c.id]: action }));
          }),
        );
      } catch (e) {
        if (scope.current !== id) return;
        logRequestFailure(e, 'add-connector');
        setLoad('failed');
      }
    })();
    return () => {
      scope.current += 1;
    };
  }, [agentId, isAdmin, attempt]);

  // A sign-in's success message can be lost (the popup closed as the
  // callback finished), yet the server's callback attached it. So when a
  // sign-in settles, quietly re-read the agent's connectors: one that IS on
  // the agent now counts as added. A failed re-read changes nothing (logged).
  // After `onAttached` this view unmounts, so a late answer lands nowhere.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const recheckAdded = useCallback(
    async (connectorId: string) => {
      try {
        const effective = await readAgentConnectors(agentId);
        if (!mounted.current) return;
        if (effective.connectors.some((c) => c.id === connectorId)) onAttached();
      } catch (e) {
        logRequestFailure(e, 'add-connector');
      }
    },
    [agentId, onAttached],
  );

  const setProblem = (id: string, problem: AddProblem | null) =>
    setProblems((prev) => {
      const next = { ...prev };
      if (problem === null) delete next[id];
      else next[id] = problem;
      return next;
    });

  /** A shared-key or no-auth Add: attach, with no keys in the request. */
  const attach = useCallback(
    async (c: ConnectorSummary) => {
      setProblem(c.id, null);
      setAttaching((prev) => new Set(prev).add(c.id));
      try {
        await addAgentConnector(agentId, c.id);
        onAttached();
      } catch (e) {
        logRequestFailure(e, 'add-connector');
        setProblem(c.id, addRefusalCopy(e, c.name, name, { isAdmin, withKeys: false, startOver: ADD_AGAIN }));
      } finally {
        setAttaching((prev) => {
          const next = new Set(prev);
          next.delete(c.id);
          return next;
        });
      }
    },
    [agentId, name, onAttached, isAdmin],
  );

  /** A per-agent key Add: the keys ride with the attach. Throws copy on refusal. */
  const attachWithKeys = useCallback(
    async (c: Connector, keys: AgentConnectorKey[]) => {
      try {
        await addAgentConnector(agentId, c.id, keys);
      } catch (e) {
        logRequestFailure(e, 'add-connector');
        throw new Error(addRefusalCopy(e, c.name, name, { isAdmin, withKeys: true, startOver: ADD_AGAIN }).text);
      }
      setKeying(null);
      onAttached();
    },
    [agentId, name, onAttached, isAdmin],
  );

  const shown = useMemo(
    () => available.filter((c) => matchesQuery(c, query)),
    [available, query],
  );

  const emptyTitle =
    available.length === 0
      ? `${name} already has every connector you can add.`
      : 'Nothing matches that search.';
  const empty = load === 'ok' && shown.length === 0;

  return (
    <>
      <Section
        title="Add a connector"
        back={{ label: 'Connectors', onBack }}
        description={`Pick one your workspace offers. If it needs a sign-in or a key, we add it to ${name} once that’s done.`}
      >
        <TextField
          type="search"
          icon={Search}
          label="Search connectors"
          hideLabel
          placeholder="Search connectors"
          value={query}
          onChange={setQuery}
        />
        <Section
          title={
            <>
              Available
              {load === 'ok' && (
                <>
                  {' '}
                  <Text role="meta" inline>
                    {String(shown.length)}
                  </Text>
                </>
              )}
            </>
          }
        >
          {load === 'loading' && (
            <AsyncState status="loading" skeleton="rows" loadingLabel="Loading connectors to add" />
          )}
          {load === 'failed' && (
            <AsyncState
              status="error"
              skeleton="rows"
              loadingLabel="Loading connectors to add"
              error={{
                message: 'We couldn’t load what your workspace offers just now.',
                onRetry: () => setAttempt((n) => n + 1),
              }}
            />
          )}
          {/* One live region that stays mounted, so an empty result is announced as the search narrows. */}
          <Announcer>{empty ? emptyTitle : ''}</Announcer>
          {/* Every available row stays MOUNTED and a search only hides it: a row
              owns its in-flight sign-in, and unmounting it would quietly cancel
              one the person is still finishing in the popup. */}
          {load === 'ok' && (
            <Card flush>
              {available.length > 0 && (
                <List label={`Connectors ${name} can add`}>
                  {available.map((c) => (
                    <AvailableRow
                      key={c.id}
                      hidden={!matchesQuery(c, query)}
                      connector={c}
                      agentId={agentId}
                      agentName={name}
                      action={actions[c.id] ?? 'checking'}
                      attaching={attaching.has(c.id)}
                      problem={problems[c.id] ?? null}
                      teamAgent={teamAgent}
                      canSetCredential={!teamAgent || sharedCredentials}
                      // The callback already added it: re-read, never attach here.
                      onSignedIn={onAttached}
                      onSignInSettled={() => void recheckAdded(c.id)}
                      onAddKey={() => {
                        const full = details[c.id];
                        if (full === undefined) return;
                        setProblem(c.id, null);
                        setKeying(full);
                      }}
                      onAdd={() => void attach(c)}
                    />
                  ))}
                </List>
              )}
              {shown.length === 0 && <EmptyState title={emptyTitle} />}
            </Card>
          )}
        </Section>
        <ConnectorAccessNotice kind="attach" />
        <Text role="caption">Don’t see the one you need? Ask a workspace admin to set it up.</Text>
      </Section>
      {keying !== null && (
        <AddKeyDialog
          connector={keying}
          agentName={name}
          teamAgent={teamAgent}
          open
          onOpenChange={(open) => {
            if (!open) setKeying(null);
          }}
          onSave={(keys) => attachWithKeys(keying, keys)}
        />
      )}
    </>
  );
}

function AvailableRow({
  hidden,
  connector,
  agentId,
  agentName,
  action,
  attaching,
  problem,
  teamAgent,
  canSetCredential,
  onSignedIn,
  onSignInSettled,
  onAddKey,
  onAdd,
}: {
  hidden: boolean;
  connector: ConnectorSummary;
  agentId: string;
  agentName: string;
  action: RowAction;
  attaching: boolean;
  problem: AddProblem | null;
  teamAgent: boolean;
  /** TASK-813 — false: a team agent this person may not put a sign-in or key on. */
  canSetCredential: boolean;
  onSignedIn: () => void;
  /** The sign-in ended without a cancel, whatever the popup said. */
  onSignInSettled: () => void;
  onAddKey: () => void;
  onAdd: () => void;
}) {
  const [consenting, setConsenting] = useState(false);
  const signIn = useOAuthPopup({
    connectorId: connector.id,
    agentId,
    mode: 'add',
    serviceName: connector.name,
    onConnected: onSignedIn,
    onSettled: onSignInSettled,
  });
  const pending = signIn.busy;

  let control: React.ReactNode;
  if (pending) {
    control = (
      <Button intent="quiet" size="sm" onClick={signIn.cancel}>
        Cancel
      </Button>
    );
  } else if (attaching) {
    control = (
      <Button intent="secondary" size="sm" busy disabled aria-label={`Adding ${connector.name}`}>
        Add
      </Button>
    );
  } else if (problem !== null && problem.retry) {
    // A plain Retry of the same Add — only ever a no-keys Add (a key Add's
    // failure stays in its form).
    control = (
      <Button intent="secondary" size="sm" onClick={onAdd}>
        Try again
      </Button>
    );
  } else if (action === 'checking') {
    control = (
      <Button intent="secondary" size="sm" busy disabled aria-label={`Checking ${connector.name}`}>
        Add
      </Button>
    );
  } else if (action === 'unloaded') {
    control = (
      <Text role="caption" inline>
        {UNLOADED}
      </Text>
    );
  } else if ((action === 'sign-in' || action === 'key') && !canSetCredential) {
    control = (
      <Text role="caption" inline>
        {action === 'sign-in' ? ASK_OWNER_SIGN_IN : ASK_OWNER_KEY}
      </Text>
    );
  } else {
    control = (
      <Button
        intent="secondary"
        size="sm"
        aria-label={`Add — ${connector.name}`}
        disabled={consenting}
        onClick={() => {
          if (action === 'sign-in') {
            if (teamAgent) setConsenting(true);
            else void signIn.start();
          } else if (action === 'key') onAddKey();
          else onAdd();
        }}
      >
        Add
      </Button>
    );
  }

  const message = problem?.text ?? signIn.error;
  // A filtered-out row draws nothing, but THIS component stays mounted: it owns an in-flight sign-in (see the
  // note at the list), so only the markup goes, never the state.
  if (hidden) return null;
  return (
    <ListRow
      title={connector.name}
      meta={
        <Text inline role="meta" live="polite" {...(pending ? { spoken: `Waiting for sign-in to ${connector.name}` } : {})}>
          {pending ? 'Waiting for sign-in' : ''}
        </Text>
      }
      trailing={control}
      below={
        <Stack gap="sm">
          {consenting && !pending && (
            <Notice
              tone="info"
              action={{
                label: 'Continue',
                onClick: () => {
                  setConsenting(false);
                  void signIn.start();
                },
              }}
              onDismiss={() => setConsenting(false)}
            >
              {sharedSignInConsent(agentName, connector.name)}
            </Notice>
          )}
          {message !== null && <Notice tone="danger">{message}</Notice>}
        </Stack>
      }
    />
  );
}
