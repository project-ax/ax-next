/**
 * The two pieces of Slack's configuration-token step that more than one
 * surface shows (TASK-1167): the link to Slack's app settings, where the token
 * is generated, and the write-only field the token is pasted into. Admin ›
 * Slack and an agent's Slack card both use them, so the two
 * can't drift on how a token is asked for.
 */
import type { RefObject } from 'react';
import { TextField } from '@project-ax/ui';

const SLACK_APPS_URL = 'https://api.slack.com/apps';

export function SlackAppsLink() {
  return (
    <a
      href={SLACK_APPS_URL}
      target="_blank"
      rel="noopener noreferrer"
      className="font-medium text-primary underline underline-offset-4"
    >
      Slack&apos;s app settings
    </a>
  );
}

/**
 * A write-only field for one pasted configuration token: an uncontrolled
 * password field, so the token is never shown and never in React state.
 */
export function TokenField({
  id,
  label,
  hint,
  inputRef,
  error,
  disabled = false,
  required = false,
}: {
  id: string;
  label: string;
  hint: string;
  inputRef: RefObject<HTMLInputElement | null>;
  error: string | null;
  /** Inside a package dialog, leave it out: the dialog's body is disabled while its request is pending. */
  disabled?: boolean;
  /** The form can't go without it (an agent's bot request when the server holds no token for the person). */
  required?: boolean;
}) {
  return (
    <TextField
      id={id}
      ref={inputRef}
      label={label}
      description={hint}
      error={error ?? undefined}
      type="password"
      autoComplete="off"
      disabled={disabled}
      required={required}
    />
  );
}
