/**
 * useOAuthPopup — the popup half of a connector sign-in, as a hook.
 *
 * Lifted out of `ConnectorOAuthConnect` (TASK-740) so the connectors rail's
 * Add subview can start a sign-in from one "Sign in" click, show the row as
 * pending, and offer Cancel — none of which the widget's own button and status
 * badge could do from outside. One implementation of the flow, two surfaces:
 * the widget and the rail cannot drift into checking the callback differently.
 *
 * SECURITY (invariant #5): the `message` listener's origin filter is the
 * primary security control — any message not from `window.location.origin`,
 * not of `OAUTH_MESSAGE_TYPE`, or not naming THIS connector is silently
 * dropped. `onConnected` runs ONLY on an explicit success message; a provider
 * error, a closed popup, a blocked popup and a cancel never call it. A failure
 * shows fixed copy for the message's `reason` (one of four words, else the
 * generic sentence) — never text from the message.
 *
 * The browser grants nothing on success (slice 3): for `mode:'add'` the
 * server's callback has already attached the connector, so callers only
 * re-read. `cancel()` is a client-side abandon: it closes the popup and stops
 * listening. If the person somehow finishes the provider's page anyway, the
 * server completes that flow on its own; the caller just doesn't re-read.
 *
 * Anything that renders a sign-in through this hook must also render
 * `<ConnectorAccessNotice>`; `connector-access-coverage.test.ts` scans for it.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { BeginOAuthError, beginOAuth } from '@/lib/connectors-oauth';
import { logRequestFailure } from '@/lib/http';
import { OAUTH_MESSAGE_TYPE } from '@/lib/oauth-callback-bridge';
import {
  beginRefusalMessage,
  oauthFailureMessage,
  parseOAuthFailureReason,
  type OAuthMode,
} from '@/lib/oauth-failure';

export interface UseOAuthPopupArgs {
  connectorId: string;
  /** The agent the sign-in belongs to (slice 3: there is no other kind). */
  agentId: string;
  /**
   * `'add'` — sign in AND add the connector (the server's callback attaches
   * it, so a caller only re-reads on success). `'sign-in-again'` — replace the
   * sign-in of a connector already on the agent.
   */
  mode: OAuthMode;
  /** Display name, used in the "sign-in didn't finish" message. */
  serviceName: string;
  /** The provider confirmed the sign-in. Never called on any other outcome. */
  onConnected?: () => void;
  /**
   * There was nothing to sign in to: an Add of a connector the agent already
   * has, refused before any popup opened. Given, it runs in place of the
   * sentence that says so.
   */
  onAlreadyAdded?: () => void;
  /**
   * The flow ended without a cancel — success, provider error, or the popup
   * closed with no answer. The widget re-reads its status badge here.
   */
  onSettled?: () => void;
}

export interface OAuthPopupState {
  /** A sign-in is in flight (begin requested or popup open). */
  busy: boolean;
  /** A friendly message for the last failure, or null. */
  error: string | null;
  start: () => Promise<void>;
  /** Abandon the in-flight sign-in. No callback runs. */
  cancel: () => void;
}

export function useOAuthPopup({
  connectorId,
  agentId,
  mode,
  serviceName,
  onConnected,
  onAlreadyAdded,
  onSettled,
}: UseOAuthPopupArgs): OAuthPopupState {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Refs so cleanup sees current values without re-registering listeners.
  const popupRef = useRef<Window | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const msgHandlerRef = useRef<((e: MessageEvent) => void) | null>(null);
  const busyRef = useRef(false);
  // Bumped by cancel/unmount so a begin request that resolves AFTER the
  // person cancelled never opens a popup.
  const attemptRef = useRef(0);

  const setBusyBoth = useCallback((v: boolean) => {
    busyRef.current = v;
    setBusy(v);
  }, []);

  const cleanup = useCallback(() => {
    if (pollRef.current !== null) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
    if (msgHandlerRef.current !== null) {
      window.removeEventListener('message', msgHandlerRef.current);
      msgHandlerRef.current = null;
    }
    popupRef.current = null;
  }, []);

  useEffect(
    () => () => {
      attemptRef.current += 1;
      cleanup();
    },
    [cleanup],
  );

  const cancel = useCallback(() => {
    attemptRef.current += 1;
    const popup = popupRef.current;
    cleanup();
    try {
      popup?.close();
    } catch {
      // A cross-origin popup may refuse; the listener is gone either way.
    }
    setError(null);
    setBusyBoth(false);
  }, [cleanup, setBusyBoth]);

  const start = useCallback(async () => {
    // Double-click guard: a fast second click before the disabled-state
    // re-render would otherwise register a second listener + interval.
    if (busyRef.current) return;
    const attempt = ++attemptRef.current;
    setError(null);
    setBusyBoth(true);

    let authorizationUrl: string;
    try {
      const result = await beginOAuth({ connectorId, agentId, mode });
      authorizationUrl = result.authorizationUrl;
    } catch (e) {
      // Never silent (TASK-757): the person sees the sentence below, the
      // console gets the reason.
      logRequestFailure(e, `oauth-sign-in ${connectorId}`);
      if (attemptRef.current !== attempt) return;
      if (
        onAlreadyAdded !== undefined &&
        e instanceof BeginOAuthError &&
        e.refusal === 'already-attached'
      ) {
        setBusyBoth(false);
        onAlreadyAdded();
        return;
      }
      // A known refusal gets its own fixed sentence (trying again won't
      // help); anything else is the generic one. Never the server's text.
      setError(
        e instanceof BeginOAuthError && e.refusal !== undefined
          ? beginRefusalMessage(e.refusal)
          : "We couldn't start the sign-in. Please try again — if it keeps happening, let us know.",
      );
      setBusyBoth(false);
      return;
    }
    if (attemptRef.current !== attempt) return; // cancelled while beginning

    const popup = window.open(authorizationUrl, 'ax-oauth-connect', 'width=600,height=720');
    // Popup-blocked guard: without it the listener + poll register against
    // null, busy stays true forever, and no error is shown.
    if (!popup) {
      setError("We couldn't open the sign-in window — check your popup blocker and try again.");
      setBusyBoth(false);
      return;
    }
    popupRef.current = popup;

    // ── Message listener (origin-locked — load-bearing security control) ──
    const handler = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const data = event.data as
        | { type?: string; connector?: string; oauth?: string; reason?: unknown }
        | null;
      if (!data || data.type !== OAUTH_MESSAGE_TYPE) return;
      // Strict connector match: a message that can't prove it's for this
      // connector is ignored, so it can't tear down another instance's flow.
      if (data.connector !== connectorId) return;

      cleanup();
      setBusyBoth(false);
      if (data.oauth === 'error') {
        // Fixed copy per known reason; anything else reads as the generic
        // sentence. The message's own text never reaches the screen.
        setError(oauthFailureMessage(parseOAuthFailureReason(data.reason), mode, serviceName));
        onSettled?.();
        return; // never onConnected on failure
      }
      onSettled?.();
      onConnected?.();
    };
    msgHandlerRef.current = handler;
    window.addEventListener('message', handler);

    // The person closed the popup without an answer: stop waiting.
    pollRef.current = setInterval(() => {
      if (popupRef.current?.closed) {
        cleanup();
        setBusyBoth(false);
        onSettled?.();
      }
    }, 500);
  }, [connectorId, agentId, mode, serviceName, cleanup, setBusyBoth, onConnected, onAlreadyAdded, onSettled]);

  return { busy, error, start, cancel };
}
