/**
 * Open capability grants on the agent workspace (TASK-350).
 *
 * WHY A SECOND STORE AND NOT THE DELETED CHAT UI'S `permission-card-store`.
 * That store was a single slot, because chat showed one card at a time above
 * the composer. Today is a queue: the grant lands next to the decisions, and
 * two grants can legitimately be open at once. A single slot in a queue is a
 * dropped question.
 *
 * WHAT IT DELIBERATELY DOES NOT DO. It holds no answer state and no history. A
 * grant is either open or gone — answering removes the row, and nothing here
 * persists it. That matches what the wire gives us: the `permissionRequest`
 * frame is transient, and this store's contents live exactly as long as the
 * page does.
 *
 * TWO PRODUCERS, ONE ENTRY POINT. The per-turn SSE stream (`AgentView`) raises
 * a grant that arrives on a live turn; the mount read-back (TASK-373, `GET
 * /api/workspace/grants`) raises one that was waiting while the workspace was
 * closed. Both go through `raise`, which replaces on the subject key — a
 * second, hydrate-flavoured entry point is exactly how two rows for one grant
 * would happen. (TASK-350's header said the stream was the only producer; it
 * stopped being true when TASK-373 landed.)
 *
 * TWO READERS, ONE ROW (TASK-351). The Today queue renders every open grant;
 * an agent's thread additionally renders the ones presence routes to it — see
 * `workspace-grant-presence.ts`. Both read THIS array, so the card in the
 * thread and the row in the queue are the same object and answering either
 * resolves both. Neither reader keeps a copy.
 *
 * Same `useSyncExternalStore` shape the deleted chat UI's
 * `decision-raised-store.ts` and `permission-card-store.ts` used.
 */
import { useSyncExternalStore } from 'react';
import { clearAllGrantDrafts, clearGrantDraft } from './workspace-grant-drafts';
import type { PermissionRequest } from '../server/types';

/**
 * Where a grant came from — recorded by whichever producer raised it.
 *
 * Both fields are REQUIRED, and neither is optional-with-a-default, because
 * the two producers (the turn stream and the mount read-back) both genuinely
 * hold both. An optional `agentId` would default to "route it nowhere", which
 * is the safe direction but also the silent one: a third producer added later
 * would render grants that never reach a thread and nothing would say why.
 */
export interface GrantOrigin {
  /** The conversation the grant was raised on. See `WorkspaceGrant`. */
  conversationId: string | null;
  /** The agent that asked. See `WorkspaceGrant`. */
  agentId: string;
}

/** One open grant, plus the identity that makes it one row. */
export interface WorkspaceGrant {
  key: string;
  request: PermissionRequest;
  /**
   * The agent that asked.
   *
   * Recorded so PRESENCE can route the row (TASK-351): the same grant renders
   * in that agent's thread when the person is there reading it, and in the
   * Today queue always, by comparing it with the open route's agent id.
   *
   * Two answers also send it, and the server trusts it in neither. A skill's
   * "Not now" records the refusal against it (TASK-444), and the server checks
   * it against what is actually pending for the caller. A host's "Always for
   * this agent" names the agent to keep the site on (TASK-1212): the
   * allow-host route ignores it while the session is live (the proxy knows the
   * session's agent), and once the session has ended keeps nothing unless
   * `agents:resolve` admits the person to that agent. A skill's Connect never
   * sends it; that POST targets `conversationId`.
   *
   * Not part of a skill's or a host's `grantKey`, deliberately: identity is the
   * subject. Two agents blocked on one skill is still one question, and keying
   * on the pair is exactly how one grant would become two rows. A connector is
   * the other way round: its question names the agent (see `grantKey`).
   */
  agentId: string;
  /**
   * The conversation the grant was raised on.
   *
   * `PermissionRequest` does not carry one — on chat the card reads the active
   * conversation out of a store, because there is only ever one. Today can hold
   * grants from several agents at once, so the row cannot ask "which
   * conversation am I in?" and get a useful answer. It has to be recorded when
   * the frame arrives, by the only code that knows: the view streaming the turn.
   *
   * `/api/chat/permission-decision` requires it, so a `skill`
   * grant with none cannot be answered — the row disables Connect and renders
   * `GRANT_NO_CONVERSATION` beside it, rather than posting something the server
   * must reject or leaving a dead button unexplained. A `host` grant does not
   * need it (`/api/chat/allow-host` routes on the session id).
   */
  conversationId: string | null;
}

export interface WorkspaceGrantState {
  grants: readonly WorkspaceGrant[];
}

/**
 * A grant's identity is its SUBJECT — the thing the person is being asked
 * about — not the frame that carried it. The same question arriving twice (the
 * TASK-82 buffer replays a pending card on reconnect) is one row.
 *
 * A host's key deliberately omits `sessionId`. The person is answering a
 * question about a SITE; two sessions blocked on the same host is still one
 * question. The session id still matters for the POST, which is why `raise`
 * replaces in place rather than ignoring the repeat — the newer session wins.
 *
 * A connector's key holds the agent as well, because its question does: "Let
 * Juniper use Help desk?" and "Let Fern use Help desk?" are two questions, and
 * a yes to one adds nothing to the other. Both ids are slugs with no colon in
 * them, so the two can't run together.
 *
 * The `kind` prefix keeps a skill and a host that share a name apart.
 */
export function grantKey(request: PermissionRequest, agentId: string): string {
  switch (request.kind) {
    case 'skill':
      return `skill:${request.skillId}`;
    case 'host':
      return `host:${request.host}`;
    case 'connector':
      return `connector:${agentId}:${request.connectorId}`;
  }
}

/** The reach a `skill` declares — and ITERATES. */
function hasIterableReach(r: Record<string, unknown>): boolean {
  return (
    Array.isArray(r.hosts) &&
    r.hosts.every((h) => typeof h === 'string') &&
    Array.isArray(r.slots) &&
    r.slots.every(
      (s) =>
        typeof s === 'object' &&
        s !== null &&
        typeof (s as { slot?: unknown }).slot === 'string',
    )
  );
}

/**
 * Is this something we can actually put on screen?
 *
 * `grantKey`'s switch is exhaustive over the union, which makes TypeScript
 * happy and does nothing at runtime: a request whose `kind` is none of the
 * three falls off the end and the key comes back `undefined`. That row lands in
 * the store keyed `undefined`, `GrantRow` reaches straight for fields the shape
 * has not got, and the throw lands in the workspace `ErrorBoundary` — which
 * bounds it to the whole surface, so ONE unreadable row takes every legible
 * grant and decision down with it.
 *
 * The case is not hypothetical and not only a malformed-server case: a server
 * that adds a FOURTH `PermissionRequest` kind does exactly this to every client
 * built before it. Refusing is the forward-compatible answer — this build skips
 * what it cannot render and the rest of the queue survives. The grant is not
 * lost, either: it is still open server-side, and a build that knows the kind
 * will draw it.
 *
 * WHERE THE LINE IS DRAWN, and why it is not "validate the whole type". This
 * checks the discriminant, the id that BECOMES THE KEY, and the two collections
 * without which there is no answerable row left to draw (`hosts`, `slots`).
 * `description`, `name`, `sessionId` and `packages` are required-or-optional by
 * the type and are NOT checked: none of them decides whether the question can
 * be ANSWERED, so refusing a grant over one would trade a plain-looking row for
 * a question that silently never gets asked.
 *
 * That trade is only honest because the RENDER SITE holds up its end, and it
 * took TWO rounds of review to make that true. First `description`: this
 * comment called it cosmetic while `GrantRow` was reading `description.length`
 * unguarded, so a missing one threw exactly as hard as a missing `hosts`
 * (`packages.npm`/`pypi` had the same hole). Then `name`: cleared on the
 * grounds that interpolation "cannot throw" — which is true and is the WRONG
 * TEST. `Connect ${undefined}` does not throw; it renders "Connect undefined"
 * over a password field, a credential prompt with no subject, which is worse
 * than a crash because it is quiet. All four now have a real fallback at the
 * render site.
 *
 * The rule, stated so the next person does not have to rediscover it twice:
 * **a guard may leave a field out only if the renderer is KNOWN to tolerate
 * its absence — and "tolerate" means renders something a person can act on,
 * not merely "does not throw". Verify it at the render site; never infer it
 * from the field sounding decorative.**
 *
 * Deliberately returns `boolean` and not `request is PermissionRequest`: it
 * does not check every field of that type, and a predicate that says it did
 * would hand the next reader a guarantee this does not make.
 *
 * Both producers go through `raise`, so this one check covers the SSE stream —
 * which has no shape guard of its own — and the mount read-back alike.
 * `workspace-api.ts` ALSO calls it at the wire, where a bad row is news about
 * the server rather than about the future.
 */
export function isRenderableGrant(request: unknown): boolean {
  if (typeof request !== 'object' || request === null) return false;
  const r = request as Record<string, unknown>;
  switch (r.kind) {
    case 'skill':
      return typeof r.skillId === 'string' && hasIterableReach(r);
    case 'host':
      return typeof r.host === 'string';
    // `needs` decides what Add does, so without it there is nothing to ask
    // with. That also drops the card of this kind slice 2c retired, which an
    // older server may still send. A missing `name` falls back to the id.
    case 'connector':
      return (
        typeof r.connectorId === 'string' &&
        r.connectorId.length > 0 &&
        (r.needs === 'nothing' || r.needs === 'sign-in' || r.needs === 'key')
      );
    default:
      return false;
  }
}

const initial: WorkspaceGrantState = { grants: [] };

let state: WorkspaceGrantState = initial;
const listeners = new Set<() => void>();
/** The rows whose own answer is under way: see `answering`. */
const underWay = new Set<string>();

const subscribe = (cb: () => void): (() => void) => {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
};

const getSnapshot = (): WorkspaceGrantState => state;

const notify = (): void => {
  for (const l of listeners) l();
};

const set = (next: WorkspaceGrantState): void => {
  state = next;
  notify();
};

export function useWorkspaceGrants(): WorkspaceGrantState {
  return useSyncExternalStore(subscribe, getSnapshot, () => initial);
}

/** Read the current state without subscribing. Use inside effects/tests. */
export const getWorkspaceGrantSnapshot = (): WorkspaceGrantState => state;

export const workspaceGrantActions = {
  /** A `permissionRequest` frame landed. */
  raise(request: PermissionRequest, origin: GrantOrigin): void {
    // Something this build cannot key or draw. Dropped, loudly enough for
    // whoever is debugging a version skew — see `isRenderableGrant`. The person
    // sees one fewer row rather than a workspace that will not render.
    //
    // The `kind` goes in the log because it is the one fact that makes the
    // warning actionable, and it is safe to log: a public discriminant, never a
    // secret. The rest of the payload stays out — a rejected grant is exactly
    // the payload we have decided we do not understand.
    if (!isRenderableGrant(request)) {
      console.warn('[workspace] dropping a grant this build cannot draw', {
        // `?.` because `isRenderableGrant(null)` is `false` — so the one value
        // that reaches this branch WITHOUT a `kind` to report is exactly the
        // one a plain dereference would throw on, inside the error path.
        kind: (request as { kind?: unknown } | null | undefined)?.kind,
      });
      return;
    }
    const key = grantKey(request, origin.agentId);
    const row: WorkspaceGrant = { key, request, ...origin };
    const at = state.grants.findIndex((g) => g.key === key);
    if (at === -1) {
      set({ grants: [...state.grants, row] });
      return;
    }
    // Replace in place: same row, same position, newer payload — including a
    // newer origin. The subject is the identity, so the same skill asked
    // for by a second agent updates this row rather than adding one.
    //
    // A NOTE FOR THE NEXT PRODUCER (TASK-351 review, updated by TASK-389).
    // Replacing the origin is what lets presence re-route a row, and it has a
    // cost: a re-raise by agent B while the person is reading agent A's
    // thread takes the card OUT of that thread. As of TASK-389 a half-typed
    // key no longer goes with it — `GrantRow` seeds and writes through to
    // `workspace-grant-drafts.ts`, which outlives the unmount — but the ROW
    // still moves out of A's thread, which is presence working as designed
    // (the question follows the agent that's asking). This transition is
    // UNREACHABLE today regardless: the only live producer is the stream of
    // the agent you are looking at (which can only ever attribute a grant to
    // itself), and the mount read-back runs once. A producer that raises
    // grants GLOBALLY (a workspace-wide SSE feed, a poll) makes it reachable.
    // That answer is NOT keying the agent into `grantKey`: identity is the
    // subject, and keying the pair turns one question into two rows on two
    // surfaces.
    const grants = state.grants.slice();
    grants[at] = row;
    set({ grants });
  },

  /** The grant was answered (or turned down). Drop the row. */
  resolve(key: string): void {
    // Backstop, not the primary path (TASK-389 review) — `GrantRow` already
    // clears its own draft at every exit it drives. This covers a grant
    // resolved some OTHER way (a future bulk-resolve, a server push) with no
    // `GrantRow` in the loop, unconditionally and before the early return
    // below, so a key this store never held a row for still gets swept.
    clearGrantDraft(key);
    const next = state.grants.filter((g) => g.key !== key);
    // Skip the notify when nothing changed. This is an optimisation, not a
    // correctness guard: React keeps each row's state across a parent re-render
    // because the rows are keyed by `g.key`, so a spurious notify would NOT
    // lose a half-typed key. (An earlier version of this comment claimed it
    // would, which was wrong and would have justified the wrong fix later.)
    if (next.length === state.grants.length) return;
    set({ grants: next });
  },

  /**
   * An agent has these connectors: a card still asking for one of them is
   * answered, whoever added it and wherever. Nothing announces an add made on
   * the Connectors page, in another tab or in Slack, so this is called from
   * every list read and every add this page makes (`agent-connectors.ts`).
   *
   * A row in the middle of its own answer is left alone: see `answering`.
   */
  connectorsAdded(agentId: string, connectorIds: readonly string[]): void {
    const has = new Set(connectorIds);
    for (const { key, agentId: asker, request } of state.grants) {
      if (request.kind !== 'connector' || asker !== agentId) continue;
      if (has.has(request.connectorId) && !underWay.has(key)) workspaceGrantActions.resolve(key);
    }
  },

  /**
   * A row is answering this itself, and still has to say how that ended (did
   * the agent start again?). Until the returned function is called, a list
   * that has the connector by now does not take the row away.
   */
  answering(key: string): () => void {
    underWay.add(key);
    return () => {
      underWay.delete(key);
    };
  },

  /** Back to empty. Evidence that something is waiting cannot outlive its context. */
  reset(): void {
    // Same backstop reasoning as `resolve` — nothing should still be holding
    // typed input for a queue that no longer exists.
    clearAllGrantDrafts();
    set(initial);
  },

  /** Test seam — reset between tests. */
  resetForTest(): void {
    state = initial;
    underWay.clear();
  },

  /** Test seam — subscribe without React. */
  subscribeForTest(cb: () => void): () => void {
    return subscribe(cb);
  },
};
