/**
 * App — bootstrap-aware, auth-gated root component.
 *
 * Boot flow:
 *   1. `loading` — fetch `/admin/bootstrap-status` first.
 *   2. If status is pending/claimed/uninitialized:
 *        - on `/setup*` → render `<SetupWizard />`
 *        - elsewhere   → `window.location.replace('/setup')` (avoids
 *          trapping a fresh-install user on the sign-in screen they
 *          can't satisfy because no auth provider is configured yet)
 *   3. If status is completed:
 *        - on `/setup*` → `window.location.replace('/')` (the wizard's
 *          POST routes already 410 after completion; redirect rather
 *          than show a dead form)
 *        - elsewhere   → fetch `/admin/me`, then render `<LoginPage />`
 *          or `<AppContent />`.
 *
 * A share link (`/a/<code>`, Task 14) is the one exception to the workspace:
 * signed in, it shows `<SharedArtifactPage />` alone; signed out, the sign-in
 * page, which comes back to the same `/a/<code>` afterwards. The URL is never
 * rewritten, and the page sends no referrer (the code is in its address).
 *
 * An apps approve link (`/apps/approve/<platformId>/<appId>/<connectorId>`)
 * is the other: signed in, `<AppsApprovePage />` alone; signed out, the
 * sign-in page, which comes back to the same path afterwards.
 *
 * Otherwise, signed in, there is one surface: the agent workspace. (The old chat
 * screen was deleted in TASK-360; `/chat` links land on `/` — see
 * `lib/retired-chat-path.ts`.)
 *
 * Per-test-file note: components in `components/` render in isolation and
 * bypass the gate. Only `App.tsx` is gated; downstream tests don't need
 * to mock the bootstrap or auth wire.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { getSession, type AuthUser } from './lib/auth';
import { fetchBootstrapStatus, type BootstrapStatus } from './lib/bootstrap-status';
import { hydrateTheme } from './lib/theme';
import { useAgentStore } from './lib/agent-store';
import { shouldShowAgentBootstrap } from './lib/agent-bootstrap-gate';
import { useSessionExpired } from './lib/session-expired-store';
import { useHydrateAgents } from './lib/hydrate-agents';
import { FirstRunAutoCreate } from './components/onboard/FirstRunAutoCreate';
import { NewAgentCard } from './components/onboard/NewAgentCard';
import { BootScreen } from './components/BootScreen';
import { LoginPage } from './components/LoginPage';
import { WorkspaceShell } from './components/workspace/WorkspaceShell';
import { focusSettingsOpenerWhenReady } from './lib/settings-return-focus';
import {
  focusNewAgentOpenerWhenReady,
  focusNewAgentViewWhenReady,
  refocusNewAgentViewWhenReady,
} from './lib/new-agent-return-focus';
import { AdminShell } from './components/admin/AdminShell';
import { FIRST_SETTINGS_TAB, type AdminTabId } from './components/admin/AdminSidebar';
import { currentPath, pushPath, readOpenedFrom, readReturnTo, replacePath, useAppPath } from './lib/app-history';
import {
  allowedSettingsRoute,
  knownAppPath,
  parseSettingsRoute,
  settingsRoutePath,
  type SettingsRoute,
} from './lib/settings-route';
import { WORKSPACE_ROOT_PATH } from './lib/workspace-route';
import { SetupWizard } from './components/setup/SetupWizard';
import { UserProvider } from './lib/user-context';
import {
  consumeOAuthFullPageReturn,
  oauthFullPageErrorMessage,
} from './lib/oauth-full-page-return';
import { toast, ToastRegion } from '@project-ax/ui';
import {
  SLACK_INSTALL_RETURN_MESSAGES,
  readSlackInstallReturn,
  withoutSlackInstallReturn,
  type SlackInstallOutcome,
} from './lib/slack-install-return';
import { readSlackAdminLink, withoutSlackAdminLink } from './lib/slack-admin-link';
import {
  SLACK_BOT_APPROVED_RETURN_MESSAGES,
  SLACK_BOT_RETURN_MESSAGES,
  readSlackBotReturn,
  withoutSlackBotReturn,
  type SlackBotReturn,
} from './lib/slack-bot-return';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LeaveGuardHost, leaveThen } from './lib/leave-guard';
import { redirectRetiredChatPath } from './lib/retired-chat-path';
import { applyShareReferrerPolicy, parseShareRoute } from './lib/share-route';
import { SharedArtifactPage } from './components/SharedArtifactPage';
import { parseAppsApproveRoute } from './lib/apps-approve-route';
import { AppsApprovePage } from './components/AppsApprovePage';

type AppMode =
  | { kind: 'loading' }
  | { kind: 'wizard' }
  | { kind: 'authenticated'; user: AuthUser }
  | { kind: 'unauthenticated' };

function isSetupPath(): boolean {
  const p = window.location.pathname;
  return p === '/setup' || p.startsWith('/setup/');
}

export const App = () => {
  const [mode, setMode] = useState<AppMode>({ kind: 'loading' });
  // Read once: the share page never navigates within the SPA. The referrer
  // policy goes on before anything else is requested from this page.
  const [share] = useState(() => {
    applyShareReferrerPolicy(window.location.pathname);
    return parseShareRoute(window.location.pathname);
  });
  // Read once too: the approve page never navigates within the SPA either.
  const [approve] = useState(() => parseAppsApproveRoute(window.location.pathname));
  /*
    Post-boot sign-out. `lib/http.ts` sets this latch when a request that had a
    session comes back 401, and the only thing that happens as a result is the
    branch further down: an authenticated app becomes `<LoginPage />`.

    DELIBERATELY ASYMMETRIC WITH BOOT. The boot flow below treats ANY thrown
    failure — a 500, DNS, being offline — as unauthenticated, because at first
    load there is no session to distinguish losing from never having had. Here
    there is one, so only a 401 ends it and every other failure stays a
    per-surface error the reader can retry. Both halves are on purpose; see the
    long note at the top of `lib/http.ts` before changing either.

    The latch is read but never consulted in the `loading` or `wizard` branches,
    which is what keeps the setup wizard's own legitimate pre-auth 401s
    (`StepAdmin`, `StepGate`) from meaning anything here. Those surfaces do not
    route through `lib/http.ts` either — belt and braces.
  */
  const sessionExpired = useSessionExpired();

  // Full-page OAuth return fallback (Task 12). Runs once on mount. The popup
  // case is already handled by the bridge in main.tsx before React mounts, so
  // this only fires when there is no opener (the provider redirected the main
  // window directly). Strip the params + push a toast so the user knows what
  // happened — then return to the originating agent's connectors settings.
  const handledOAuthReturn = useRef(false);
  useEffect(() => {
    if (handledOAuthReturn.current) return;
    handledOAuthReturn.current = true;
    const result = consumeOAuthFullPageReturn({
      pathname: window.location.pathname,
      search: window.location.search,
      hasOpener:
        typeof window !== 'undefined' &&
        window.opener !== null &&
        window.opener !== window,
    });
    if (result === null) return;
    // Remove callback params and restore the originating agent's settings so
    // reload and Back preserve the connector workflow. Old callbacks use /.
    window.history.replaceState({}, '', result.returnPath ?? '/');
    if (result.toast === 'success') {
      toast.show({ title: "Connected. You're all set." });
    } else {
      toast.show({ title: oauthFullPageErrorMessage(result.reason), tone: 'danger' });
    }
  }, []);

  // TASK-1093 — back from Slack's Allow page. @ax/channel-slack's OAuth
  // callback sends the admin to `/?slack=connected|cancelled|failed`. Read it
  // once and take it out of the address bar, so a reload says nothing again.
  // What it means is AppContent's to act on: only there do we know whether
  // this person is an admin (see `lib/slack-install-return.ts`).
  const [slackReturn] = useState(() => readSlackInstallReturn(window.location.search));
  useEffect(() => {
    if (slackReturn === null) return;
    const { pathname, search, hash } = window.location;
    window.history.replaceState(
      window.history.state,
      '',
      `${pathname}${withoutSlackInstallReturn(search)}${hash}`,
    );
  }, [slackReturn]);

  // TASK-1167 — back from Slack's Allow page for an agent's own Slack bot:
  // `/?slack-bot=connected|cancelled|failed&agentId=<id>`. Not `?slack=`, which
  // is the admin's workspace install. Taken out of the address bar once, and
  // the address becomes that agent's Slack settings (the route is read after
  // sign-in, below). Whoever started it may not be a workspace admin, so
  // nothing here is role-gated; AppContent says what happened. TASK-1169: an
  // AX admin back from approving a team's request comes back with `&from=admin`
  // and no agent, and lands in Admin › Slack instead (AppContent).
  const [slackBotReturn] = useState(() => readSlackBotReturn(window.location.search));
  useEffect(() => {
    if (slackBotReturn === null) return;
    const { pathname, search, hash } = window.location;
    window.history.replaceState(
      window.history.state,
      '',
      slackBotReturn.returnPath ?? `${pathname}${withoutSlackBotReturn(search)}${hash}`,
    );
  }, [slackBotReturn]);

  // TASK-1170 — an AX admin's DM about a bot request links to `/?admin=slack`.
  // Read once and taken out of the address bar; AppContent opens Admin › Slack
  // for an admin and does nothing for anyone else.
  const [slackAdminLink] = useState(() => readSlackAdminLink(window.location.search));
  useEffect(() => {
    if (!slackAdminLink) return;
    const { pathname, search, hash } = window.location;
    window.history.replaceState(window.history.state, '', `${pathname}${withoutSlackAdminLink(search)}${hash}`);
  }, [slackAdminLink]);

  useEffect(() => {
    // `/chat` and `/chat/*` land on `/` (TASK-360). First thing, before any
    // branch below reads the path; a REPLACE, so a bookmark to the old chat
    // screen adds no Back entry. Nothing before this effect reads the path
    // except the OAuth-return check above, which only acts on its own path.
    redirectRetiredChatPath(window.location, window.history);
    let cancelled = false;
    void (async () => {
      // Defensive: lib/bootstrap-status.ts already swallows network and
      // parse errors, but a future refactor could let one escape. A
      // throw here would leave the SPA stuck on "connecting…" forever
      // — same posture as the getSession() try/catch below.
      let status: BootstrapStatus;
      try {
        status = await fetchBootstrapStatus();
      } catch {
        status = 'completed';
      }
      if (cancelled) return;

      const onSetup = isSetupPath();

      if (status !== 'completed') {
        if (!onSetup) {
          window.location.replace('/setup');
          return;
        }
        setMode({ kind: 'wizard' });
        return;
      }

      // status === 'completed'
      if (onSetup) {
        window.location.replace('/');
        return;
      }

      try {
        const session = await getSession();
        if (cancelled) return;
        if (session?.user) {
          setMode({ kind: 'authenticated', user: session.user });
        } else {
          setMode({ kind: 'unauthenticated' });
        }
      } catch {
        // Network/DNS/offline — treat as unauthenticated so the user
        // sees the sign-in CTA instead of "connecting…" forever.
        if (!cancelled) setMode({ kind: 'unauthenticated' });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (mode.kind === 'loading') {
    // (TASK-339 / audit B6) The boot fetch has no timeout, so this used to be a
    // terminal state: a host that accepted the connection and never answered
    // left `connecting…` on screen forever with nothing suggesting a reload.
    // BootScreen says so after ten seconds.
    return <BootScreen message="Getting things ready…" />;
  }
  if (mode.kind === 'wizard') {
    return <SetupWizard />;
  }
  if (mode.kind === 'unauthenticated') {
    return <LoginPage />;
  }
  // Checked AFTER the loading/wizard branches on purpose — see the note where
  // `sessionExpired` is read. A session can only end once it existed.
  if (sessionExpired) {
    // (B1) Say why they are suddenly looking at a sign-in page.
    return <LoginPage sessionExpired />;
  }
  // Before the workspace: a share link shows the one artifact and nothing of
  // the workspace (no agents, no chat). Signed out, it was the LoginPage above,
  // which hands this same path to sign-in so Google brings them back here.
  if (share !== null) {
    return (
      <>
        <ErrorBoundary surface="shared-artifact">
          <SharedArtifactPage code={share.code} />
        </ErrorBoundary>
        <ToastRegion />
      </>
    );
  }
  // An apps approve link: the consent card and nothing of the workspace.
  // Signed out, it was the LoginPage above, which hands this same path to
  // sign-in so Google brings them back here.
  if (approve !== null) {
    return (
      <ErrorBoundary surface="apps-approve">
        <AppsApprovePage
          platformId={approve.platformId}
          appId={approve.appId}
          connectorId={approve.connectorId}
        />
      </ErrorBoundary>
    );
  }
  return <AppContent user={mode.user} slackReturn={slackReturn} slackBotReturn={slackBotReturn} slackAdminLink={slackAdminLink} />;
};

/** This entry's `returnTo`, re-read through `knownAppPath`, for a move within Settings to carry forward. */
function carriedReturnTo(): { returnTo?: string } {
  const returnTo = readReturnTo(knownAppPath);
  return returnTo === null ? {} : { returnTo };
}

const AppContent = ({
  user,
  slackReturn = null,
  slackBotReturn = null,
  slackAdminLink = false,
}: {
  user: AuthUser;
  /** TASK-1093 — what Slack's Allow page sent this person back with, if anything. */
  slackReturn?: SlackInstallOutcome | null;
  /** TASK-1167 — what Slack's Allow page sent this person back with for an agent's own bot, if anything. */
  slackBotReturn?: SlackBotReturn | null;
  /** TASK-1170 — the person followed an Approve link (`/?admin=slack`). */
  slackAdminLink?: boolean;
}) => {
  useHydrateAgents(); // before the first-run gate, which reads the result
  const { agents, agentsStatus } = useAgentStore();
  // TASK-1093 — only an admin can have started a Slack install, so for anyone
  // else a `?slack=` (a link someone sent round, say) means nothing at all.
  const slackOutcome = user.role === 'admin' ? slackReturn : null;
  // TASK-1169 — an AX admin back from approving a team's bot request lands in the
  // same place. For anyone else `from=admin` means nothing: no toast, no Settings.
  const slackBotAdminReturn =
    user.role === 'admin' && slackBotReturn !== null && slackBotReturn.fromAdmin ? slackBotReturn : null;
  // TASK-1170 — the Approve link in an admin's DM: Admin › Slack, no toast. Nothing for anyone else.
  const slackAdminOpen = user.role === 'admin' && slackAdminLink;
  // An admin back from Slack lands in Settings, on Admin › Slack: the address becomes its path before anything reads
  // it. A replace, through app-history so Settings hears it; App's own effects have already taken the query out.
  // Once, at first render, so nothing else is on screen first (StrictMode's second call writes the same address).
  useState(() => {
    if (slackOutcome !== null || slackBotAdminReturn !== null || slackAdminOpen) {
      replacePath(settingsRoutePath({ kind: 'settings', tab: 'slack' }));
    }
  });
  // S6b-3a — Settings has an address: it shows exactly when the address is a Settings path (`lib/settings-route.ts`).
  // A non-admin on an admin-only page sees the nearest page they may open, and the address is replaced to match below.
  const path = useAppPath();
  const parsedSettings = parseSettingsRoute(path);
  const allowedSettings = parsedSettings === null ? null : allowedSettingsRoute(parsedSettings, user.role === 'admin');
  const settingsPath = allowedSettings === null ? null : settingsRoutePath(allowedSettings);
  // An old skill address is the workspace's Skills page, so the workspace draws it.
  const settingsRoute = allowedSettings?.kind === 'moved-to-skills' ? null : allowedSettings;
  const settingsOpen = settingsRoute !== null;
  // One spelling per page (`/workspace/settings` is its first tab), and the two rules above, in the address too. The
  // entry's `returnTo` rides along, so closing still goes back to where Settings was opened from.
  useEffect(() => {
    if (settingsPath !== null && settingsPath !== path) replacePath(settingsPath, carriedReturnTo());
  }, [path, settingsPath]);
  // And says what happened, once (a ref, so StrictMode's second effect run
  // doesn't say it twice). A fixed sentence per outcome, nothing from the URL.
  const slackReturnToasted = useRef(false);
  useEffect(() => {
    if (slackOutcome === null || slackReturnToasted.current) return;
    slackReturnToasted.current = true;
    const message = SLACK_INSTALL_RETURN_MESSAGES[slackOutcome];
    if (slackOutcome === 'failed') toast.show({ title: message, tone: 'danger' });
    else toast.show({ title: message });
  }, [slackOutcome]);
  // TASK-1167 — and for an agent's own bot, to whoever started it (a team
  // admin, not necessarily a workspace admin): once, a fixed sentence.
  const slackBotToasted = useRef(false);
  useEffect(() => {
    if (slackBotReturn === null || slackBotToasted.current) return;
    // `from=admin` is the approving admin's: said only to an admin, in words about the team's bot.
    if (slackBotReturn.fromAdmin && slackBotAdminReturn === null) return;
    slackBotToasted.current = true;
    const message = (slackBotReturn.fromAdmin ? SLACK_BOT_APPROVED_RETURN_MESSAGES : SLACK_BOT_RETURN_MESSAGES)[
      slackBotReturn.outcome
    ];
    if (slackBotReturn.outcome === 'failed') toast.show({ title: message, tone: 'danger' });
    else toast.show({ title: message });
  }, [slackBotReturn, slackBotAdminReturn]);
  // TASK-443 — closing Settings must not drop the keyboard on `<body>`.
  //
  // Settings is a PANE SWAP, not an overlay: the branches below render either
  // `AdminShell` or the surface it was opened from, never both. So the control
  // that opened it is destroyed on open and a NEW one is created on close, and
  // neither the package's `captureOpener`/`restoreOpener` (`packages/ui/src/internal/opener.ts`; DialogShell and the sheet aside) nor
  // `lib/consent-focus.ts` (#599) can help — both restore a captured NODE, and
  // both correctly refuse to focus a detached one. The restore has to be by
  // identity, after the remount.
  //
  // This is also why it lives here rather than in the shell: App is the only
  // component that knows the swap happened, and threading a prop down through
  // the sidebar to a menu would put the knowledge in more places.
  //
  // ARMED AS A REF WHILE SETTINGS SHOWS, FIRED FROM AN EFFECT ON `settingsOpen`.
  // Every way out arms it the same — the back button, a phone's back, browser
  // Back (S6b-3a: Settings closes whenever the address stops being a Settings
  // path). Keying the effect on `settingsOpen` also puts the effect's CLEANUP on
  // exactly the right events — re-opening Settings, or unmounting — so a restore
  // nobody wants any more is called off instead of landing later.
  //
  // The ref is what distinguishes "Settings just closed" from "Settings has
  // never been open", which is every other time this effect runs, first mount
  // included. Without it the app would steal focus to the user menu on load.
  //
  // S6b-3a — armed only while a Settings TAB shows. An editor page inside
  // Settings (a routine, a workspace default) owns its own exit focus
  // (`EditorPage`: the title of the page returned to), and it may have been
  // opened from a workspace page, not from the user menu at all. Arming on it
  // would send someone leaving the editor for agent settings or Tasks to the
  // user menu instead.
  const settingsCloseArmed = useRef(false);
  const settingsTabShows = settingsRoute?.kind === 'settings';
  useEffect(() => {
    if (settingsOpen) {
      settingsCloseArmed.current = settingsTabShows;
      return;
    }
    if (!settingsCloseArmed.current) return;
    settingsCloseArmed.current = false;
    // Not a plain `focusSettingsOpener()` — measured, the opener is NOT in the
    // document yet at this point. The surface coming back re-reads its data and
    // paints a loading state with no sidebar in it first. See
    // `lib/settings-return-focus.ts`.
    return focusSettingsOpenerWhenReady();
  }, [settingsOpen, settingsTabShows]);
  // Opening pushes the page's path and remembers where it was opened from (`returnTo`, read back only through
  // `knownAppPath`). A tab carries that forward; closing goes back to it — a fresh push, not `history.back()`, which
  // after tab clicks would only step back one tab — or to the workspace when there is none (a reload, a link).
  // An editor inside Settings remembers the TAB it was opened from, so closing from it (or from a tab reached after
  // it) goes to where Settings itself was opened from: `readOpenedFrom`, the start of the chain, which opening names.
  const openSettings = useCallback((tab: AdminTabId = FIRST_SETTINGS_TAB) => {
    leaveThen(() => {
      const from = currentPath();
      pushPath(settingsRoutePath({ kind: 'settings', tab }), { returnTo: from, openedFrom: from });
    });
  }, []);
  const navigateSettings = useCallback((route: SettingsRoute) => {
    leaveThen(() => {
      const next = settingsRoutePath(route);
      if (next !== currentPath()) pushPath(next, carriedReturnTo());
    });
  }, []);
  const closeSettings = useCallback(() => {
    const outside = [readReturnTo(knownAppPath), readOpenedFrom(knownAppPath)].find(
      (to) => to !== null && parseSettingsRoute(to) === null,
    );
    leaveThen(() => pushPath(outside ?? WORKSPACE_ROOT_PATH));
  }, []);
  // `createAgentOpen` drives the explicit "+ New agent" entry into the
  // bootstrap flow (the first-run gate below uses the empty-list signal).
  const [createAgentOpen, setCreateAgentOpen] = useState(false);
  // TASK-510 — closing the new-agent flow must not drop the keyboard on
  // `<body>`. Same shape as the Settings restore above: the bootstrap gate
  // below REPLACES the workspace with the new-agent card, so the "New agent…"
  // row is destroyed on open and re-created on close — there is no opener node
  // left for anything to restore to. Restore by identity, after the remount —
  // see `lib/new-agent-return-focus.ts`.
  //
  // Keyed on `createAgentOpen` going true → false, which is every way out of
  // the explicit flow: the card's Cancel or Escape, the failure card's Cancel
  // or Escape (TASK-689), and a finished create (`FirstRunAutoCreate`'s
  // `onDone`). First run never sets `createAgentOpen`, so it arms nothing —
  // nobody opened it from a control.
  //
  // TASK-533 — a finished create is not the same exit as the others. By the
  // time focus can land the screen shows the NEW agent, so focus goes into its
  // conversation instead of back to the row. `onDone` records the id here
  // before it closes the flow; every cancel leaves it null.
  //
  // TASK-547 — on the workspace, the route only moves to the new agent once
  // the kickoff's send returns, and nothing keyed by the new id can be on
  // screen before that. A send slower than `RESTORE_WINDOW_MS` used to run
  // the close-time restore out with focus on `<body>`. So the restore is
  // started AGAIN when `WorkspaceShell` reports the route has moved
  // (`onKickoffRouted`) — a fresh window, measured from the moment the new
  // agent's view can actually paint, instead of a longer guess from the
  // close. Only for the create this close armed (`kickoffFocusFor`), and
  // only if nobody has taken the keyboard in the meantime — see
  // `refocusNewAgentViewWhenReady`. On a fast send it is a harmless second
  // wait on the same targets: whichever lands first, the other sees a
  // claimed keyboard and stops.
  const createAgentWasOpen = useRef(false);
  const createdAgentId = useRef<string | null>(null);
  const kickoffFocusFor = useRef<string | null>(null);
  const cancelKickoffFocus = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (createAgentOpen) {
      createAgentWasOpen.current = true;
      createdAgentId.current = null;
      kickoffFocusFor.current = null;
      cancelKickoffFocus.current?.();
      cancelKickoffFocus.current = null;
      return;
    }
    if (!createAgentWasOpen.current) return;
    createAgentWasOpen.current = false;
    const created = createdAgentId.current;
    createdAgentId.current = null;
    if (created === null) return focusNewAgentOpenerWhenReady();
    kickoffFocusFor.current = created;
    return focusNewAgentViewWhenReady(created);
  }, [createAgentOpen]);
  const onKickoffRouted = useCallback((agentId: string) => {
    if (kickoffFocusFor.current !== agentId) return;
    kickoffFocusFor.current = null;
    cancelKickoffFocus.current?.();
    cancelKickoffFocus.current = refocusNewAgentViewWhenReady(agentId);
  }, []);
  useEffect(() => () => cancelKickoffFocus.current?.(), []);
  // `bootstrapAgentName` holds the name the user enters in the NewAgentCard
  // before the bootstrap starts. null = card not yet submitted.
  const [bootstrapAgentName, setBootstrapAgentName] = useState<string | null>(null);
  // (TASK-689) The last name typed, kept ACROSS a failed create so "Change
  // name" on the first-run failure card returns to a card that still says
  // what they typed. `bootstrapAgentName` cannot do that job: going back
  // means setting it to null, which is what routes the render to the card.
  // Cleared each time "+ New agent…" opens the flow — someone who walked away
  // from an add attempt should not find its name waiting the next time.
  const [lastAgentName, setLastAgentName] = useState('');
  // (TASK-791) The agent this flow has ALREADY created, kept across "Change
  // name" — which unmounts `FirstRunAutoCreate`, and with it the id it held.
  // Handed back on the next submit so that create RENAMES this agent instead
  // of making a second one. Cleared when the flow finishes, when Cancel has
  // deleted it, and when "+ New agent…" opens a fresh flow.
  const [flowAgentId, setFlowAgentId] = useState<string | null>(null);
  // The new agent the workspace still has to greet. `WorkspaceShell` sends
  // the kickoff itself once it has the id.
  const [kickoffAgentId, setKickoffAgentId] = useState<string | null>(null);

  useEffect(() => {
    // Apply the persisted theme before first paint of any subscriber.
    hydrateTheme();
  }, []);

  if (agentsStatus === 'loading') {
    return <BootScreen message="Loading your agents…" />;
  }

  // First-run (no personal agent yet) OR the explicit "+ New agent…" entry.
  // 'error' deliberately falls through to the workspace — a transient blip
  // must not force an existing user into the create flow; "+ New agent…"
  // remains available from the workspace.
  //
  // Two-phase bootstrap:
  //   Phase 1 (bootstrapAgentName === null): show NewAgentCard so the user
  //     picks a name before anything is created. It is a `SetupShell` card, not
  //     a modal: this gate REPLACES the workspace, so there is no app behind it.
  //     For first-run it offers no way back (they must create an agent). For
  //     the explicit "New agent…" path it has a Cancel (and Escape), which
  //     closes the gate.
  //   Phase 2 (bootstrapAgentName !== null): auto-create with the chosen name,
  //     then hand the new agent to the workspace to greet. If the create fails
  //     the card offers a way out: first run goes back to Phase 1, adding goes
  //     back to the workspace.
  if (shouldShowAgentBootstrap({ agentsStatus, agentCount: agents.length, createAgentOpen })) {
    const isFirstRun = agents.length === 0 && !createAgentOpen;
    if (bootstrapAgentName === null) {
      return (
        <UserProvider value={user}>
          <NewAgentCard
            mode={isFirstRun ? 'first-run' : 'add'}
            // (TASK-689) Add mode's way back — its Cancel button and Escape.
            // What the old dialog's `onOpenChange(false)` did, and the one
            // exit the focus restore above is keyed on. First run passes the
            // prop too and the card ignores it: there is nothing to go back to.
            onCancel={() => setCreateAgentOpen(false)}
            // Only ever non-empty when "Change name" brought a failed first-run
            // create back here (see `lastAgentName`); otherwise a blank field.
            initialName={lastAgentName}
            onCreate={(name) => {
              setLastAgentName(name);
              setBootstrapAgentName(name);
            }}
          />
          <ToastRegion />
        </UserProvider>
      );
    }
    return (
      <UserProvider value={user}>
        <FirstRunAutoCreate
          agentName={bootstrapAgentName}
          mode={isFirstRun ? 'first-run' : 'add'}
          // (TASK-791) Set once an earlier mount's create succeeded, so the
          // next submit renames that agent rather than creating another.
          existingAgentId={flowAgentId}
          onCreated={setFlowAgentId}
          // (TASK-689) The way out of a failed create. First run: back to the
          // name card, name kept (`lastAgentName`), and still no
          // `createAgentOpen` — first run never sets it. Adding: back to the
          // workspace, by the same `setCreateAgentOpen(false)` a Cancel on the
          // name card uses, so the focus restore treats the two identically.
          //
          // (TASK-791) First run keeps `flowAgentId`: "Change name" renames
          // it. Adding only calls this after Cancel has DELETED that agent
          // (or there never was one), so the id is dropped.
          onBack={() => {
            setBootstrapAgentName(null);
            if (!isFirstRun) {
              setFlowAgentId(null);
              setCreateAgentOpen(false);
            }
          }}
          // A bare agent that is never greeted never introduces itself, which
          // is the conversational half of the create flow — so the new id goes
          // to `WorkspaceShell`, which sends the kickoff
          // (`workspaceApi.sendMessage`) and routes to the agent.
          onDone={(agentId) => {
            // Before the close below, so the close effect sees it (TASK-533).
            createdAgentId.current = agentId;
            setFlowAgentId(null);
            setCreateAgentOpen(false);
            setBootstrapAgentName(null);
            setKickoffAgentId(agentId);
          }}
        />
        <ToastRegion />
      </UserProvider>
    );
  }

  // The agent workspace. Below the first-run gate on purpose: a brand-new user
  // still gets the create-an-agent flow first, because a workspace with no
  // agents in it has nothing to show them.
  return (
    <UserProvider value={user}>
      <ErrorBoundary surface="workspace">
        {/*
          Settings opens `AdminShell` as a pane swap. The workspace once
          rendered `<UserMenu />` bare, and its Settings item
          silently did nothing — offering a control that cannot work is worse
          than not offering it (TASK-340 / audit B4).

          This is the ONLY route to AI model keys, Sign-in methods, Connectors,
          Skills, Teams, Routines and Branding.

          `AdminShell` roots at `flex flex-1 min-w-0 h-full` and needs a flex
          parent with a height, hence the wrapper.

          DELIBERATELY NOT ESCAPE-DISMISSABLE (TASK-475, decided by Vinay
          2026-09-28). An earlier card assumed "Escape still closes" Settings;
          it never did, and it should not start. Three reasons:
            1. It is a page, not an overlay. Escape-to-dismiss is the
               convention for dialogs, sheets and popovers, which return you to
               the thing behind them. This pane REPLACES the workspace; nothing
               is behind it.
            2. Escape navigates nowhere else in the product. One route that
               leaves on Escape is worse than none: the key stops being
               predictable.
            3. Data loss. If a Settings surface ever holds unsaved edits, a
               stray Escape would throw away a half-typed setting.
          The way out is the back button at the top of `AdminSidebar`. Escape
          inside the pane still closes whatever overlay it opened (a Dialog,
          a menu) — that is Radix, and correct. Pinned by
          `__tests__/settings-return-focus.test.tsx` › "Escape leaves Settings
          open". If you want to change this, it is a product decision; re-open
          the question rather than adding a keydown listener.
        */}
        {settingsRoute !== null ? (
          <AdminShell
            isAdmin={user.role === 'admin'}
            route={settingsRoute}
            onNavigate={navigateSettings}
            onClose={closeSettings}
            backLabel="workspace"
          />
        ) : (
          <WorkspaceShell
            onOpenAdminSettings={openSettings}
            onCreateAgent={() => {
              setBootstrapAgentName(null);
              setLastAgentName('');
              setFlowAgentId(null);
              setCreateAgentOpen(true);
            }}
            kickoffAgentId={kickoffAgentId}
            onKickoffConsumed={() => setKickoffAgentId(null)}
            onKickoffRouted={onKickoffRouted}
          />
        )}
      </ErrorBoundary>
      {/*
        Outside the workspace boundary on purpose: if the workspace subtree
        trips, toasts (retry confirmations, error notes) must still reach
        the user. The leave guard's one "Discard unsaved changes?" question
        sits beside them for the same reason.
      */}
      <ToastRegion />
      <LeaveGuardHost />
    </UserProvider>
  );
};
