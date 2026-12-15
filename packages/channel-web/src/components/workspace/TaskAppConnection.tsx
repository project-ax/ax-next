import { useEffect, useState } from 'react';
import { RoutineWebhookStatusOutputSchema, type RoutineWebhookStatus, type WebhookDetectedApp, type WebhookRefusalReason } from '@ax/routines-contract';
import { routineApi } from '@/lib/routines';
import { AsyncState, Button, CustomSection, Inline, Stack, Text, Timestamp } from '@project-ax/ui';
import { AppConnectionStatus } from '@/composites/AppConnectionStatus';
const reasons: Record<WebhookRefusalReason, string> = {
  signature: 'the signature didn’t match. Check the signing secret',
  secret: 'the signing secret wasn’t available. Save it and try again',
  'invalid-body': 'the update couldn’t be read', 'unsupported-content': 'the app sent an unsupported format',
  'event-filter': 'the event wasn’t selected in app setup', 'delivery-id': 'the delivery ID wasn’t valid',
  capacity: 'the update queue or storage limit was reached. The app can retry later',
  unavailable: 'the task couldn’t accept updates just then. The app can retry later',
  paused: 'the task was paused or done', 'too-large': 'the update was larger than 1 MB',
};
/** The app the host detected from a delivery's signature (TASK-1026). */
const apps: Record<WebhookDetectedApp, string> = { stripe: 'Stripe', slack: 'Slack', zendesk: 'Zendesk', github: 'GitHub', linear: 'Linear', other: 'Signed app' };
/** Remount this read when private setup changes. Failed refreshes clear earlier connection claims. */
export function TaskAppConnection({ agentId, routineId }: { agentId: string; routineId: string }) {
  const [status, setStatus] = useState<RoutineWebhookStatus | null>(null);
  const [failed, setFailed] = useState(false);
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    let active = true;
    setStatus(null); setFailed(false);
    void routineApi.getWebhookStatus({ agentId, routineId }).then(raw => {
      const value = RoutineWebhookStatusOutputSchema.parse(raw);
      if (value.agentId !== agentId || value.routineId !== routineId) throw new Error('Scope changed');
      if (active) setStatus(value);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [agentId, routineId, generation]);
  const refresh = () => { setStatus(null); setFailed(false); setGeneration(value => value + 1); };
  const name = status?.app ? apps[status.app] : 'App';
  // Evidence saved before app detection has a checked signature but no app, so whether it had a timestamp is unknown.
  const timestampUnknown = status?.app === null;
  const noTimestamp = !!status?.signatureChecked && !status.timestampChecked && !timestampUnknown;
  return <Stack gap="md">
    <Text>Send a test from the other app’s webhook settings, then check the connection here. An accepted test follows the task’s usual update rules and may start paid work.</Text>
    {failed ? <AsyncState status="error" skeleton="lines" loadingLabel="Checking app connection"
      error={{ message: 'We couldn’t check the connection.', onRetry: refresh }} />
      : status ? <CustomSection reason="No package part is a live region over several lines, and the package has no bulleted list.">
        <AppConnectionStatus refusals={status.refusals.length > 0 ? {
          lead: <>Updates turned away since <Timestamp value={status.windowStart} />:</>,
          items: status.refusals.map(item => ({ key: item.reason, text: `${item.count} because ${reasons[item.reason]}.` })),
        } : undefined}>
          <Text>{status.lastAcceptedAt ? <>{name} connected · last accepted update <Timestamp value={status.lastAcceptedAt} /> · {status.signatureChecked ? (noTimestamp ? 'signature checked, no timestamp' : 'signature checked') : 'signature not checked'}</>
            : status.verifiedAt ? <>{name} address verified <Timestamp value={status.verifiedAt} /> · Waiting for the first update</>
              : status.setupReady ? 'Waiting for the first update' : 'Waiting for setup'}</Text>
          {status.lastAcceptedAt && noTimestamp && <Text role="meta">This app doesn’t sign the time it sent each update, so we can’t spot an old update that’s sent again.</Text>}
          {status.lastAcceptedAt && <Text role="meta">Accepted means safely received. Check Updates for the check-in’s result.</Text>}
        </AppConnectionStatus>
      </CustomSection> : <AsyncState status="loading" skeleton="lines" loadingLabel="Checking app connection" />}
    <Inline><Button type="button" intent="secondary" disabled={!status && !failed} onClick={refresh}>Check connection</Button></Inline>
  </Stack>;
}
