/**
 * A capability grant, as a row in the Today queue (TASK-350).
 *
 * WHY NOT `components/PermissionCard.tsx`. That card was chat's — it mounted
 * above chat's composer — and TASK-360 deleted it with the rest of the chat
 * tree. Mounting it here would have tied the surviving surface to the
 * retiring one. What the two shared — the words, and where a key is written —
 * lives in `@/lib/grant-copy` and `@/lib/grant-destinations`, which this file
 * still imports.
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
 * WHERE FOCUS GOES WHEN IT IS ANSWERED (TASK-427). Two different answers,
 * because this row has two different endings.
 *
 *   - It says something back — the grant landed and the agent did not restart,
 *     or the POST failed — and that sentence takes focus, exactly as a
 *     decision's receipt does.
 *   - It simply GOES. "Not now" on a host grant, and every successful resolve
 *     (a host Allow also says so, in a toast — for "Always", including whether
 *     the site was kept; TASK-1212), remove the row outright; there
 *     is nothing left inside it to focus, and the browser's answer to that is
 *     `<body>`. So focus goes up to the
 *     surface's `data-consent-region` first, while this node is still in the
 *     document. `lib/consent-focus.ts` carries the argument.
 */
import { useRef, useState, type ReactElement } from 'react';
import { ConnectorAccessNotice } from '@/components/credentials/ConnectorAccessNotice';
import { GrantScope } from '@/composites/GrantScope';
import { returnFocusToConsentRegion, useResolutionFocus } from '@/lib/consent-focus';
import {
  grantHost,
  setDestinationCredential,
  type HostGrantOutcome,
} from '@/lib/credentials';
import {
  AUTHORED_SKILL_WARNING,
  GRANT_CONNECT_LABEL,
  GRANT_CONNECTING_LABEL,
  GRANT_REASSURANCE,
  GRANT_NO_CONVERSATION,
  GRANT_NOT_RESUMED,
  GRANT_NOT_RESUMED_BUSY,
  GRANT_NOT_RESUMED_DISMISS,
  GRANT_NOT_RESUMED_ELSEWHERE,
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
  KEY_SAFETY,
  PACKAGES_LINE,
  REACH_LEAD_IN,
  SLOT_HINT,
  connectorSetupHint,
  grantDescription,
  grantPackagesVisible,
  grantTitle,
} from '@/lib/grant-copy';
import { accountOrSkillDestination, connectorServiceOf } from '@/lib/grant-destinations';
import { slotAccount } from '@/lib/grant-shape';
import { humanizeId, humanizeSlotLabel } from '@/lib/humanize';
import { HttpError, httpFetch, userFacingMessage } from '@/lib/http';
import {
  Button,
  CustomSection,
  Inline,
  ListRow,
  Notice,
  Stack,
  StatusBadge,
  Text,
  TextField,
  toast,
} from '@project-ax/ui';
import { cn } from '@/lib/utils';
import { workspaceApi } from '@/lib/workspace-api';
import type { WorkspaceGrant } from '@/lib/workspace-grant-store';
import type { GrantResume } from '@/lib/workspace-resume';
import {
  clearGrantDraft,
  getGrantDraft,
  setGrantDraftValue,
} from '@/lib/workspace-grant-drafts';

interface Props {
  grant: WorkspaceGrant;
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
   * render site reintroduce it without writing a line of code. Fires only for
   * `skill`: a `host` grant widens the LIVE session allowlist and holds
   * nothing, so there is nothing to resume. The person asks again, and the
   * runner opens that turn by telling the agent the host is now allowed
   * (TASK-1199).
   */
  onGranted: (grant: WorkspaceGrant) => Promise<GrantResume>;
}

type GrantSlot = Extract<WorkspaceGrant['request'], { kind: 'skill' }>['slots'][number];

/**
 * A connector key the agent doesn't have yet. Nobody types one on this card
 * (slice 5): it's the agent's or the workspace's, added with the connector.
 */
function missingConnectorKey(s: GrantSlot): boolean {
  return s.haveExisting !== true && connectorServiceOf(s) !== undefined;
}

/**
 * Slots the person still has to fill — the vaulted ones need no input, and a
 * missing connector key is not theirs to fill.
 */
function blankSlots(slots: readonly GrantSlot[]): string[] {
  return slots
    .filter((s) => s.haveExisting !== true && connectorServiceOf(s) === undefined)
    .map((s) => s.slot);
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

export function GrantRow({
  grant,
  onResolved,
  onGranted,
}: Props): ReactElement {
  // The conversation is recorded on the grant when the frame arrives: Today can
  // hold grants from several agents, so the row cannot work it out from context.
  const { request, conversationId } = grant;
  /**
   * Seeded from the durable draft (TASK-389), not blank — a half-typed key must
   * survive this component unmounting and a fresh instance taking its place,
   * which is exactly what happens on a tab switch or a route change (see
   * `workspace-grant-drafts.ts` for which of those actually reproduce). `values`
   * itself stays local `useState`: it is the fast path for this render, and
   * `workspace-grant-drafts.ts` is what outlives it.
   */
  const [values, setValues] = useState<Record<string, string>>(() =>
    getGrantDraft(grant.key),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /**
   * The grant was applied and the agent did not start again (TASK-374).
   *
   * A THIRD outcome, not an error: `error` above means the grant did not land
   * and the buttons are still worth pressing, and this means it DID land and
   * they are not. Rendering it through `error` would put "Connect" under a
   * sentence saying we already had, and re-pressing it would post a second
   * decision for a capability the person already owns.
   */
  // Set when the grant landed and the agent did not pick up again; which
  // sentence the row says depends on where the conversation takes messages.
  const [stalled, setStalled] = useState<false | 'here' | 'elsewhere' | 'busy'>(false);
  /*
    The row's own node, read while it is still mounted so `closest` can find
    the consent region above it. Every branch below hangs it on its root.
  */
  const rowRef = useRef<HTMLDivElement | null>(null);
  // The two endings that leave a sentence behind rather than an empty space.
  // Keyed on the text so a SECOND failure after a retry lands too, rather than
  // only the first — see `useResolutionFocus`.
  const { answerRef, armForResolution } = useResolutionFocus(
    stalled ? 'stalled' : error !== null ? `error:${error}` : null,
  );

  /**
   * The row is about to be removed. Hand focus to the region that outlives it
   * BEFORE saying so, because `closest` cannot walk up from a detached node.
   */
  function resolveAndReturnFocus(): void {
    returnFocusToConsentRegion(rowRef.current);
    onResolved(grant.key);
  }

  const slots = request.kind === 'host' ? [] : request.slots;
  const needed = blankSlots(slots);
  const allSlotsFilled = needed.every((s) => (values[s] ?? '').trim().length > 0);

  /**
   * "Not now" — and it means two different things, because the question comes
   * back from two different places (TASK-444).
   *
   * THIS USED TO BE PURELY LOCAL, on the reasoning that "the wall already
   * holds, and a grant that was never given needs no revoking". Both halves
   * are true and the conclusion was wrong. The pending card lives on the
   * SERVER: `GET /api/workspace/grants` re-reads it on every workspace mount,
   * so a refusal that never left the browser came straight back on the next
   * reload, re-asking a question the person had already answered — and the
   * only way to discover that was to reload and watch it happen.
   *
   * So a `skill` refusal is RECORDED. It is a deferral, not a
   * dismissal: the marker stops the replay, and a grant the agent raises again
   * because it genuinely needs it outranks the marker and comes back. Need
   * brings the question back; the clock never does. `GRANT_REJECT_HINT` is
   * that promise in words, which is why it is drawn under the button.
   *
   * A `host` refusal STAYS purely local, and that is a decision rather than
   * the old path surviving by accident. A host wall is turn-scoped and
   * `chunk-buffer.ts`'s `pendingGrantsForUser` deliberately does not enumerate
   * it, so this refusal cannot be replayed at all — there is nothing to
   * suppress. Recording it would be actively wrong: the next session that hits
   * the same wall is a genuinely NEW need, and an old "not now" must not
   * answer it while nobody is looking.
   */
  async function reject(): Promise<void> {
    /*
      THE HALF-TYPED KEY GOES FIRST, and unconditionally. TASK-389 made the
      draft outlive this component on purpose — a tab switch must not cost
      someone the key they were halfway through typing — and this is the one
      exit where it must not, because the person's intent here is withdrawal.
      Before the request, not after it: whether we manage to tell the server is
      our problem, and it is no reason to leave their secret on screen.
      `values` as well as the draft — they are two stores, and clearing only
      the durable one leaves this render still painting the key.
    */
    clearGrantDraft(grant.key);
    setValues({});
    if (request.kind === 'host') {
      resolveAndReturnFocus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await workspaceApi.declineGrant(grant.agentId, request.kind, request.skillId);
      resolveAndReturnFocus();
    } catch (err) {
      /*
        THE ROW STAYS. A decline the server never heard is a decline that comes
        back on the next mount, so dropping the row here would tell the person
        their answer was kept when it was not — the same false promise this
        change exists to end, moved one layer down. Never the status or the
        route: those go to the console.
      */
      setError(userFacingMessage(err, 'grant-row'));
    } finally {
      setBusy(false);
    }
  }

  /**
   * Write each freshly-typed SKILL key to the host credential store, then
   * decide. A connector key is never written from here — not even one left in
   * a draft from before slice 5.
   */
  async function writeKeys(skillId: string): Promise<void> {
    for (const s of slots) {
      if (s.haveExisting === true || connectorServiceOf(s) !== undefined) continue;
      const value = (values[s.slot] ?? '').trim();
      if (value.length === 0) continue;
      await setDestinationCredential({
        destination: accountOrSkillDestination(s, skillId),
        slot: { kind: 'api-key' },
        scope: { scope: 'user', ownerId: null },
        payload: value,
      });
    }
  }

  async function connect(): Promise<void> {
    if (request.kind === 'host' || conversationId === null) return;
    setBusy(true);
    setError(null);
    try {
      const skillId = request.skillId;
      await writeKeys(skillId);
      // What the row DISPLAYED. The server forwards it unread: since TASK-100 a
      // skill declares no capabilities, so the authored grant only flips the
      // draft to active (see ShownCapsSchema in wire/chat.ts).
      const shown = {
        hosts: request.hosts,
        slots: request.slots.map((s) => s.slot),
        npm: request.packages?.npm ?? [],
        pypi: request.packages?.pypi ?? [],
      };
      const resp = await httpFetch('/api/chat/permission-decision', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-requested-with': 'ax-admin' },
        body: JSON.stringify({ conversationId, skillId, shown }),
      });
      if (!resp.ok) {
        throw new HttpError('/api/chat/permission-decision', resp.status);
      }
      // Answered — clear the draft here, not only in `onResolved`'s caller:
      // the `stalled` branch below never calls `onResolved` (the row stays on
      // screen to say the agent didn't restart), but the key has already been
      // written to the credential vault by `writeKeys` above, so it must not
      // linger here too.
      clearGrantDraft(grant.key);
      /*
        THE GRANT IS APPLIED FROM HERE DOWN, and nothing below may report
        otherwise. The skill is attached, and the session restarts with it (now if
        idle, at its next turn if a reply is running); the only
        open question is whether the agent picked up again.

        `onGranted` must not reject (its own doc says so) and this catches
        anyway — because the alternative is that a bug in the resume path falls
        into the `catch` below and tells the person their connection failed when
        it is the one thing that definitely worked, sending them back to
        re-enter a key that is already saved.
      */
      let resumed: GrantResume = false;
      try {
        resumed = await onGranted(grant);
      } catch (e) {
        console.warn('[workspace] the resume after a grant threw', e);
      }
      if (resumed === true) {
        resolveAndReturnFocus();
        return;
      }
      setStalled(
        resumed === 'reply-elsewhere'
          ? 'elsewhere'
          : resumed === 'reply-when-done'
            ? 'busy'
            : 'here',
      );
    } catch (err) {
      // Never the status, never the path — those go to the console.
      setError(userFacingMessage(err, 'grant-row'));
    } finally {
      setBusy(false);
    }
  }

  async function allow(persist: boolean): Promise<void> {
    if (request.kind !== 'host') return;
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
      setError(userFacingMessage(err, 'grant-row'));
    } finally {
      setBusy(false);
    }
  }

  /*
    THE FAILURE IS ITS OWN LANDING. The danger `Notice` is the row's one alert, so
    it says what went wrong as it mounts, and `answerRef` puts focus on those same
    words: focusable by code, never a Tab stop, outlined on keyboard focus. Its
    alert role stays on, unlike a decision's notice: a grant has no other voice
    that would say it.
  */
  const failure =
    error === null ? null : (
      <Notice tone="danger" tabIndex={-1} ref={answerRef}>
        {error}
      </Notice>
    );

  if (request.kind === 'host') {
    return (
      <ListRow
        title={grantTitle(request)}
        below={
          <CustomSection reason="No package part gives a row's body a test id, a ref or an inset: tests find a grant by the id, and an answer that removes the row hands focus up from the ref.">
            <GrantScope testId={`grant-${grant.key}`} scopeRef={rowRef}>
              <Stack gap="md">
                <Text role="meta" wrap="words">
                  {HOST_WALL_EXPLANATION}
                </Text>
                {/*
                  THE HOST, WHOLE, AS CODE. The model chose it, and it is the
                  thing being allowed, so every character of it is on screen and
                  none of it is in an attribute. It was a badge, which cut a long
                  name off at one line and copied it into `title`. Code wraps
                  anywhere, so a long one breaks across lines inside the row
                  instead of pushing the row wider.
                */}
                <Text role="code">{request.host}</Text>
                {failure}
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
                    No `armForResolution` on this one, unlike its two neighbours: the
                    host arm of `reject` cannot fail, so there is never an answer to
                    land on — the row goes and `resolveAndReturnFocus` hands focus to
                    the region above it.
                  */}
                  <Button
                    intent="quiet"
                    size="sm"
                    disabled={busy}
                    onClick={() => {
                      void reject();
                    }}
                  >
                    {GRANT_REJECT_LABEL}
                  </Button>
                </Inline>
                {/* True here too — see `GRANT_REJECT_HINT`. */}
                <Text role="caption">{GRANT_REJECT_HINT}</Text>
              </Stack>
            </GrantScope>
          </CustomSection>
        }
      />
    );
  }

  /*
    THE TITLE IS THE SUBJECT OF THE CONSENT, so it is the one string on this
    card that must never be missing — `grantTitle` falls back to the humanized
    skill id.

    BUILT BY `grantTitle` (`lib/grant-copy.ts`), not inline, so every surface
    that names a grant names it the same way.
  */
  const title = grantTitle(request);
  /*
    THE FALLBACK IS LOAD-BEARING, not defensive noise. `description` is typed
    `string` and required, and the JSX below asks it for `.length` — so a
    payload that omits it threw `TypeError` here, the workspace
    `ErrorBoundary` caught it, and ONE such row buried every other legible
    grant and decision on the surface with it.

    Coalescing rather than validating at the wire is the deliberate choice:
    a description is how the card reads, not whether it can be ANSWERED, and
    refusing the grant over it would trade a plain-looking row for a question
    that silently never gets asked. `hosts` and `slots` get the opposite
    treatment in `isRenderableGrant` precisely because without them there is
    no answerable row left to draw.

    `typeof` rather than a bare `??` so a non-string survives too: this value
    is also rendered as a React child, and an object with a truthy `.length`
    would throw again one line further down.
  */
  // Both derived by `lib/grant-copy.ts` — see the note on `title` above.
  const description = grantDescription(request);
  const showPackagesLine = grantPackagesVisible(request);

  /*
    THE GRANT LANDED AND THE AGENT DID NOT (TASK-374).

    The row STAYS, wearing one sentence and one way out, because the thing it
    has to report is invisible everywhere else: the capability is attached
    (nothing on screen would contradict a row that simply vanished) and the
    agent is stopped (which looks exactly like an agent that is thinking). The
    old behaviour was for the row to disappear on both counts, which told the
    person the opposite of what had happened in the only place they were
    looking.

    It keeps the title so it is still legible as the answer to the question
    that was here a moment ago, and drops everything else — the reach badges,
    the key field, the reassurance line. Those are for DECIDING, and the
    decision is made.

    Unreachable on a `host` grant: that arm returns above, and `onGranted` is
    never called there because a host grant holds nothing to resume.
  */
  if (stalled) {
    return (
      <ListRow
        title={title}
        below={
          <CustomSection reason="No package part gives a row's body a test id, a ref or an inset: tests find a grant by the id, and an answer that removes the row hands focus up from the ref.">
            <GrantScope testId={`grant-${grant.key}`} scopeRef={rowRef}>
              <Stack gap="md">
                {/* The landing: focusable by code, never a Tab stop. */}
                <Text role="meta" wrap="words" landing ref={answerRef}>
                  {stalled === 'elsewhere'
                    ? GRANT_NOT_RESUMED_ELSEWHERE
                    : stalled === 'busy'
                      ? GRANT_NOT_RESUMED_BUSY
                      : GRANT_NOT_RESUMED}
                </Text>
                {/* Its own row, so the button keeps its own width instead of stretching across the column. */}
                <Inline>
                  <Button intent="secondary" size="sm" onClick={resolveAndReturnFocus}>
                    {GRANT_NOT_RESUMED_DISMISS}
                  </Button>
                </Inline>
              </Stack>
            </GrantScope>
          </CustomSection>
        }
      />
    );
  }

  const hasSetupHint = request.slots.some(
    (s) => connectorServiceOf(s) !== undefined && s.haveExisting !== true,
  );
  const hasHosts = request.hosts.length > 0;
  const textGap = request.authored === true || (hasSetupHint && !hasHosts);
  const hostsGap = request.authored !== true && hasSetupHint && hasHosts;
  return (
    <ListRow
      title={title}
      below={
    <CustomSection reason="No package part gives a row's body a test id, a ref or an inset: tests find a grant by the id, and an answer that removes the row hands focus up from the ref.">
    <GrantScope testId={`grant-${grant.key}`} scopeRef={rowRef}>
      {/*
        A Notice has no margin of its own, so the element above it carries the gap: the last of
        description (/ hosts) takes `mb-3` when a notice follows.
      */}
      {description.length > 0 && (
        <p className={cn('text-[13px] leading-relaxed text-muted-foreground', textGap && 'mb-3')}>
          {description}
        </p>
      )}

      {request.authored === true && (
        <Notice tone="warning">{AUTHORED_SKILL_WARNING}</Notice>
      )}

      {request.hosts.length > 0 && (
        <div className={cn('mt-3 flex flex-col gap-1.5', hostsGap && 'mb-3')}>
          <Text role="meta">{REACH_LEAD_IN}</Text>
          <div className="flex flex-wrap gap-1.5">
            {request.hosts.map((h) => (
              <StatusBadge key={h} tone="neutral">
                {h}
              </StatusBadge>
            ))}
          </div>
        </div>
      )}

      {request.slots.map((s) => {
        /*
          (TASK-388) `isRenderableGrant` vouches for `s.slot` — `hasIterableReach`
          requires a string one on every element — and says NOTHING about its
          sibling `account`. `s.account ?? s.slot` only falls back on null and
          undefined, so a number/object/array `account` sails past both and
          reaches `humanizeId` -> `tokenize` -> `.replace(...)`, which throws
          inside render and hands the whole surface to the `ErrorBoundary`.

          That is the same hole chat's (now-deleted) `PermissionCard` had, which is why the
          answer is shared (`lib/grant-shape.ts`) rather than written twice —
          and it is why "our producer validates the slots" was not the
          reassurance it sounded like: it validates ONE field of them.
        */
        const account = slotAccount(s);
        const connectorService = connectorServiceOf(s);
        if (connectorService !== undefined && s.haveExisting !== true)
          // Slice 5 — not the person's to type: see `connectorSetupHint`.
          // A note, not an interruption: only a danger Notice is role="alert",
          // which belongs to a failed Connect alone.
          return (
            <Notice key={s.slot} tone="info">
              {connectorSetupHint(connectorService)}
            </Notice>
          );
        return s.haveExisting === true ? (
          <div
            key={s.slot}
            className="mt-3 flex items-center gap-2 text-[13px] text-muted-foreground"
          >
            <StatusBadge tone="neutral">{humanizeId(account ?? s.slot)}</StatusBadge>
            <span>
              {connectorService !== undefined
                ? `Using the ${humanizeSlotLabel(s.slot, account)} that’s already set up.`
                : `Using the ${humanizeSlotLabel(s.slot, account)} you already saved.`}
            </span>
          </div>
        ) : (
          <div key={s.slot} className="mt-3 max-w-[420px]">
            {/* Where the key goes, said under the field and read as its description. */}
            <TextField
              label={humanizeSlotLabel(s.slot, account)}
              description={KEY_SAFETY}
              type="password"
              autoComplete="off"
              value={values[s.slot] ?? ''}
              onChange={(value) => {
                setValues((v) => ({ ...v, [s.slot]: value }));
                // Written through immediately, not merely on unmount: an
                // unmount from a tab switch or route change gives this
                // component no chance to run a cleanup effect first (the
                // parent has already decided to stop rendering it), so the
                // draft has to be current after every keystroke, not just at
                // the end.
                setGrantDraftValue(grant.key, s.slot, value);
              }}
            />
          </div>
        );
      })}

      {/*
        (TASK-700) WHAT THE KEY LETS THE AGENT DO — the launch disclosure for
        TASK-328, right under the field that takes it and above the button that
        sends it. Keyed on the KEY, not the kind: a grant with key slots (typed
        or already saved — Connect attaches either) is handing access over, and
        a grant with none (reach only) is not, so a notice there would be about
        something that is not happening. Nor is a connector key the agent
        doesn't have yet: nothing is handed over from here (slice 5). One notice
        however many slots there are. Words in `lib/connector-access-copy.ts`; `KEY_SAFETY` above says where the
        key goes, this says what the agent can do with it.
      */}
      {request.slots.some((s) => !missingConnectorKey(s)) && (
        <ConnectorAccessNotice kind="key" className="mt-3 max-w-[660px]" />
      )}

      {/*
        Same shape of bug as `description` above, one field over: `npm` and
        `pypi` are both required when `packages` is present, so a payload
        carrying only one of them threw on the other's `.length`. The click
        handler was already reading them as `packages?.npm ?? []`; this is
        the render site catching up with it.
      */}
      {/* Not indexed — same reasoning as `description` above. */}
      {showPackagesLine && (
        <p className="mt-3 text-[13px] text-muted-foreground" data-testid="grant-packages">
          {PACKAGES_LINE}
        </p>
      )}

      {/* Not indexed — same reasoning as `description` above. */}
      <p className={cn('mt-3 text-[13px] leading-relaxed text-muted-foreground', error !== null && 'mb-3')}>
        {GRANT_REASSURANCE}
      </p>

      {failure}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Button
          intent="primary"
          size="sm"
          disabled={busy || !allSlotsFilled || conversationId === null}
          onClick={() => {
            armForResolution();
            void connect();
          }}
        >
          {busy ? GRANT_CONNECTING_LABEL : GRANT_CONNECT_LABEL}
        </Button>
        <Button
          intent="quiet"
          size="sm"
          disabled={busy}
          onClick={() => {
            // Armed like the other async buttons: if the decline does not
            // land, the row stays wearing a sentence, and the sentence is what
            // takes focus. `void` rather than an async handler — React does
            // not await one, and the floating promise is already handled
            // inside `reject`.
            armForResolution();
            void reject();
          }}
        >
          {GRANT_REJECT_LABEL}
        </Button>
        {!allSlotsFilled ? (
          <Text role="caption" inline>{SLOT_HINT}</Text>
        ) : conversationId === null ? (
          // The one disabled state typing cannot fix. Say so rather than
          // leaving a dead button on a surface whose whole job is asking.
          <Text role="caption" inline>
            {GRANT_NO_CONVERSATION}
          </Text>
        ) : null}
      </div>
      {/*
        ON ITS OWN LINE, beneath the row of buttons, rather than beside them:
        the hints above are CONDITIONAL and say why Connect is disabled, and
        crowding a third, always-present sentence into that flex row would have
        them reading as one run-on line whenever both are on screen.
      */}
      <p className="mt-2 text-[11.5px] text-muted-foreground">{GRANT_REJECT_HINT}</p>
    </GrantScope>
    </CustomSection>
      }
    />
  );
}
