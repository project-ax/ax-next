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
 * SECURITY: the names are outside text, so each is cleaned to one plain line
 * before it is used. The title, the refusals and the word before a shared sign-in
 * (`sharedSignInConsent`) are strings built from that line. The key form reads the
 * connector's stored name for itself and cleans it the same way (`AddKeyDialog`).
 * Only "You'll sign in to …" and "You'll add a key for …" also set the
 * connector's name apart in a `<bdi>`.
 * Refusals are our sentences, never the server's.
 *
 * THE CARD IS SHORT: a question, what comes first, one line on what a yes
 * means, and the full notice folded away. The key form and the Connectors page
 * show that notice in full.
 *
 * It can be on screen after it was answered somewhere else. A list read that
 * finds the connector takes the row away (`readAgentConnectors`), except while
 * this row's own Add is under way: it still has to say how that ended.
 */
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { Button, Disclosure, Inline, ListRow, Notice, Stack, Text } from '@project-ax/ui';
import { ConnectorAccessNotice } from '@/components/credentials/ConnectorAccessNotice';
import { addRefusalCopy, isAlreadyAdded, sharedSignInConsent } from '@/lib/add-connector';
import { addAgentConnector, readAgentConnectors } from '@/lib/agent-connectors';
import { CONNECTOR_ACCESS_IN_SHORT, CONNECTOR_ACCESS_MORE } from '@/lib/connector-access-copy';
import { returnFocusToConsentRegion, useResolutionFocus } from '@/lib/consent-focus';
import {
  CONNECTOR_ADD_LABEL,
  GRANT_REJECT_HINT,
  GRANT_REJECT_LABEL,
  connectorDisplayName,
  connectorGrantTitle,
  grantAgentName,
  grantLanded,
} from '@/lib/grant-copy';
import { HttpError, logRequestFailure, userFacingMessage } from '@/lib/http';
import { useConnector } from '@/lib/use-connector';
import { useOAuthPopup } from '@/lib/use-oauth-popup';
import { useUser } from '@/lib/user-context';
import { workspaceApi, type AgentConnectorKey } from '@/lib/workspace-api';
import { workspaceGrantActions, type WorkspaceGrant } from '@/lib/workspace-grant-store';
import type { ResumeGrant } from '@/lib/workspace-resume';
import { AddKeyDialog } from './AddKeyDialog';
import { GrantBody, StalledGrantRow, pickTurnUp, type GrantStall } from './GrantRowParts';

interface Props {
  grant: WorkspaceGrant;
  request: Extract<WorkspaceGrant['request'], { kind: 'connector' }>;
  /** The agent that asked, by name. `null` when it isn't known here. */
  agentName: string | null;
  onResolved: (key: string) => void;
  /** See `GrantRow`'s: called once the connector is on the agent. */
  onGranted: ResumeGrant;
}

export function ConnectorGrantRow({ grant, request, agentName, onResolved, onGranted }: Props): ReactElement {
  const { agentId } = grant;
  const { connectorId, needs } = request;
  const isAdmin = useUser()?.role === 'admin';
  const agent = grantAgentName(agentName);
  const name = connectorDisplayName(request);
  const title = connectorGrantTitle(agent, name);

  /** What this row is in the middle of: adding it, picking the turn up now that it is added, or a "Not now". */
  const [doing, setDoing] = useState<'add' | 'pick-up' | 'decline' | null>(null);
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
    readAgentConnectors(agentId).then(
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

  /** Lets a list read take the row away again. Set from Add on: see the file comment. */
  const letGo = useRef<(() => void) | null>(null);
  /** The connector is on the agent. Once: a sign-in can say so twice. */
  const added = useRef(false);
  /** `alreadyThere`: it was before this Add, as far as we can tell. */
  async function pickUp(alreadyThere: boolean): Promise<void> {
    if (added.current) return;
    added.current = true;
    setDoing('pick-up');
    setError(null);
    armForResolution();
    const outcome = await pickTurnUp(() => onGranted(grant), alreadyThere);
    if (outcome === null) leave();
    else setStall(outcome);
  }

  // Leaving the page mid-answer: once the connector is on, the question must
  // not be there to ask again on the way back.
  const onLeavePage = useRef<() => void>(() => undefined);
  onLeavePage.current = () => {
    letGo.current?.();
    if (added.current) onResolved(grant.key);
  };
  useEffect(() => () => onLeavePage.current(), []);

  const signIn = useOAuthPopup({
    connectorId,
    agentId,
    mode: 'add',
    serviceName: name,
    onConnected: () => void pickUp(false),
    onAlreadyAdded: () => void pickUp(true),
    onSettled: () => {
      readAgentConnectors(agentId).then(
        (read) => {
          // The list doesn't say who added it, so it isn't claimed as this sign-in's.
          if (read.connectors.some((c) => c.id === connectorId)) void pickUp(true);
        },
        (e: unknown) => logRequestFailure(e, 'connector-grant'),
      );
    },
  });

  const message = error ?? signIn.error;
  const { answerRef, armForResolution } = useResolutionFocus(
    stall !== null ? 'stalled' : message !== null ? `error:${message}` : null,
  );

  /**
   * Attach it, with its keys if it takes any. Answers whether the agent already
   * had it. Throws the sentence to show.
   */
  async function attach(keys?: AgentConnectorKey[]): Promise<boolean> {
    try {
      return !(await addAgentConnector(agentId, connectorId, keys));
    } catch (e) {
      if (isAlreadyAdded(e)) return true;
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
    letGo.current ??= workspaceGrantActions.answering(grant.key);
    if (needs === 'key') return setStep('key');
    if (needs === 'sign-in') return teamAgent ? setStep('consent') : signIn.start();
    setDoing('add');
    setError(null);
    let alreadyThere: boolean;
    try {
      alreadyThere = await attach();
    } catch (e) {
      setError((e as Error).message);
      setDoing(null);
      return;
    }
    await pickUp(alreadyThere);
  }

  async function reject(): Promise<void> {
    setDoing('decline');
    setError(null);
    try {
      await workspaceApi.declineGrant(agentId, 'connector', connectorId);
      leave();
    } catch (e) {
      // 404: the server has no such question any more, so there is nothing to turn down.
      if (e instanceof HttpError && e.status === 404) return leave();
      // The row stays: a "Not now" the server never heard comes straight back.
      setError(userFacingMessage(e, 'connector-grant'));
      setDoing(null);
    }
  }

  if (stall !== null) {
    return (
      <StalledGrantRow
        title={title}
        landed={grantLanded(request)}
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
            <Stack gap="xs">
              {needs !== 'nothing' && doing !== 'pick-up' && (
                <Text role="meta" wrap="words">
                  {needs === 'sign-in' ? 'You’ll sign in to' : 'You’ll add a key for'} <bdi>{name}</bdi> first.
                </Text>
              )}
              <Text role="meta" wrap="words">
                {CONNECTOR_ACCESS_IN_SHORT}
              </Text>
              <Disclosure summary={CONNECTOR_ACCESS_MORE}>
                <ConnectorAccessNotice kind={needs === 'nothing' ? 'attach' : needs} />
              </Disclosure>
            </Stack>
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
                    busy={doing === 'add' || doing === 'pick-up'}
                    disabled={doing === 'decline'}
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
                    disabled={doing !== null}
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
                const alreadyThere = await attach(keys);
                setStep(null);
                void pickUp(alreadyThere);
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
