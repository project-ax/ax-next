/**
 * "Replace your Slack token": the dialog where the person who set up a team
 * bot pastes a new configuration token (TASK-1173). Agent settings (the
 * Reconnect row on the Slack card, `ReconnectDialog` in `AgentSlackBotChanges`) and Admin › Slack open it. Each
 * passes its own request and its own words for a refusal, so the dialog never
 * knows which route it posts to. Only the bot's approver gets it: the surfaces
 * show it to nobody else, and the server refuses anyone else.
 *
 * The token is write-only, as in Admin › Slack's own Replace (`SlackTab`'s
 * `ReplaceTokenForm`). It goes in an uncontrolled password field
 * (`TokenField`), never React state. It is read once, trimmed, and cleared
 * before the request goes, whatever the answer, so a retry means pasting it
 * again. It is never rendered, and the dialog logs nothing: a refusal shows
 * only `errorCopy`'s words, never the error itself.
 *
 * Also as there, it is a package `FormDialog`, which owns the request: Escape,
 * the overlay and Cancel wait while Slack answers, and after any failure focus
 * goes back to the emptied token field. The dialog mounts on every opening (an
 * empty field, no old error). It calls back, then closes itself, and
 * `onClosed` runs once it has.
 */
import { useRef, useState } from 'react';
import { FormDialog, Markdown } from '@project-ax/ui';
import { SLACK_APPS_URL, TokenField } from './SlackConfigToken';

/**
 * The steps, as Markdown. Our own words only: this must never take server, agent or user text
 * (a bot name, a workspace name, an error), and any URL in it is one of our own constants.
 */
const REPLACE_TOKEN_STEPS = [
  `1. Open [Slack's app settings](${SLACK_APPS_URL}). Under **Your App Configuration Tokens**, find this workspace. Slack allows one token per person there, so if one is listed, revoke it, then click **Generate Token**.`,
  '2. Paste its refresh token below. We keep it encrypted, and nobody can read it back.',
].join('\n');

/** What a refusal says, and whether it belongs under the token field. */
type ReplaceError = { field: 'refreshToken' | null; message: string };

export interface BotTokenReplaceDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The bot the page showed, named in the description. */
  botName: string;
  /** Sends the pasted refresh token; rejects with the surface's own error. */
  replace: (refreshToken: string) => Promise<void>;
  /** The words for a refusal. Never the error's own text. */
  errorCopy: (err: unknown) => ReplaceError;
  /** A refusal meaning the page is out of date: `onStale`, then the dialog closes. */
  isStale: (err: unknown) => boolean;
  /** Slack accepted the token and the server holds it. The dialog closes next. */
  onReplaced: () => void;
  /** After the dialog has closed and focus has gone back to the opener (or stayed where something else put it). */
  onClosed?: () => void;
  /** The page is out of date: read it again. The dialog closes next. */
  onStale: () => void;
}

export function BotTokenReplaceDialog(props: BotTokenReplaceDialogProps) {
  // Mounted per opening: an empty field and no old error every time.
  if (!props.open) return null;
  return <ReplaceForm {...props} />;
}

function ReplaceForm({
  onOpenChange,
  botName,
  replace,
  errorCopy,
  isStale,
  onReplaced,
  onClosed,
  onStale,
}: BotTokenReplaceDialogProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [tokenError, setTokenError] = useState<string | null>(null);

  async function submit() {
    const refreshToken = (inputRef.current?.value ?? '').trim();
    // Write-only: the token leaves the page with this request, whatever Slack says.
    if (inputRef.current !== null) inputRef.current.value = '';
    setTokenError(null);
    try {
      await replace(refreshToken);
    } catch (err) {
      if (isStale(err)) {
        onStale();
        return;
      }
      const copy = errorCopy(err);
      if (copy.field === 'refreshToken') {
        setTokenError(copy.message);
        return 'keep-open' as const;
      }
      throw err;
    }
    onReplaced();
  }

  return (
    <FormDialog
      open
      onOpenChange={onOpenChange}
      size="md"
      title="Replace your Slack token"
      description={`Do this when the configuration token we have for you stops working. ${botName} stays in its channels, and nobody has to invite it again.`}
      submitLabel="Replace token"
      onSubmit={submit}
      errorMessage={(err) => errorCopy(err).message}
      // The token left with the failed attempt, so the next step is pasting one again.
      failureFocus={inputRef}
      {...(onClosed !== undefined ? { onClosed } : {})}
    >
      <Markdown text={REPLACE_TOKEN_STEPS} />
      <TokenField
        id="slack-bot-replace-refresh-token"
        label="Refresh token"
        hint="Starts with xoxe-"
        inputRef={inputRef}
        error={tokenError}
      />
    </FormDialog>
  );
}
