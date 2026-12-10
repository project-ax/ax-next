/**
 * SlackTab — Admin › Slack (TASK-1093).
 *
 * Connect one Slack workspace so people can DM the bot to talk to their own
 * agent, see whose configuration token is in use, and disconnect. The routes
 * live in @ax/channel-slack; every request goes through `lib/slack-admin.ts`,
 * and every sentence an error becomes comes from there too.
 *
 * What `GET /admin/slack` says decides what shows:
 *   unavailable    this server doesn't run Slack: one line, nothing to press
 *   not-connected  the three steps and the form, or, without a public https
 *                  address, why Slack can't reach us yet (and no form)
 *   pending        the app exists but nobody clicked Allow: continue or cancel
 *   connected      the workspace, the bot (with Rename), whose configuration
 *                  token it uses and when it was added (with Replace)
 * Above each of the last three, one note names any Slack app an earlier
 * Disconnect couldn't delete, each linked to its own page on Slack and with
 * an "I deleted it" button. Only the not-connected note says a Connect will
 * try again: from the other two, nothing will. (A Replace also tries, once
 * Slack is connected, but the note doesn't promise it.)
 *
 * THE PASTED TOKENS (Connect's two, Replace's one) NEVER LIVE IN REACT STATE. They are uncontrolled
 * password inputs (so React never writes them into a `value` attribute),
 * read once on submit and cleared as the request goes out, whatever Slack
 * says. Nothing on the page holds them afterwards, and nothing ever shows the
 * stored one. Connect hands the page to Slack's Allow page; Slack sends the
 * admin back to `/?slack=…`, which App.tsx turns into a toast and this tab.
 *
 * After a disconnect one step is left to whoever generated the token:
 * revoking the configuration token on Slack's own page (Slack has no API
 * for it). The alert that says so stays until they leave the tab. An app a
 * disconnect couldn't delete is named by that note instead. It comes from
 * the status, so it outlasts a reload, until the app is gone: a Connect or
 * a Replace deletes it when Slack lets it, or the admin deletes it on Slack's page and clicks
 * "I deleted it" (TASK-1132).
 *
 * Below all of that, outside the status switch, sits the "Team agents' own
 * bots" card (TASK-1172, `SlackBotsCard`): every bot a team admin gave a team
 * agent, with who set it up and a Disconnect. It reads its own list, so the
 * status re-read a Disconnect asks for doesn't unmount it or its note.
 *
 * Layout: a SettingsPage (the `h1`), then a Section per block, so each block's title is an `h2` with no
 * `h5` from `AlertTitle` (see TASK-446).
 */
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { MessageSquare } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  AsyncState,
  Button as AxButton,
  Card,
  ConfirmAction,
  EmptyState,
  Form,
  FormActions,
  Inline,
  KeyValueList,
  Notice,
  Section,
  SettingsPage,
  Stack,
  StatusBadge,
  Text,
  TextField,
  Timestamp,
} from '@project-ax/ui';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { SlackAppsLink, TokenField } from '@/components/slack/SlackConfigToken';
import { SlackBotRequests } from '@/components/admin/SlackBotRequests';
import { SlackBotsCard } from './SlackBotsCard';
import { useAdminPage } from './admin-page';
import {
  connectSlack,
  disconnectSlack,
  fetchSlackStatus,
  forgetLeftoverSlackApp,
  goToSlack,
  renameSlackBot,
  replaceSlackConfigToken,
  resumeSlackInstall,
  SlackAdminError,
  slackAppSettingsUrl,
  slackErrorCopy,
  slackStateChanged,
  type LeftoverSlackApp,
  type SlackErrorField,
  type SlackStatus,
  type SlackStatusRead,
} from '@/lib/slack-admin';
import { renderSlackAvatar } from '@/lib/slack-avatar';

/** "I deleted it" failing: the route only edits our own list, so Slack isn't to blame. */
const FORGET_FAILED = "We couldn't update that list just now. Try again in a minute.";

type Load = { kind: 'loading' } | { kind: 'error' } | { kind: 'ready'; status: SlackStatusRead };

/** A note above the tab that outlives the re-read after it. */
type TabNotice =
  | { kind: 'disconnected'; tokenKept: boolean }
  | { kind: 'renamed'; botName: string }
  | { kind: 'replaced' }
  | { kind: 'changed' };

interface Actions {
  /** A disconnect went through: say what's left to do (and whether the token is still needed), then read again. */
  onDisconnected: (tokenKept: boolean) => void;
  /** A rename went through: say what Slack shows now, then read again. */
  onRenamed: (botName: string) => void;
  /** A token replace went through: say it serves every app of that person, then read again. */
  onReplaced: () => void;
  /** Someone else changed things first: read again, and say why it moved. */
  onChanged: () => void;
}

// ── Around the states ──────────────────────────────────────────────────────

/** `tokenKept`: a team agent's own bot still needs the configuration token, so the admin must not revoke it. */
function DisconnectedNotice({ tokenKept }: { tokenKept: boolean }) {
  return (
    <Notice tone="info">
      {tokenKept ? (
        <p>
          Slack is disconnected. Don&apos;t revoke the configuration token on <SlackAppsLink /> yet: other Slack apps
          made with it still use it, like a team agent&apos;s own bot.
        </p>
      ) : (
        <p>
          Slack is disconnected. One more step that Slack doesn&apos;t let us do: on <SlackAppsLink />, under{' '}
          <strong>Your App Configuration Tokens</strong>, whoever generated the token clicks <strong>Revoke</strong>.
        </p>
      )}
    </Notice>
  );
}

/** The leftover note's last sentence. Connect and Replace both try again, but only the not-connected view promises it: a connected one has no next Connect to promise. */
const LEFTOVER_LAST_SENTENCE = {
  retry: {
    one: "We'll try again the next time you connect. To delete it yourself, open it and click Delete App at the bottom of the page.",
    several:
      "We'll try again the next time you connect. To delete one yourself, open it and click Delete App at the bottom of the page.",
  },
  byHand: {
    one: 'To delete it, open it and click Delete App at the bottom of the page.',
    several: 'To delete one, open it and click Delete App at the bottom of the page.',
  },
} as const;

/**
 * Apps an earlier Disconnect couldn't delete: each links to its own page,
 * since the live app may share its name. "I deleted it" tells the server the
 * admin deleted one there, and the tab reads again without it.
 */
function LeftoverAppsNote({
  apps,
  willRetry,
  onForgotten,
}: {
  apps: LeftoverSlackApp[];
  /** Nothing is connected, so the next Connect tries to delete them again. */
  willRetry: boolean;
  onForgotten: () => void;
}) {
  const [busyAppId, setBusyAppId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (apps.length === 0) return null;
  const one = apps.length === 1;

  async function forget(appId: string) {
    if (busyAppId !== null) return;
    setBusyAppId(appId);
    setError(null);
    try {
      await forgetLeftoverSlackApp(appId);
      // Don't count on the re-read remounting this note: one that lands
      // before React paints "loading" would leave every button waiting.
      setBusyAppId(null);
      onForgotten();
    } catch {
      setBusyAppId(null);
      // Only our own list was touched, never Slack, so the message says that.
      setError(FORGET_FAILED);
    }
  }

  return (
    <Stack gap="md">
      <Notice tone="info">
        <Stack gap="sm">
          <p>
            {one
              ? "We couldn't confirm this Slack app was deleted, so it may still be on Slack:"
              : "We couldn't confirm these Slack apps were deleted, so they may still be on Slack:"}
          </p>
          <ul className="flex list-disc flex-col gap-1 pl-5">
            {apps.map((app) => (
              <li key={app.appId}>
                <span className="inline-flex flex-wrap items-center gap-2">
                  <a
                    href={slackAppSettingsUrl(app.appId)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-medium text-primary underline underline-offset-4"
                  >
                    {app.botName}
                  </a>
                  {/* Named for its app: two leftovers often share a name. */}
                  <AxButton
                    intent="quiet"
                    size="sm"
                    aria-label={`I deleted it: ${app.botName} (${app.appId})`}
                    busy={busyAppId === app.appId}
                    disabled={busyAppId !== null && busyAppId !== app.appId}
                    onClick={() => void forget(app.appId)}
                  >
                    I deleted it
                  </AxButton>
                </span>
              </li>
            ))}
          </ul>
          <p>{LEFTOVER_LAST_SENTENCE[willRetry ? 'retry' : 'byHand'][one ? 'one' : 'several']}</p>
        </Stack>
      </Notice>
      {error !== null && (
        <Notice tone="danger">{error}</Notice>
      )}
    </Stack>
  );
}

// ── The states ─────────────────────────────────────────────────────────────

function Unavailable() {
  return (
    <EmptyState icon={MessageSquare} title="Slack isn't set up on this server." />
  );
}

function NeedsHttps() {
  return (
    <Notice tone="info">
      Slack needs a public https address to reach this server, and the server doesn&apos;t have one yet.
      Whoever runs it can add one with{' '}
      <code className="rounded-sm bg-muted px-1 py-0.5 font-mono text-xs">onboarding.publicBaseUrl</code> in
      the Helm values.
    </Notice>
  );
}

function ConnectForm({ defaultBotName, onChanged }: { defaultBotName: string; onChanged: () => void }) {
  const accessRef = useRef<HTMLInputElement>(null);
  const refreshRef = useRef<HTMLInputElement>(null);
  const [botName, setBotName] = useState(defaultBotName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ field: SlackErrorField; message: string } | null>(null);

  // Both tokens were cleared with the failed attempt, so the next step is
  // pasting the first one again.
  useEffect(() => {
    if (error !== null) accessRef.current?.focus();
  }, [error]);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const accessToken = (accessRef.current?.value ?? '').trim();
    const refreshToken = (refreshRef.current?.value ?? '').trim();
    // Write-only: the tokens leave the page with this request, whatever Slack says.
    if (accessRef.current !== null) accessRef.current.value = '';
    if (refreshRef.current !== null) refreshRef.current.value = '';
    setBusy(true);
    setError(null);
    try {
      // Best effort and never throws: no picture means Connect goes on without one.
      const iconPng = await renderSlackAvatar();
      const { installUrl } = await connectSlack({
        accessToken,
        refreshToken,
        botName,
        ...(iconPng !== null ? { iconPng } : {}),
      });
      // The page is leaving for Slack, so it stays busy.
      goToSlack(installUrl);
    } catch (err) {
      setBusy(false);
      if (slackStateChanged(err)) {
        onChanged();
        return;
      }
      setError(slackErrorCopy(err));
    }
  }

  const fieldError = (field: SlackErrorField): string | null =>
    error !== null && error.field === field ? error.message : null;
  const nameError = fieldError('botName');

  return (
    <Form onSubmit={(e) => void submit(e)}>
      <Section title="Connect a Slack workspace" description="People can then DM the bot to talk to their own agent.">
        <Card>
          <Stack gap="lg">
            <Stack gap="lg">
              <ol className="flex list-decimal flex-col gap-2 pl-5 text-sm">
                <li>
                  Open <SlackAppsLink />. Under <strong>Your App Configuration Tokens</strong>, click{' '}
                  <strong>Generate Token</strong> for your workspace.
                </li>
                <li>Paste both values below. We keep only the refresh token, encrypted, and nobody can read it back.</li>
                <li>
                  Pick the bot&apos;s name and click <strong>Connect</strong>. Slack will ask you to{' '}
                  <strong>Allow</strong> it.
                </li>
              </ol>
              <Stack gap="md">
                <TokenField
                  id="slack-access-token"
                  label="Access token"
                  hint="Starts with xoxe.xoxp-"
                  inputRef={accessRef}
                  error={fieldError('accessToken')}
                  disabled={busy}
                />
                <TokenField
                  id="slack-refresh-token"
                  label="Refresh token"
                  hint="Starts with xoxe-"
                  inputRef={refreshRef}
                  error={fieldError('refreshToken')}
                  disabled={busy}
                />
                <TextField
                  id="slack-bot-name"
                  label="Bot name"
                  value={botName}
                  onChange={setBotName}
                  disabled={busy}
                  description="The name people see in Slack."
                  error={nameError ?? undefined}
                />
              </Stack>
              <Text role="meta">
                Slack keeps a copy of everything the agent says there, under your workspace&apos;s retention rules.
              </Text>
              {error !== null && error.field === null && (
                <Notice tone="danger">{error.message}</Notice>
              )}
            </Stack>
            <FormActions submitLabel="Connect" busy={busy} />
          </Stack>
        </Card>
      </Section>
    </Form>
  );
}

const DIALOG_COPY = {
  connected: {
    title: 'Disconnect Slack?',
    body: "The bot leaves Slack, and people can't message their own agents there anymore. Team agents' own bots stay in their channels. Conversations stay here.",
    confirm: 'Disconnect',
  },
  // Nobody could reach an agent yet, so the words are about the app we started.
  pending: {
    title: 'Stop connecting Slack?',
    body: "We'll delete the Slack app we started. You can connect again any time.",
    confirm: 'Stop connecting',
  },
} as const;

function DisconnectDialog({
  open,
  onOpenChange,
  kind,
  onDisconnected,
  onChanged,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  kind: keyof typeof DIALOG_COPY;
} & Actions) {
  const copy = DIALOG_COPY[kind];

  async function confirm() {
    try {
      const { tokenKept } = await disconnectSlack();
      onDisconnected(tokenKept);
    } catch (err) {
      // The state moved under us: re-read it and let the dialog close.
      if (slackStateChanged(err)) {
        onChanged();
        return;
      }
      throw err;
    }
  }

  return (
    <ConfirmAction
      open={open}
      onOpenChange={onOpenChange}
      title={copy.title}
      description={copy.body}
      confirmLabel={copy.confirm}
      errorMessage={(err) => slackErrorCopy(err).message}
      onConfirm={confirm}
    />
  );
}

/**
 * The form inside the Rename dialog. It lives under `DialogContent`, so every
 * opening mounts it fresh: prefilled with the current name, no leftover error.
 * `busy` belongs to the dialog, which must also refuse to close mid-request.
 */
function RenameForm({
  current,
  busy,
  setBusy,
  onCancel,
  onRenamed,
  onChanged,
}: {
  current: string;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onCancel: () => void;
} & Pick<Actions, 'onRenamed' | 'onChanged'>) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(current);
  const [error, setError] = useState<{ field: SlackErrorField; message: string } | null>(null);

  // The next step after a refused name is changing it.
  useEffect(() => {
    if (error !== null && error.field === 'botName') inputRef.current?.focus();
  }, [error]);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const { botName } = await renameSlackBot(name);
      onRenamed(botName);
    } catch (err) {
      setBusy(false);
      // Before the state-changed check: a connected card has no https view to re-read into, so refreshing would loop.
      if (err instanceof SlackAdminError && err.code === 'public-origin-not-https') {
        setError(slackErrorCopy(err));
        return;
      }
      if (slackStateChanged(err)) {
        onChanged();
        return;
      }
      setError(slackErrorCopy(err));
    }
  }

  const nameError = error !== null && error.field === 'botName' ? error.message : null;

  return (
    <Form onSubmit={(e) => void submit(e)}>
      <DialogHeader>
        <DialogTitle>Rename the bot</DialogTitle>
        <DialogDescription>Only the name changes. Conversations keep working.</DialogDescription>
      </DialogHeader>
      <TextField
        id="slack-rename-bot-name"
        ref={inputRef}
        label="Bot name"
        value={name}
        onChange={setName}
        disabled={busy}
        description="The name people see in Slack."
        error={nameError ?? undefined}
      />
      {error !== null && error.field === null && (
        <Notice tone="danger">{error.message}</Notice>
      )}
      <DialogFooter>
        {/* Cancel is disabled while Slack answers (FormActions does that). */}
        <FormActions submitLabel="Rename" busy={busy} onCancel={onCancel} />
      </DialogFooter>
    </Form>
  );
}

function RenameDialog({
  open,
  onOpenChange,
  current,
  onRenamed,
  onChanged,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  current: string;
} & Pick<Actions, 'onRenamed' | 'onChanged'>) {
  const [busy, setBusy] = useState(false);
  // Escape and the overlay wait while Slack answers.
  const close = (next: boolean) => {
    if (busy) return;
    onOpenChange(next);
  };
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent>
        <RenameForm
          current={current}
          busy={busy}
          setBusy={setBusy}
          onCancel={() => close(false)}
          // The tab re-reads next. Don't count on that remounting this dialog:
          // a re-read that lands before React paints "loading" would leave it
          // open, so whichever way the request ended, it closes itself.
          onRenamed={(botName) => {
            setBusy(false);
            onOpenChange(false);
            onRenamed(botName);
          }}
          onChanged={() => {
            setBusy(false);
            onOpenChange(false);
            onChanged();
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

/**
 * The form inside the Replace dialog: one refresh token from someone who can
 * manage this Slack app. Like `RenameForm` it lives under `DialogContent`, so
 * every opening mounts it empty; `busy` belongs to the dialog.
 */
function ReplaceTokenForm({
  busy,
  setBusy,
  onCancel,
  onReplaced,
  onChanged,
}: {
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onCancel: () => void;
} & Pick<Actions, 'onReplaced' | 'onChanged'>) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<{ field: SlackErrorField; message: string } | null>(null);

  // The token was cleared with the failed attempt, so the next step is pasting one again.
  useEffect(() => {
    if (error !== null) inputRef.current?.focus();
  }, [error]);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const refreshToken = (inputRef.current?.value ?? '').trim();
    // Write-only: the token leaves the page with this request, whatever Slack says.
    if (inputRef.current !== null) inputRef.current.value = '';
    setBusy(true);
    setError(null);
    try {
      await replaceSlackConfigToken(refreshToken);
      onReplaced();
    } catch (err) {
      setBusy(false);
      // Before the state-changed check: a connected card has no https view to re-read into, so refreshing would loop.
      if (err instanceof SlackAdminError && err.code === 'public-origin-not-https') {
        setError(slackErrorCopy(err));
        return;
      }
      if (slackStateChanged(err)) {
        onChanged();
        return;
      }
      setError(slackErrorCopy(err));
    }
  }

  const tokenError = error !== null && error.field === 'refreshToken' ? error.message : null;

  return (
    <Form onSubmit={(e) => void submit(e)}>
      <DialogHeader>
        <DialogTitle>Replace the configuration token</DialogTitle>
        <DialogDescription>
          Do this when the token we have stops working, or when whoever generated it is leaving. Conversations keep
          working.
        </DialogDescription>
      </DialogHeader>
      <ol className="flex list-decimal flex-col gap-2 pl-5 text-sm">
        <li>
          Open <SlackAppsLink />. Under <strong>Your App Configuration Tokens</strong>, click{' '}
          <strong>Generate Token</strong> for this workspace. The token has to come from someone who can manage this
          Slack app.
        </li>
        <li>Paste its refresh token below. We keep it encrypted, and nobody can read it back.</li>
      </ol>
      <TokenField
        id="slack-replace-refresh-token"
        label="Refresh token"
        hint="Starts with xoxe-"
        inputRef={inputRef}
        error={tokenError}
        disabled={busy}
      />
      {error !== null && error.field === null && (
        <Notice tone="danger">{error.message}</Notice>
      )}
      <DialogFooter>
        {/* Cancel is disabled while Slack answers (FormActions does that). */}
        <FormActions submitLabel="Replace token" busy={busy} onCancel={onCancel} />
      </DialogFooter>
    </Form>
  );
}

function ReplaceTokenDialog({
  open,
  onOpenChange,
  onReplaced,
  onChanged,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
} & Pick<Actions, 'onReplaced' | 'onChanged'>) {
  const [busy, setBusy] = useState(false);
  // Escape and the overlay wait while Slack answers.
  const close = (next: boolean) => {
    if (busy) return;
    onOpenChange(next);
  };
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent>
        <ReplaceTokenForm
          busy={busy}
          setBusy={setBusy}
          onCancel={() => close(false)}
          // As with Rename: whichever way the request ended, the dialog closes itself.
          onReplaced={() => {
            setBusy(false);
            onOpenChange(false);
            onReplaced();
          }}
          onChanged={() => {
            setBusy(false);
            onOpenChange(false);
            onChanged();
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

function PendingCard({ status, ...actions }: { status: Extract<SlackStatus, { state: 'pending' }> } & Actions) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);

  async function resume() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const { installUrl } = await resumeSlackInstall();
      // The page is leaving for Slack, so it stays busy.
      goToSlack(installUrl);
    } catch (err) {
      setBusy(false);
      if (slackStateChanged(err)) {
        actions.onChanged();
        return;
      }
      setError(slackErrorCopy(err).message);
    }
  }

  return (
    <Section
      title="Finish in Slack"
      description="Almost there: finish installing the bot in Slack."
      action={<StatusBadge tone="warning" dot>Not finished</StatusBadge>}
    >
      <Card>
        <Stack gap="lg">
          <Stack gap="md">
            <Text role="meta">
              Started by {status.connectedBy} <Timestamp value={status.connectedAt} />. Bot name: {status.botName}.
            </Text>
            {error !== null && (
              <Notice tone="danger">{error}</Notice>
            )}
          </Stack>
          <Inline gap="xs">
            <AxButton intent="primary" busy={busy} onClick={() => void resume()}>
              Continue in Slack
            </AxButton>
            <AxButton intent="secondary" onClick={() => setConfirming(true)} disabled={busy}>
              Cancel
            </AxButton>
          </Inline>
          <DisconnectDialog open={confirming} onOpenChange={setConfirming} kind="pending" {...actions} />
        </Stack>
      </Card>
    </Section>
  );
}

function ConnectedCard({ status, ...actions }: { status: Extract<SlackStatus, { state: 'connected' }> } & Actions) {
  const [confirming, setConfirming] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [replacing, setReplacing] = useState(false);
  return (
    <Section
      title={`Connected to ${status.workspaceName !== '' ? status.workspaceName : 'Slack'}`}
      description="People can now DM the bot to talk to their own agent."
      action={<StatusBadge tone="success" dot>Connected</StatusBadge>}
    >
      <Card>
        <Stack gap="lg">
          <Stack gap="md">
            <KeyValueList
              items={[
                {
                  label: 'Bot name',
                  value: (
                    <Inline gap="md" justify="end">
                      <Text role="meta" inline>{status.botName}</Text>
                      <Button variant="outline" size="sm" onClick={() => setRenaming(true)}>
                        Rename
                      </Button>
                    </Inline>
                  ),
                },
                {
                  label: 'Configuration token',
                  value: (
                    <Inline gap="md" justify="end">
                      <Text role="meta" inline>
                        Added by {status.connectedBy} <Timestamp value={status.connectedAt} />
                      </Text>
                      <Button variant="outline" size="sm" onClick={() => setReplacing(true)}>
                        Replace
                      </Button>
                    </Inline>
                  ),
                },
              ]}
            />
          </Stack>
          <Inline gap="sm">
            <Button variant="outline" onClick={() => setConfirming(true)}>
              Disconnect
            </Button>
          </Inline>
          <RenameDialog
            open={renaming}
            onOpenChange={setRenaming}
            current={status.botName}
            onRenamed={actions.onRenamed}
            onChanged={actions.onChanged}
          />
          <ReplaceTokenDialog
            open={replacing}
            onOpenChange={setReplacing}
            onReplaced={actions.onReplaced}
            onChanged={actions.onChanged}
          />
          <DisconnectDialog open={confirming} onOpenChange={setConfirming} kind="connected" {...actions} />
        </Stack>
      </Card>
    </Section>
  );
}

function StatusView({
  status,
  onForgotten,
  ...actions
}: { status: SlackStatusRead; onForgotten: () => void } & Actions) {
  switch (status.state) {
    case 'unavailable':
      return <Unavailable />;
    case 'not-connected':
      return (
        <>
          <LeftoverAppsNote apps={status.leftoverApps} willRetry onForgotten={onForgotten} />
          {status.canConnect ? (
            <ConnectForm defaultBotName={status.defaultBotName} onChanged={actions.onChanged} />
          ) : (
            <NeedsHttps />
          )}
        </>
      );
    case 'pending':
      return (
        <>
          <LeftoverAppsNote apps={status.leftoverApps} willRetry={false} onForgotten={onForgotten} />
          <PendingCard status={status} {...actions} />
        </>
      );
    case 'connected':
      return (
        <>
          <LeftoverAppsNote apps={status.leftoverApps} willRetry={false} onForgotten={onForgotten} />
          <ConnectedCard status={status} {...actions} />
          <SlackBotRequests />
        </>
      );
  }
}

export function SlackTab() {
  const page = useAdminPage('slack');
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [notice, setNotice] = useState<TabNotice | null>(null);
  const seq = useRef(0);

  const read = useCallback(async () => {
    const mine = ++seq.current;
    setLoad({ kind: 'loading' });
    try {
      const status = await fetchSlackStatus();
      if (mine === seq.current) setLoad({ kind: 'ready', status });
    } catch {
      if (mine === seq.current) setLoad({ kind: 'error' });
    }
  }, []);

  useEffect(() => {
    void read();
    return () => {
      // Whatever is still in flight belongs to a tab that is gone.
      seq.current += 1;
    };
  }, [read]);

  const onDisconnected = useCallback(
    (tokenKept: boolean) => {
      setNotice({ kind: 'disconnected', tokenKept });
      void read();
    },
    [read],
  );
  const onRenamed = useCallback(
    (botName: string) => {
      setNotice({ kind: 'renamed', botName });
      void read();
    },
    [read],
  );
  const onReplaced = useCallback(() => {
    setNotice({ kind: 'replaced' });
    void read();
  }, [read]);
  const onChanged = useCallback(() => {
    setNotice({ kind: 'changed' });
    void read();
  }, [read]);
  // The note itself was the feedback: read again, and the app is gone from it.
  const onForgotten = useCallback(() => {
    void read();
  }, [read]);

  return (
    <SettingsPage {...page}>
      {notice?.kind === 'disconnected' && <DisconnectedNotice tokenKept={notice.tokenKept} />}
      {notice?.kind === 'renamed' && (
        <Notice tone="info">Renamed. People in Slack now see the bot as {notice.botName}.</Notice>
      )}
      {notice?.kind === 'replaced' && (
        <Notice tone="info">
          Token replaced. We now use it for this Slack app and for every other Slack app the same person made
          through AX. Don&apos;t revoke the token you just pasted: that&apos;s the one we use now.
        </Notice>
      )}
      {notice?.kind === 'changed' && (
        <Notice tone="info">This changed while you were here, so we&apos;ve refreshed it.</Notice>
      )}
      {load.kind === 'loading' && <AsyncState status="loading" skeleton="rows" loadingLabel="Loading Slack settings…" />}
      {load.kind === 'error' && (
        <AsyncState
          status="error"
          skeleton="rows"
          loadingLabel="Loading Slack settings…"
          error={{ message: "We couldn't load your Slack settings.", onRetry: () => void read() }}
        />
      )}
      {load.kind === 'ready' && (
        <StatusView
          status={load.status}
          onDisconnected={onDisconnected}
          onRenamed={onRenamed}
          onReplaced={onReplaced}
          onChanged={onChanged}
          onForgotten={onForgotten}
        />
      )}
      <SlackBotsCard
        onAppsChanged={() => void read()}
      />
    </SettingsPage>
  );
}
