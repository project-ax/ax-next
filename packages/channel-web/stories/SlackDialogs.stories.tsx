import type { Meta } from '@storybook/react-vite';
import { userEvent, waitFor, within } from 'storybook/test';
import { screen, type ScreenOptions } from './lib/screen';
import { FERN } from './data/base';
import { fernInSlack, fernTokenDead, slackConnected } from './data/slack';

export default { title: 'Slack dialogs' } satisfies Meta;

async function press(role: 'button' | 'menuitem', name: string): Promise<void> {
  await userEvent.click(await within(document.body).findByRole(role, { name }));
}

async function dialogOpen(name: string): Promise<void> {
  await within(document.body).findByRole('dialog', { name });
}

const fromAdmin = (play: NonNullable<ScreenOptions['play']>) =>
  screen({ path: '/workspace/settings/slack', heading: 'Slack', answers: slackConnected, play });

const fromAgent = (play: NonNullable<ScreenOptions['play']>, more: Partial<ScreenOptions> = {}) =>
  screen({
    path: `/workspace/agents/${FERN}/settings/slack`,
    heading: 'Fern settings',
    answers: fernInSlack,
    play,
    ...more,
  });

export const RenameFromAdmin = fromAdmin(async () => {
  await press('button', 'Rename');
  await dialogOpen('Rename the bot');
});

export const RenameFromAgent = fromAgent(async () => {
  await press('button', 'Actions for @fern');
  await press('menuitem', 'Rename');
  await dialogOpen('Rename the bot');
});

export const ReplaceTokenFromAdmin = fromAdmin(async () => {
  await press('button', 'Replace');
  await dialogOpen('Replace the configuration token');
});

/** An agent's own bot, from the admin page's list. */
export const ReplaceTokenFromAdminBots = fromAdmin(async () => {
  await press('button', 'Replace token for Fern');
  await dialogOpen('Replace your Slack token');
});

/** "Reconnect" shows only after Slack refuses a change, so this tries a rename first. */
export const ReplaceTokenFromAgent = fromAgent(
  async () => {
    await press('button', 'Actions for @fern');
    await press('menuitem', 'Rename');
    await press('button', 'Rename');
    await within(document.body).findByRole('alert');
    await press('button', 'Cancel');
    await waitFor(() => {
      if (document.querySelector('[role="dialog"]') !== null) throw new Error('still open');
    });
    await press('button', 'Reconnect');
    await dialogOpen('Replace your Slack token');
  },
  { answers: fernTokenDead, showsFailure: true },
);

export const DisconnectFromAdmin = fromAdmin(async () => {
  await press('button', 'Disconnect');
  await dialogOpen('Disconnect Slack?');
});

/** An agent's own bot, from the admin page's list. */
export const DisconnectFromAdminBots = fromAdmin(async () => {
  await press('button', 'Remove Fern from Slack');
  await dialogOpen('Remove @fern from Slack?');
});

export const DisconnectFromAgent = fromAgent(async () => {
  await press('button', 'Actions for @fern');
  await press('menuitem', 'Remove from Slack');
  await dialogOpen('Remove @fern from Slack?');
});
