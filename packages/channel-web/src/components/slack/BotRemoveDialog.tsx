/**
 * Asks before taking one agent's own bot out of Slack. Admin › Slack's list and the agent's Slack card both open it, so
 * the two say the same thing about the same action. (Disconnecting the whole workspace is a different action with its own
 * dialog, in `SlackTab`.) Each passes its own request; one that resolves closes the dialog, one that throws stays open.
 */
import { ConfirmAction } from '@project-ax/ui';
import { botWho } from '@/lib/agent-slack';

export interface BotRemoveDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  botName: string;
  /** Its @handle in Slack, without the @. Null when we don't know it. */
  handle: string | null;
  /** Nobody finished setting it up: there is no bot in Slack yet, only a started Slack app. */
  pending?: boolean;
  /** Its approver has left, so removing it is how it gets rebuilt. */
  needsRebuilding?: boolean;
  remove: () => Promise<void>;
  /** The words for a failure. Never the error's own text. */
  errorMessage: (err: unknown) => string;
}

export function BotRemoveDialog({
  open,
  onOpenChange,
  botName,
  handle,
  pending = false,
  needsRebuilding = false,
  remove,
  errorMessage,
}: BotRemoveDialogProps) {
  const words = pending
    ? {
        title: `Stop setting up ${botName}?`,
        description: "We'll delete the Slack app that was started for it. A team admin can ask for a bot again any time.",
        confirmLabel: 'Stop setting up',
      }
    : {
        title: `Remove ${botWho({ botName, handle })} from Slack?`,
        description: `${botName} leaves every Slack channel it's in, and ${handle !== null ? `@${handle}` : 'mentioning it'} stops working. We'll delete its Slack app.${
          needsRebuilding
            ? " Its approver has left, so this is how it gets rebuilt: once it's removed, a team admin of its agent sets up a new one from the agent's settings, and every channel needs /invite again."
            : ''
        }`,
        confirmLabel: 'Remove',
      };
  return <ConfirmAction open={open} onOpenChange={onOpenChange} {...words} errorMessage={errorMessage} onConfirm={remove} />;
}
