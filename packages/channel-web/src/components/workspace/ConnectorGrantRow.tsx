/**
 * An agent asks to use a connector it doesn't have (`request_connector`), as a
 * row in Today and in its thread. `GrantRow` draws it for a `connector` grant.
 *
 * **Add** does what the agent's Connectors page does, through the same route,
 * sign-in and key form: `needs` says which. Whatever it takes, the connector is
 * on the agent before the turn is picked up again, and "it is already there" is
 * a yes like any other: somebody added it somewhere else.
 *
 *   - `nothing` — attach it.
 *   - `key` — the key form, whose save sends the keys with the attach.
 *   - `sign-in` — the provider's window. The server's callback attaches it, so
 *     nothing is attached from here; if its last message is lost, the agent's
 *     own list says whether it worked.
 *
 * SECURITY: the names are outside text. A row's title is one string, so there
 * they are cleaned to a plain line; everywhere else the connector's sits in a
 * `<bdi>`. Refusals are our sentences, never the server's.
 */
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { Button, Inline, ListRow, Notice, Stack, Text } from '@project-ax/ui';
import { ConnectorAccessNotice } from '@/components/credentials/ConnectorAccessNotice';
import { addRefusalCopy, isAlreadyAdded, sharedSignInConsent } from '@/lib/add-connector';
import { returnFocusToConsentRegion, useResolutionFocus } from '@/lib/consent-focus';
import {
  CONNECTOR_ADD_LABEL,
  GRANT_REJECT_HINT,
  GRANT_REJECT_LABEL,
  connectorDisplayName,
  connectorGrantTitle,
  grantAgentName,
} from '@/lib/grant-copy';
import { logRequestFailure, userFacingMessage } from '@/lib/http';
import { useConnector } from '@/lib/use-connector';
import { useOAuthPopup } from '@/lib/use-oauth-popup';
import { useUser } from '@/lib/user-context';
import { workspaceApi, type AgentConnectorKey } from '@/lib/workspace-api';
import type { WorkspaceGrant } from '@/lib/workspace-grant-store';
import type { GrantResume } from '@/lib/workspace-resume';
import { AddKeyDialog } from './AddKeyDialog';
import { GrantBody, StalledGrantRow, pickTurnUp, type GrantStall } from './GrantRowParts';

interface Props {
  grant: WorkspaceGrant;
  request: Extract<WorkspaceGrant['request'], { kind: 'connector' }>;
  /** The agent that asked, by name. `null` when it isn't known here. */
  agentName: string | null;
  onResolved: (key: string) => void;
  /** See `GrantRow`'s: called once the connector is on the agent. */
  onGranted: (grant: WorkspaceGrant) => Promise<GrantResume>;
}

export function ConnectorGrantRow({ grant, request, agentName, onResolved, onGranted }: Props): ReactElement {
  const { agentId } = grant;
  const { connectorId, needs } = request;
  const isAdmin = useUser()?.role === 'admin';
  const agent = grantAgentName(agentName);
  const name = connectorDisplayName(request);
  const title = connectorGrantTitle(agent, name);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stall, setStall] = useState<GrantStall | null>(null);
  /** The step between Add and adding it: the key form, or the word before a shared sign-in. */
  const [step, setStep] = useState<'key' | 'consent' | null>(null);
  const rowRef = useRef<HTMLDivElement | null>(null);

  // Do other people use this agent? A key or a sign-in put on it is then theirs
  // to use too, and both steps say so. Errs on saying it.
  const [teamAgent, setTeamAgent] = useState(true);
  useEffect(() => {
    if (needs === 'nothing') return;
    let gone = false;
    workspaceApi.connectors(agentId).then(
      (read) => {
        if (!gone) setTeamAgent(read.shared !== false);
      },
      (e: unknown) => logRequestFailure(e, 'connector-grant'),
    );
    return () => {
      gone = true;
    };
  }, [agentId, needs]);

  function leave(): void {
    returnFocusToConsentRegion(rowRef.current);
    onResolved(grant.key);
  }

  /** The connector is on the agent. Once: a sign-in can say so twice. */
  const added = useRef(false);
  async function pickUp(): Promise<void> {
    if (added.current) return;
    added.current = true;
    setBusy(true);
    setError(null);
    armForResolution();
    const outcome = await pickTurnUp(grant, onGranted);
    if (outcome === null) leave();
    else setStall(outcome);
  }

  const signIn = useOAuthPopup({
    connectorId,
    agentId,
    mode: 'add',
    serviceName: name,
    onConnected: () => void pickUp(),
    onAlreadyAdded: () => void pickUp(),
    onSettled: () => {
      workspaceApi.connectors(agentId).then(
        (read) => {
          if (read.connectors.some((c) => c.id === connectorId)) void pickUp();
        },
        (e: unknown) => logRequestFailure(e, 'connector-grant'),
      );
    },
  });

  const message = error ?? signIn.error;
  const { answerRef, armForResolution } = useResolutionFocus(
    stall !== null ? 'stalled' : message !== null ? `error:${message}` : null,
  );

  /** Attach it, with its keys if it takes any. Throws the sentence to show. */
  async function attach(keys?: AgentConnectorKey[]): Promise<void> {
    try {
      await workspaceApi.attachConnector(agentId, connectorId, keys);
    } catch (e) {
      if (isAlreadyAdded(e)) return;
      logRequestFailure(e, 'connector-grant');
      const refusal = addRefusalCopy(e, name, agent, {
        isAdmin,
        withKeys: keys !== undefined,
        startOver: `Add it from ${agent}’s settings instead.`,
      });
      throw new Error(refusal.text);
    }
  }

  async function add(): Promise<void> {
    if (needs === 'key') return setStep('key');
    if (needs === 'sign-in') return teamAgent ? setStep('consent') : signIn.start();
    setBusy(true);
    setError(null);
    try {
      await attach();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
      return;
    }
    await pickUp();
  }

  async function reject(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await workspaceApi.declineGrant(agentId, 'connector', connectorId);
      leave();
    } catch (e) {
      // The row stays: a "Not now" the server never heard comes straight back.
      setError(userFacingMessage(e, 'connector-grant'));
      setBusy(false);
    }
  }

  if (stall !== null) {
    return (
      <StalledGrantRow
        title={title}
        stall={stall}
        grantKey={grant.key}
        scopeRef={rowRef}
        answerRef={answerRef}
        onDismiss={leave}
      />
    );
  }

  return (
    <ListRow
      title={title}
      below={
        <GrantBody grantKey={grant.key} scopeRef={rowRef}>
          <Stack gap="md">
            {needs !== 'nothing' && (
              <Text role="meta" wrap="words">
                {needs === 'sign-in' ? 'You’ll sign in to' : 'You’ll add a key for'} <bdi>{name}</bdi> first.
              </Text>
            )}
            {/* The key form says this itself, right above the key. */}
            {needs !== 'key' && <ConnectorAccessNotice kind={needs === 'sign-in' ? 'sign-in' : 'attach'} />}
            {message !== null && (
              <Notice tone="danger" tabIndex={-1} ref={answerRef}>
                {message}
              </Notice>
            )}
            {signIn.busy ? (
              <Inline gap="sm" wrap>
                <Button intent="secondary" size="sm" onClick={signIn.cancel}>
                  Cancel
                </Button>
                <Text role="caption" inline>
                  Waiting for sign-in
                </Text>
              </Inline>
            ) : step === 'consent' ? (
              <Notice
                tone="info"
                action={{
                  label: 'Continue',
                  onClick: () => {
                    setStep(null);
                    armForResolution();
                    void signIn.start();
                  },
                }}
                onDismiss={() => setStep(null)}
              >
                {sharedSignInConsent(agent, name)}
              </Notice>
            ) : (
              <>
                <Inline gap="sm" wrap>
                  <Button
                    intent="primary"
                    size="sm"
                    disabled={busy}
                    onClick={() => {
                      armForResolution();
                      void add();
                    }}
                  >
                    {CONNECTOR_ADD_LABEL}
                  </Button>
                  <Button
                    intent="quiet"
                    size="sm"
                    disabled={busy}
                    onClick={() => {
                      armForResolution();
                      void reject();
                    }}
                  >
                    {GRANT_REJECT_LABEL}
                  </Button>
                </Inline>
                <Text role="caption">{GRANT_REJECT_HINT}</Text>
              </>
            )}
          </Stack>
          {step === 'key' && (
            <KeyForm
              connectorId={connectorId}
              connectorName={name}
              agentName={agent}
              teamAgent={teamAgent}
              isAdmin={isAdmin}
              onClose={() => setStep(null)}
              onSave={async (keys) => {
                await attach(keys);
                setStep(null);
                void pickUp();
              }}
            />
          )}
        </GrantBody>
      }
    />
  );
}

/** The Connectors page's key form. Mounted per opening, so no key outlives it. */
function KeyForm({
  connectorId,
  connectorName,
  agentName,
  teamAgent,
  isAdmin,
  onClose,
  onSave,
}: {
  connectorId: string;
  connectorName: string;
  agentName: string;
  teamAgent: boolean;
  isAdmin: boolean;
  onClose: () => void;
  onSave: (keys: AgentConnectorKey[]) => Promise<void>;
}): ReactElement {
  const { connector, failed, retry } = useConnector(connectorId, isAdmin);
  return (
    <AddKeyDialog
      connector={connector}
      connectorName={connectorName}
      failed={failed}
      onRetry={retry}
      agentName={agentName}
      teamAgent={teamAgent}
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      onSave={onSave}
    />
  );
}
