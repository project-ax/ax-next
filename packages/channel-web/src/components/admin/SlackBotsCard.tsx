/**
 * "Team agents' own bots" in Admin › Slack (TASK-1172): every bot a team admin
 * gave a team agent, who set it up, whether it is live, and a Remove. An
 * admin who is offboarding someone reads this list to see which bots need
 * rebuilding: when the person who set one up has left, nobody can change its
 * Slack app any more.
 *
 * It is its own card, read from its own route (`lib/slack-bots-admin.ts`), and
 * SlackTab renders it OUTSIDE its status switch: the status is read again after
 * every shared-app action, and a card inside it would unmount and lose its own
 * note with it. Bots outlive the shared app, so the card does not wait for it.
 *
 *   the first read in flight                 a placeholder, so a slow read is
 *                                            not mistaken for "no bots"
 *   no bots, or a server without the route   nothing at all
 *   a read that fails or hangs               an alert with Try again, never
 *                                            "no bots" (an admin relies on this;
 *                                            the client gives up after
 *                                            REQUEST_TIMEOUT_MS)
 *   after a Remove, or finding someone       the list is read again and the tab
 *   else already did it                      is told its apps changed; when
 *                                            the Slack app couldn't be deleted,
 *                                            a note says so and outlives that
 *                                            re-read (and an emptied list)
 *
 * Each row carries only what an admin reads: a bot's name and @handle, its
 * approver's name (or "A former member"), when it was asked for and whether it
 * is live. The bot's install id is the key Remove and Replace take and is
 * never drawn.
 *
 * Replace token (TASK-1173): on a live row the viewer set up, it opens the shared
 * `BotTokenReplaceDialog`, where the pasted token is write-only. Only the
 * approver gets it (`viewerIsApprover`), and the server refuses anyone else. A
 * replace changes nothing the list shows, so it isn't read again: the card says
 * "Token replaced" and that note outlives a re-read like `leftOver` does. A
 * refusal that says the row is out of date (rebuilt, claimed or removed in
 * another tab) closes the dialog and reads the list again.
 *
 * A live bot whose approver is gone says "Needs rebuilding": nobody can replace
 * its token any more. Removing it is how it gets rebuilt, and the shared
 * `BotRemoveDialog` says so.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { BotRemoveDialog } from '@/components/slack/BotRemoveDialog';
import { BotTokenReplaceDialog } from '@/components/slack/TokenReplaceDialog';
import { AsyncState, Button, Card, DataTable, Inline, Notice, Section, Stack, StatusBadge, Text, Timestamp, type DataTableColumn } from '@project-ax/ui';
import { logRequestFailure } from '@/lib/http';
import {
  disconnectTeamBot,
  fetchSlackBots,
  replaceTeamBotToken,
  teamBotGone,
  teamBotReplaceErrorCopy,
  teamBotReplaceStale,
  type AdminSlackBot,
} from '@/lib/slack-bots-admin';
import { BOT_TOKEN_COPY } from '@/lib/slack-token-copy';

type Load = { kind: 'loading' } | { kind: 'error' } | { kind: 'ready'; bots: AdminSlackBot[] };

const GENERIC_FAILURE = 'Something went wrong. Try again in a minute.';

export interface SlackBotsCardProps {
  /** A bot's Slack app was deleted or listed as left over: the tab's own status may have changed too. */
  onAppsChanged: () => void;
}

export function SlackBotsCard({ onAppsChanged }: SlackBotsCardProps) {
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [asking, setAsking] = useState<AdminSlackBot | null>(null);
  // The bot whose Slack app a removal couldn't delete. Held here, apart from the list, so it outlasts the re-read.
  const [leftOver, setLeftOver] = useState<AdminSlackBot | null>(null);
  // The bot whose token dialog is open, and the note a replace leaves. Held apart from the list too: a replace doesn't re-read it.
  const [replacing, setReplacing] = useState<AdminSlackBot | null>(null);
  const [replaced, setReplaced] = useState<string | null>(null);
  const seq = useRef(0);

  const read = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const out = await fetchSlackBots();
      if (mine === seq.current) setLoad({ kind: 'ready', bots: out.state === 'ready' ? out.bots : [] });
    } catch (err) {
      logRequestFailure(err, 'slack-bots-admin');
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

  function gone(bot: AdminSlackBot, appDeleted: boolean) {
    setAsking(null);
    // The server has said it is gone: drop its row now, and read again to be sure.
    setLoad((was) =>
      was.kind === 'ready' ? { kind: 'ready', bots: was.bots.filter((b) => b.installId !== bot.installId) } : was,
    );
    if (!appDeleted) setLeftOver(bot);
    void read();
    onAppsChanged();
  }

  function staleRow() {
    setAsking(null);
    setReplacing(null);
    void read();
    // Whoever got there first may have left a Slack app behind: the tab's list of those is out of date too.
    onAppsChanged();
  }

  const bots = load.kind === 'ready' ? load.bots : [];
  const anyFormerMember = bots.some((b) => b.approver === null);

  const columns: DataTableColumn<AdminSlackBot>[] = [
    {
      key: 'bot',
      header: 'Bot',
      grow: true,
      cell: (bot) => (
        <Stack gap="xs">
          <Text role="body-strong">{bot.botName}</Text>
          {bot.handle !== null && <Text role="meta">@{bot.handle}</Text>}
        </Stack>
      ),
    },
    {
      key: 'approver',
      header: 'Set up by',
      wrap: true, // A person's name can be any length.
      cell: (bot) => (bot.approver !== null ? bot.approver : <StatusBadge tone="warning" dot>A former member</StatusBadge>),
    },
    { key: 'added', header: 'Added', cell: (bot) => <Timestamp value={bot.addedAt} /> },
    {
      key: 'status',
      header: 'Status',
      cell: (bot) =>
        bot.state === 'live' ? (
          bot.approver === null ? (
            <StatusBadge tone="warning" dot>Needs rebuilding</StatusBadge>
          ) : (
            <StatusBadge tone="success" dot>Live</StatusBadge>
          )
        ) : (
          <StatusBadge tone="warning" dot>Not finished</StatusBadge>
        ),
    },
    {
      key: 'actions',
      header: 'Actions',
      hideHeader: true,
      align: 'end',
      cell: (bot) => (
        <Inline gap="sm" justify="end">
          {bot.state === 'live' && bot.viewerIsApprover && (
            <Button
              size="sm"
              aria-label={`Replace token for ${bot.botName}`}
              onClick={() => {
                setReplaced(null);
                setReplacing(bot);
              }}
            >
              Replace token
            </Button>
          )}
          <Button
            size="sm"
            aria-label={bot.state === 'live' ? `Remove ${bot.botName} from Slack` : `Stop setting up ${bot.botName}`}
            onClick={() => setAsking(bot)}
          >
            {bot.state === 'live' ? 'Remove' : 'Stop setting up'}
          </Button>
        </Inline>
      ),
    },
  ];

  return (
    <>
      {leftOver !== null && (
        <Notice tone="info">
          {leftOver.state === 'live'
            ? `We removed ${leftOver.botName}, but we couldn't confirm its Slack app was deleted, so it may still be in Slack.`
            : `We stopped setting up ${leftOver.botName}, but we couldn't confirm its Slack app was deleted.`}{' '}
          It&apos;s listed above, with the Slack apps we couldn&apos;t delete.
        </Notice>
      )}
      {replaced !== null && (
        <Notice tone="info">{BOT_TOKEN_COPY.replaced(replaced)}</Notice>
      )}
      {load.kind === 'error' && (
        <Notice tone="danger" action={{ label: 'Try again', onClick: () => void read() }}>
          We couldn&apos;t load the team agents&apos; own bots.
        </Notice>
      )}
      {load.kind === 'loading' && (
        // No title yet: the card may turn out to have nothing to show, and a heading that vanished would read as a glitch.
        // (The AsyncState announces this wait itself, as a polite status; the tab's own loading above is an earlier, separate wait.)
        <Card>
          <Stack gap="lg">
            <Stack gap="md">
              <AsyncState status="loading" skeleton="rows" loadingLabel="Loading the team agents' own bots" />
            </Stack>
          </Stack>
        </Card>
      )}
      {bots.length > 0 && (
        <Section
          title="Team agents' own bots"
          description="A team admin can give a team agent its own bot. Only the person who set one up can change its Slack app."
        >
          <Card>
            <Stack gap="lg">
              <Stack gap="sm">
                <DataTable
                  caption="Team agents' own bots"
                  hideCaption
                  stack="wide"
                  columns={columns}
                  rows={bots}
                  rowKey={(bot) => bot.installId}
                  loading={false}
                  loadingLabel="Loading the team agents' own bots"
                  error={null}
                  empty={{ title: 'No team agent bots yet.' }}
                />
                {anyFormerMember && (
                  <Text role="meta">
                    When the person who set up a bot has left, nobody can replace its Slack token any more, so it needs
                    rebuilding: remove it here, and a team admin of its agent can set up a new one.
                  </Text>
                )}
              </Stack>
            </Stack>
          </Card>
        </Section>
      )}
      {replacing !== null && (
        <BotTokenReplaceDialog
          open
          onOpenChange={(open) => {
            if (!open) setReplacing(null);
          }}
          botName={replacing.botName}
          replace={(refreshToken) => replaceTeamBotToken(replacing.installId, refreshToken)}
          errorCopy={teamBotReplaceErrorCopy}
          isStale={teamBotReplaceStale}
          onReplaced={() => setReplaced(replacing.botName)}
          onStale={staleRow}
        />
      )}
      <RemoveBotDialog
        bot={asking}
        onClose={() => setAsking(null)}
        onGone={gone}
        onStale={staleRow}
      />
    </>
  );
}

function RemoveBotDialog({
  bot,
  onClose,
  onGone,
  onStale,
}: {
  bot: AdminSlackBot | null;
  onClose: () => void;
  onGone: (bot: AdminSlackBot, appDeleted: boolean) => void;
  /** Someone got there first: the row is out of date. */
  onStale: () => void;
}) {
  // The last bot asked about, so the words stay put while the dialog closes.
  const shown = useRef<AdminSlackBot | null>(null);
  if (bot !== null) shown.current = bot;
  const b = shown.current;

  async function confirm() {
    if (bot === null) return;
    try {
      const { appDeleted } = await disconnectTeamBot(bot.installId);
      onGone(bot, appDeleted);
    } catch (err) {
      logRequestFailure(err, 'slack-bots-admin');
      // Someone got there first: the row is out of date. Refresh it and let the dialog close.
      if (teamBotGone(err)) {
        onStale();
        return;
      }
      throw err;
    }
  }

  return (
    <BotRemoveDialog
      open={bot !== null}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      botName={b?.botName ?? ''}
      handle={b?.handle ?? null}
      pending={b?.state === 'pending'}
      needsRebuilding={b?.state === 'live' && b.approver === null}
      remove={confirm}
      errorMessage={() => GENERIC_FAILURE}
    />
  );
}
