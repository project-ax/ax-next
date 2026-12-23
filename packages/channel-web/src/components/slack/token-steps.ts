/**
 * The steps for getting a Slack configuration token, as Markdown: every surface that asks for one takes its words from
 * here. Our own words only: these must never take server, agent or user text (a bot name, a workspace name, an error),
 * and any URL in them is one of our own constants.
 */
import { SLACK_APPS_URL } from './SlackConfigToken';

const OPEN_SETTINGS = `1. Open [Slack's app settings](${SLACK_APPS_URL}). Under **Your App Configuration Tokens**,`;
const PASTE_REFRESH = '2. Paste its refresh token below. We keep it encrypted, and nobody can read it back.';

/** Admin › Slack, connecting the workspace: both values are pasted. */
export const CONNECT_TOKEN_STEPS = [
  `${OPEN_SETTINGS} click **Generate Token** for your workspace.`,
  '2. Paste both values below. We keep only the refresh token, encrypted, and nobody can read it back.',
  "3. Pick the bot's name and click **Connect**. Slack will ask you to **Allow** it.",
].join('\n');

/** One agent's own bot, whether an admin approves a request or the person installs it themselves. */
export const BOT_SETUP_TOKEN_STEPS = [
  `${OPEN_SETTINGS} click **Generate Token** for your workspace.`,
  '2. Paste the refresh token below. We keep it for every Slack app you set up here, so you only do this once.',
].join('\n');

/** Admin › Slack, replacing the workspace's token: anyone who can manage the app can make one. */
export const WORKSPACE_REPLACE_TOKEN_STEPS = [
  `${OPEN_SETTINGS} click **Generate Token** for this workspace. The token has to come from someone who can manage this Slack app.`,
  PASTE_REFRESH,
].join('\n');

/** Replacing the token of the person who set an agent's bot up: only theirs will do, and Slack allows them one. */
export const BOT_REPLACE_TOKEN_STEPS = [
  `${OPEN_SETTINGS} find this workspace. Slack allows one token per person there, so if one is listed, revoke it, then click **Generate Token**.`,
  PASTE_REFRESH,
].join('\n');
