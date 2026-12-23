/**
 * The dialog for pasting a new Slack configuration token over the one we hold. `TokenReplaceDialog` is the dialog;
 * `BotTokenReplaceDialog` is it with the words for one agent's own bot (TASK-1173).
 *
 * Admin › Slack opens the first for the workspace's token. The agent's Slack card (`ReconnectDialog` in
 * `AgentSlackBotChanges`) and Admin › Slack's list of bots open the second, for the bot's approver only: the surfaces
 * show it to nobody else, and the server refuses anyone else. Each passes its own request and its own words for a
 * refusal, so the dialog never knows which route it posts to.
 *
 * The token is write-only. It goes in an uncontrolled password field (`TokenField`), never React state. It is read once,
 * trimmed, and cleared before the request goes, whatever the answer, so a retry means pasting it again. It is never
 * rendered, and the dialog logs nothing: a refusal shows only `errorCopy`'s words, never the error itself.
 *
 * The package `FormDialog` owns the request: Escape, the overlay and Cancel wait while Slack answers, and after any
 * failure focus goes back to the emptied token field. The dialog mounts on every opening (an empty field, no old error).
 * It calls back, then closes itself, and `onClosed` runs once it has.
 */
import { useRef, useState } from 'react';
import { FormDialog, Markdown } from '@project-ax/ui';
import { TokenField } from './SlackConfigToken';
import { BOT_REPLACE_TOKEN_STEPS, WORKSPACE_REPLACE_TOKEN_STEPS } from './token-steps';

const STEPS = { workspace: WORKSPACE_REPLACE_TOKEN_STEPS, bot: BOT_REPLACE_TOKEN_STEPS };

/** What a refusal says, and whether it belongs under the token field. */
type ReplaceError = { field: string | null; message: string };

export interface TokenReplaceDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  /** Whose token: picks the steps. A key, not text, because the steps are Markdown and must stay our own words. */
  steps: keyof typeof STEPS;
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

export function TokenReplaceDialog(props: TokenReplaceDialogProps) {
  // Mounted per opening: an empty field and no old error every time.
  if (!props.open) return null;
  return <ReplaceForm {...props} />;
}

/** For one agent's own bot, whose token belongs to the person who set it up. */
export function BotTokenReplaceDialog({
  botName,
  ...rest
}: Omit<TokenReplaceDialogProps, 'title' | 'description' | 'steps'> & {
  /** The bot the page showed, named in the description. */
  botName: string;
}) {
  return (
    <TokenReplaceDialog
      {...rest}
      title="Replace your Slack token"
      description={`Do this when the configuration token we have for you stops working. ${botName} stays in its channels, and nobody has to invite it again.`}
      steps="bot"
    />
  );
}

function ReplaceForm({
  onOpenChange,
  title,
  description,
  steps,
  replace,
  errorCopy,
  isStale,
  onReplaced,
  onClosed,
  onStale,
}: TokenReplaceDialogProps) {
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
      title={title}
      description={description}
      submitLabel="Replace token"
      onSubmit={submit}
      errorMessage={(err) => errorCopy(err).message}
      // The token left with the failed attempt, so the next step is pasting one again.
      failureFocus={inputRef}
      {...(onClosed !== undefined ? { onClosed } : {})}
    >
      <Markdown text={STEPS[steps]} />
      <TokenField
        id="slack-replace-refresh-token"
        label="Refresh token"
        hint="Starts with xoxe-"
        inputRef={inputRef}
        error={tokenError}
      />
    </FormDialog>
  );
}
