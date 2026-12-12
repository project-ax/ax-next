/**
 * The three dialogs a manager opens from the live card (TASK-1171, TASK-1173,
 * TASK-1187): Rename and Change picture (from the card's ⋯), and Reconnect (from
 * the card's "Changes to … can't reach Slack right now" row). `AgentSlackBot`'s
 * `Live` owns which is open; each dialog owns its own busy state.
 *
 * Rename and picture go to the server, which uses the token of whoever set the
 * bot up: nobody approves anything again and nobody has to invite the bot
 * again. If that token stopped working, nothing changes and the dialog says what
 * to do and who can (`agentSlackBotChangeErrorCopy`), and calls `onTokenDead`
 * so the card can show its problem row with Reconnect (the status carries no
 * word about the token, so a refused change is how the page finds out).
 *
 * Rename is modelled on Admin › Slack's `RenameDialog`: a package `FormDialog`
 * owns the request and ignores close requests while Slack answers, and the form
 * mounts on every opening (prefilled, no leftover error). A refusal says why in
 * the dialog, which stays open; a stale one or a rename that lands closes it. A
 * rename that lands reads the status again; the card's title then shows the
 * @handle the server read again after the rename (the display name people type,
 * which follows it: TASK-1185).
 *
 * Change picture is modelled on BrandingTab's hidden file input. The browser
 * draws the pick on a white square (`drawPickedSlackAvatar`) and shows exactly
 * that, and the PNG shown is the PNG sent. AX keeps no copy, so a saved picture
 * changes nothing in the status: `onSaved` tells the card to say Slack has it,
 * and nothing is read again.
 *
 * Reconnect is the shared `BotTokenReplaceDialog` (components/slack), which
 * Admin › Slack opens too, and where the pasted token is write-only. Like a
 * picture, a reconnect changes nothing in the status: `onReconnected` tells the
 * card to clear its row and say the token was replaced. The server answers
 * anyone but the person who set the bot up 403 `not-approver`, so the card
 * offers it only to them.
 *
 * Every sentence comes from `lib/agent-slack.ts`, `lib/slack-token-copy.ts`, the
 * shared dialog, or the pinned copy below.
 */
import { useRef, useState } from 'react';
import { BotTokenReplaceDialog } from '@/components/slack/BotTokenReplaceDialog';
import { FilePicker, FormDialog, Image, Notice, Stack, TextField } from '@project-ax/ui';
import {
  AGENT_SLACK_BOT_CHANGE_COPY,
  agentSlackBotChangeErrorCopy,
  agentSlackBotReplaceErrorCopy,
  agentSlackBotReplaceStale,
  agentSlackBotStale,
  agentSlackBotTokenDead,
  renameAgentSlackBot,
  replaceAgentSlackBotToken,
  setAgentSlackBotPicture,
  type AgentSlackBot as Bot,
} from '@/lib/agent-slack';
import { ALLOWED_LOGO_TYPES } from '@/lib/branding';
import { logRequestFailure } from '@/lib/http';
import { drawPickedSlackAvatar } from '@/lib/slack-avatar';

type Live = Extract<Bot, { state: 'live' }>;

export function ReconnectDialog({
  open,
  onOpenChange,
  agentId,
  bot,
  onReconnected,
  onClosed,
  onStale,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  agentId: string;
  bot: Live;
  /** The token was replaced: nothing in the status changes, so the card says so itself. */
  onReconnected: () => void;
  /** After the dialog has closed and focus has gone back to the opener (or stayed where something else put it). */
  onClosed?: () => void;
  /** A refusal that says the page is out of date: read the status again. */
  onStale: () => void;
}) {
  return (
    <BotTokenReplaceDialog
      open={open}
      onOpenChange={onOpenChange}
      botName={bot.botName}
      replace={(refreshToken) => replaceAgentSlackBotToken(agentId, refreshToken)}
      errorCopy={agentSlackBotReplaceErrorCopy}
      isStale={agentSlackBotReplaceStale}
      onReplaced={onReconnected}
      {...(onClosed !== undefined ? { onClosed } : {})}
      onStale={onStale}
    />
  );
}

interface ChangeDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  agentId: string;
  bot: Live;
  /** A refusal said the bot's token stopped working: the card shows its row. */
  onTokenDead: () => void;
  /** Read the status again: a rename landed, or a refusal said the page is out of date. */
  onChanged: () => void;
}

// Both dialogs mount per opening: Rename prefilled with the current name, Picture with nothing picked, neither with an
// old error.
export function RenameDialog(props: ChangeDialogProps) {
  if (!props.open) return null;
  return <RenameForm {...props} />;
}

function RenameForm({ onOpenChange, agentId, bot, onTokenDead, onChanged }: ChangeDialogProps) {
  const [name, setName] = useState(bot.botName);
  const [nameError, setNameError] = useState<string | null>(null);

  async function submit() {
    setNameError(null);
    try {
      await renameAgentSlackBot(agentId, name);
    } catch (err) {
      logRequestFailure(err, 'agent-slack');
      if (agentSlackBotStale(err)) {
        onChanged();
        return;
      }
      // The dialog stays open and says what to do and who can; the card shows its row too.
      if (agentSlackBotTokenDead(err)) onTokenDead();
      const copy = agentSlackBotChangeErrorCopy(err, bot);
      if (copy.field === 'botName') {
        setNameError(copy.message);
        return 'keep-open' as const;
      }
      throw err;
    }
    onChanged();
  }

  return (
    <FormDialog
      open
      onOpenChange={onOpenChange}
      size="sm"
      title="Rename the bot"
      description="Only the name changes. It stays in the channels it's in, and nobody has to invite it again."
      submitLabel="Rename"
      onSubmit={submit}
      errorMessage={(err) => agentSlackBotChangeErrorCopy(err, bot).message}
    >
      <TextField
        label="Bot name"
        description="The name people see in Slack."
        value={name}
        onChange={setName}
        error={nameError ?? undefined}
      />
    </FormDialog>
  );
}

export function PictureDialog(props: ChangeDialogProps & { onSaved: () => void }) {
  if (!props.open) return null;
  return <PictureForm {...props} />;
}

function PictureForm({ onOpenChange, agentId, bot, onTokenDead, onSaved, onChanged }: ChangeDialogProps & { onSaved: () => void }) {
  // The latest pick wins: a slower drawing of an earlier one is dropped.
  const pickRef = useRef(0);
  // undefined: nothing picked. null: the browser couldn't draw it. string: the PNG Slack gets.
  const [png, setPng] = useState<string | null | undefined>(undefined);

  async function choose(file: File) {
    const mine = ++pickRef.current;
    const drawn = await drawPickedSlackAvatar(file);
    if (pickRef.current === mine) setPng(drawn);
  }

  async function submit() {
    // Narrowing guard: Save is disabled until a PNG is drawn, so this isn't reached; if it were, stay open.
    if (typeof png !== 'string') return 'keep-open' as const;
    try {
      await setAgentSlackBotPicture(agentId, png);
    } catch (err) {
      logRequestFailure(err, 'agent-slack');
      if (agentSlackBotStale(err)) {
        onChanged();
        return;
      }
      // The dialog stays open and says what to do and who can; the card shows its row too.
      if (agentSlackBotTokenDead(err)) onTokenDead();
      throw err;
    }
    onSaved();
  }

  return (
    <FormDialog
      open
      onOpenChange={onOpenChange}
      size="md"
      title="Change the bot's picture"
      description="Pick an image from your computer. We'll center it on a white square for Slack."
      submitLabel="Save picture"
      submitDisabled={typeof png !== 'string'}
      onSubmit={submit}
      errorMessage={(err) => agentSlackBotChangeErrorCopy(err, bot).message}
    >
      <Stack gap="sm" align="start">
        <FilePicker
          label={png === undefined ? 'Choose an image' : 'Choose another'}
          accept={ALLOWED_LOGO_TYPES.join(',')}
          intent="secondary"
          onFiles={(files) => {
            const [file] = files;
            if (file !== undefined) void choose(file);
          }}
        />
        {typeof png === 'string' && (
          <Image src={`data:image/png;base64,${png}`} alt="The new picture" size="lg" framed />
        )}
      </Stack>
      {/* The chosen file, not the request: the browser couldn't draw it. */}
      {png === null && <Notice tone="danger">{AGENT_SLACK_BOT_CHANGE_COPY.badPicture}</Notice>}
    </FormDialog>
  );
}
