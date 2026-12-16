/**
 * ConnectorOAuthConnect — reusable OAuth sign-in widget for a single
 * MCP connector. Handles:
 *
 *   - Status polling (on mount + after a successful OAuth round-trip).
 *   - Optional consent gate (for agent-scope connects where the authorization
 *     acts as the current user on behalf of a shared agent).
 *   - Popup-based OAuth flow (via `useOAuthPopup`, TASK-740): opens a provider
 *     authorization URL in a small window, listens for the `ax:oauth-callback`
 *     postMessage from the bridge page, and handles the popup-closed-without-
 *     message (user dismissed) case.
 *
 * SECURITY (invariant #5): The `message` listener origin filter is the primary
 * security control — any message not from `window.location.origin` is silently
 * dropped (in `useOAuthPopup`). This is tested explicitly (ConnectorOAuthConnect.test.tsx test (f)).
 *
 * `@project-ax/ui` parts only (invariant #6). No raw colors.
 */
import { useCallback, useEffect, useState } from 'react';
import { Button, Inline, Notice, Stack, StatusBadge, Text } from '@project-ax/ui';
import { ConnectorAccessNotice } from '@/components/credentials/ConnectorAccessNotice';
import { getOAuthStatus, type OAuthStatus } from '@/lib/connectors-oauth';
import type { OAuthMode } from '@/lib/oauth-failure';
import { useOAuthPopup } from '@/lib/use-oauth-popup';

export interface ConnectorOAuthConnectProps {
  connectorId: string;
  serviceName: string;
  /** The agent the sign-in belongs to (slice 3: every sign-in has one). */
  agentId: string;
  /** `'add'` signs in and adds; `'sign-in-again'` replaces an attached connector's sign-in. */
  mode: OAuthMode;
  /**
   * When true (team agent), show the shared-key consent line before connecting.
   * The Connect button is not reachable until the user accepts.
   */
  requiresConsent?: boolean;
  /**
   * (TASK-700) Show the access disclosure — what signing in hands the assistant —
   * above the Connect button. Defaults ON, so a new caller can never forget it;
   * a host that already shows a wider notice for the same decision (the
   * workspace rail's connector card) turns it off rather than stack two.
   */
  showAccessNotice?: boolean;
  /** Called after a successful connect so the parent can refresh. */
  onConnected?: () => void;
}

export function ConnectorOAuthConnect({
  connectorId,
  agentId,
  mode,
  serviceName,
  requiresConsent = false,
  showAccessNotice = true,
  onConnected,
}: ConnectorOAuthConnectProps) {
  // 'checking' while the status request is in flight; 'error' if the fetch threw.
  const [status, setStatus] = useState<OAuthStatus | 'checking' | 'error'>('checking');
  const [consented, setConsented] = useState(false);

  const fetchStatus = useCallback(async () => {
    setStatus('checking');
    try {
      const s = await getOAuthStatus({ connectorId, agentId });
      setStatus(s);
    } catch {
      // On status fetch failure, surface a distinct 'error' state (design §8 —
      // a fetch failure must not be reported as "Not connected").
      setStatus('error');
    }
  }, [connectorId, agentId]);

  // Fetch status on mount and whenever connectorId/agentId change.
  useEffect(() => {
    void fetchStatus();
  }, [fetchStatus]);

  // The popup flow itself (origin-locked listener, popup-blocked guard,
  // closed-popup poll) lives in `useOAuthPopup` (TASK-740), shared with the
  // connectors rail's Add subview. Every way the flow ends re-reads the badge.
  const popup = useOAuthPopup({
    connectorId,
    agentId,
    mode,
    serviceName,
    onSettled: () => void fetchStatus(),
    ...(onConnected !== undefined ? { onConnected } : {}),
  });
  const busy = popup.busy;
  const error = popup.error;
  const handleConnect = popup.start;

  // ── Status badge ──────────────────────────────────────────────────────────

  function ConnectionStatus() {
    if (status === 'checking') {
      return (
        <Text role="meta" inline>Checking…</Text>
      );
    }
    if (status === 'error') {
      // M4 — a status-fetch failure must read a distinct message, not
      // "Not connected" (design §8).
      return (
        <Text role="meta" inline>Couldn't check the connection — refresh to try again.</Text>
      );
    }
    if (status === 'connected') {
      return <StatusBadge tone="success" dot>Connected</StatusBadge>;
    }
    if (status === 'needs-reconnect') {
      // Slice 3 — the sign-in is the agent's, not "yours", and the fix is
      // called "Sign in again" everywhere (menu, dialog, button).
      return (
        <>
          <StatusBadge tone="danger" dot>Sign-in expired</StatusBadge>
          <Text role="meta" inline>The sign-in to {serviceName} expired. Sign in again to keep it working.</Text>
        </>
      );
    }
    // not-connected
    return <StatusBadge tone="neutral" dot>Not connected</StatusBadge>;
  }

  // ── Connect button label ──────────────────────────────────────────────────

  // "Sign in again" only for an expired sign-in; anything else (never signed
  // in, or replacing one that works) is a plain "Sign in".
  const connectLabel = status === 'needs-reconnect' ? 'Sign in again' : 'Sign in';

  // ── Consent gate (only when requiresConsent && not yet accepted) ──────────

  const showConsentGate = requiresConsent && !consented;

  return (
    <Stack gap="lg">
      {/* Status indicator */}
      <Inline gap="sm" wrap>
        <ConnectionStatus />
      </Inline>

      {/* Error from beginOAuth */}
      {error !== null && (
        <Notice tone="danger">{error}</Notice>
      )}

      {/* (TASK-700) What signing in hands the assistant. Above the consent gate AND
          the Connect button, so it is on screen in every state the decision can
          be in — and one notice, not one per state. */}
      {showAccessNotice && <ConnectorAccessNotice kind="sign-in" />}

      {/* Consent gate — blocks the Connect button until accepted */}
      {showConsentGate ? (
        <Stack gap="lg">
          <Notice tone="info">
            {`Signing in lets this agent use your ${serviceName} account for everyone who uses this agent. Only people already on it are affected.`}
          </Notice>
          <Inline gap="none" justify="end">
            <Button intent="primary" onClick={() => setConsented(true)}>Continue</Button>
          </Inline>
        </Stack>
      ) : (
        <Inline gap="none" justify="end">
          <Button
            intent="primary"
            onClick={() => void handleConnect()}
            disabled={busy || status === 'checking'}
          >
            {connectLabel}
          </Button>
        </Inline>
      )}
    </Stack>
  );
}
