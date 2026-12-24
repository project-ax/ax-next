/**
 * A capability grant, as a row in the Today queue (TASK-350).
 *
 * WHY NOT `components/PermissionCard.tsx`. That card was chat's — it mounted
 * above chat's composer — and TASK-360 deleted it with the rest of the chat
 * tree. Mounting it here would have tied the surviving surface to the
 * retiring one. What the two shared, the words, lives in `@/lib/grant-copy`,
 * which this file still imports.
 *
 * WHY IT IS A ROW AND NOT A CARD. It is a `ListRow` in Today's list (its title is the row, the rest sits under it),
 * next to `DecisionRow`. A `Card` inside that list would read as a
 * different kind of object; it is the same kind of object — something waiting
 * on a person — so it gets the same frame.
 *
 * THE GRANT/DECISION DISTINCTION STAYS (2026-09-12). A grant is durable and
 * agent-scoped and carries no recorded call; a `Decision` is a one-shot outward
 * action with a verbatim call and a freshness guard. Two types, two rows, one
 * list. Sharing a queue is not collapsing them, which is why this is its own
 * component and not a `kind` branch inside `DecisionRow`.
 *
 * TWO KINDS, TWO ROWS: a blocked site is drawn here, a connector the agent
 * asked to use by `ConnectorGrantRow`.
 *
 * WHERE FOCUS GOES WHEN IT IS ANSWERED (TASK-427). Two different answers,
 * because this row has two different endings.
 *
 *   - It says something back — the POST failed (or, for a connector, the grant
 *     landed and the agent did not restart) — and that sentence takes focus,
 *     exactly as a decision's receipt does.
 *   - It simply GOES. "Not now", and every successful Allow (which also says
 *     so, in a toast — for "Always", including whether the site was kept;
 *     TASK-1212), remove the row outright; there
 *     is nothing left inside it to focus, and the browser's answer to that is
 *     `<body>`. So focus goes up to the
 *     surface's `data-consent-region` first, while this node is still in the
 *     document. `lib/consent-focus.ts` carries the argument.
 */
import { useRef, useState, type ReactElement } from 'react';
import { returnFocusToConsentRegion, useResolutionFocus } from '@/lib/consent-focus';
import { grantHost, type HostGrantOutcome } from '@/lib/credentials';
import {
  GRANT_REJECT_HINT,
  GRANT_REJECT_LABEL,
  HOST_ALLOW_ALWAYS_LABEL,
  HOST_ALLOW_ONCE_LABEL,
  HOST_ALLOWED_DETAIL,
  HOST_ALLOWED_TITLE,
  HOST_ALLOWING_LABEL,
  HOST_ENDED_DETAIL,
  HOST_ENDED_TITLE,
  HOST_FOR_NOW_TITLE,
  HOST_LIST_FULL_DETAIL,
  HOST_NOT_KEPT_DETAIL,
  HOST_WALL_EXPLANATION,
  hostGrantTitle,
} from '@/lib/grant-copy';
import { userFacingMessage } from '@/lib/http';
import {
  Button,
  Inline,
  ListRow,
  Notice,
  Stack,
  Text,
  toast,
} from '@project-ax/ui';
import type { WorkspaceGrant } from '@/lib/workspace-grant-store';
import type { ResumeGrant } from '@/lib/workspace-resume';
import { ConnectorGrantRow } from './ConnectorGrantRow';
import { GrantBody } from './GrantRowParts';

interface Props {
  grant: WorkspaceGrant;
  /**
   * The agent that raised it, by name. `null` when the surface doesn't know it.
   * A connector's question says it; a site's doesn't name the agent.
   */
  agentName: string | null;
  /** The grant is answered or turned down: drop the row. */
  onResolved: (key: string) => void;
  /**
   * The capability has just been granted — pick the stopped agent back up
   * (TASK-374). Resolves `true` when the interrupted turn was re-issued and
   * `false` when it was not, which is the difference between dropping this row
   * and turning it into a sentence that says so.
   *
   * MUST NOT REJECT. Every failure is a `false`, because by the time this is
   * called the capability has already been granted, and a rejection would be
   * reported to the person as the connection failing — the one thing it did
   * not do. `lib/workspace-resume.ts` says the same from its own side.
   *
   * WHY IT LIVES ON THE PRIMITIVE and not on the two surfaces that draw it.
   * This row is what Today and the agent's thread SHARE, and answering a grant
   * has to mean the same thing in both; wiring the resume into one of them is
   * the drift a shared component exists to prevent. It is also the only code
   * that knows a grant was APPROVED rather than turned down: `onResolved` fires
   * for both, so a caller keying off that alone would restart an agent whose
   * answer was "not now".
   *
   * REQUIRED, and not optional-with-a-no-op default. A missing resume is
   * exactly the silence this task is about, and a default would let the next
   * render site reintroduce it without writing a line of code. Fires for a
   * `connector` only: a `host` grant widens the LIVE session allowlist
   * and holds nothing, so there is nothing to resume. The person asks again, and
   * the runner opens that turn by telling the agent the host is now allowed
   * (TASK-1199).
   */
  onGranted: ResumeGrant;
}

/**
 * What the toast says as a host row leaves. "Just this once" says whether the
 * live session took the site. "Always" says whether it was KEPT for the
 * agent's later sessions (TASK-1212): "Site allowed" only when it was, and
 * otherwise how far the Allow got, plus why when the agent's list is full.
 * The copy, and the rules it keeps, are in `lib/grant-copy.ts`.
 */
function hostAllowToast(
  persist: boolean,
  outcome: HostGrantOutcome,
): { title: string; description: string } {
  const allowed = { title: HOST_ALLOWED_TITLE, description: HOST_ALLOWED_DETAIL };
  const ended = { title: HOST_ENDED_TITLE, description: HOST_ENDED_DETAIL };
  if (!persist) return outcome.added ? allowed : ended;
  if (outcome.kept === true) return allowed;
  if (outcome.full === true) {
    return {
      title: outcome.added ? HOST_FOR_NOW_TITLE : HOST_ENDED_TITLE,
      description: HOST_LIST_FULL_DETAIL,
    };
  }
  return outcome.added ? { title: HOST_FOR_NOW_TITLE, description: HOST_NOT_KEPT_DETAIL } : ended;
}

export function GrantRow({ grant, agentName, onResolved, onGranted }: Props): ReactElement {
  const { request } = grant;
  return request.kind === 'connector' ? (
    <ConnectorGrantRow
      grant={grant}
      request={request}
      agentName={agentName}
      onResolved={onResolved}
      onGranted={onGranted}
    />
  ) : (
    <HostGrantRow grant={grant} request={request} onResolved={onResolved} />
  );
}

function HostGrantRow({
  grant,
  request,
  onResolved,
}: Pick<Props, 'grant' | 'onResolved'> & {
  request: Extract<WorkspaceGrant['request'], { kind: 'host' }>;
}): ReactElement {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /*
    The row's own node, read while it is still mounted so `closest` can find
    the consent region above it.
  */
  const rowRef = useRef<HTMLDivElement | null>(null);
  // The ending that leaves a sentence behind rather than an empty space. Keyed
  // on the text so a SECOND failure after a retry lands too, rather than only
  // the first — see `useResolutionFocus`.
  const { answerRef, armForResolution } = useResolutionFocus(
    error !== null ? `error:${error}` : null,
  );

  /**
   * The row is about to be removed. Hand focus to the region that outlives it
   * BEFORE saying so, because `closest` cannot walk up from a detached node.
   *
   * It is also all "Not now" does here, and that is a decision (TASK-444),
   * where a connector's "Not now" is recorded on the server. A host wall is
   * turn-scoped and `chunk-buffer.ts`'s `pendingGrantsForUser` deliberately
   * does not enumerate it, so this refusal cannot be replayed at all — there is
   * nothing to suppress. Recording it would be actively wrong: the next session
   * that hits the same wall is a genuinely NEW need, and an old "not now" must
   * not answer it while nobody is looking.
   */
  function resolveAndReturnFocus(): void {
    returnFocusToConsentRegion(rowRef.current);
    onResolved(grant.key);
  }

  async function allow(persist: boolean): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const outcome = await grantHost({
        sessionId: request.sessionId,
        host: request.host,
        persist,
        // "Always" names the agent, so the site can still be kept when the
        // session has already ended (TASK-1212). The server trusts it only
        // after checking this person may use that agent, and ignores it while
        // the session is live. "Just this once" has nothing to keep.
        ...(persist ? { agentId: grant.agentId } : {}),
      });
      // The row goes either way; the toast says which it was. An answer we
      // could not read (`null`) says nothing rather than guess.
      if (outcome !== null) toast.show(hostAllowToast(persist, outcome));
      resolveAndReturnFocus();
    } catch (err) {
      // Never the status, never the path — those go to the console.
      setError(userFacingMessage(err, 'grant-row'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ListRow
      title={hostGrantTitle(request)}
      below={
        <GrantBody grantKey={grant.key} scopeRef={rowRef}>
          <Stack gap="md">
            <Text role="meta" wrap="words">
              {HOST_WALL_EXPLANATION}
            </Text>
            {/*
              THE HOST, WHOLE, AS CODE. The model chose it, and it is the
              thing being allowed, so every character of it is on screen and
              none of it is in an attribute (`data-testid` aside). It was a
              badge, which cut a long name off at one line and copied it into
              `title`. Code wraps anywhere, so a long one breaks across lines
              inside the row instead of pushing the row wider.
            */}
            <Text role="code">{request.host}</Text>
            {/*
              THE FAILURE IS ITS OWN LANDING. The danger `Notice` is the row's one
              alert, so it says what went wrong as it mounts, and `answerRef` puts
              focus on those same words: focusable by code, never a Tab stop,
              outlined on keyboard focus. Its alert role stays on, unlike a
              decision's notice: a grant has no other voice that would say it.
            */}
            {error !== null && (
              <Notice tone="danger" tabIndex={-1} ref={answerRef}>
                {error}
              </Notice>
            )}
            <Inline gap="sm" wrap>
              <Button
                intent="primary"
                size="sm"
                disabled={busy}
                onClick={() => {
                  armForResolution();
                  void allow(false);
                }}
              >
                {busy ? HOST_ALLOWING_LABEL : HOST_ALLOW_ONCE_LABEL}
              </Button>
              <Button
                intent="secondary"
                size="sm"
                disabled={busy}
                onClick={() => {
                  armForResolution();
                  void allow(true);
                }}
              >
                {HOST_ALLOW_ALWAYS_LABEL}
              </Button>
              {/*
                No `armForResolution` on this one, unlike its two neighbours: it
                cannot fail, so there is never an answer to land on.
              */}
              <Button intent="quiet" size="sm" disabled={busy} onClick={resolveAndReturnFocus}>
                {GRANT_REJECT_LABEL}
              </Button>
            </Inline>
            {/* True here too — see `GRANT_REJECT_HINT`. */}
            <Text role="caption">{GRANT_REJECT_HINT}</Text>
          </Stack>
        </GrantBody>
      }
    />
  );
}
