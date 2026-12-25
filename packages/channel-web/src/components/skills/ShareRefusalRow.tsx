/** An admin said no to sharing a skill of yours: a line on your own Today, until you put it away. Nobody else hears of it. */
import { useRef } from 'react';
import type { ShareRefusal } from '@ax/skills';
import { Button, ListRow } from '@project-ax/ui';
import { returnFocusToConsentRegion } from '@/lib/consent-focus';
import { logRequestFailure } from '@/lib/http';
import { settleShareRefusal } from '@/lib/skill-sharing';
import { putAwayShareRefusal } from '@/lib/skills-api';

export function ShareRefusalRow({ refusal: { requestId, title, wasChange } }: { refusal: ShareRefusal }) {
  const row = useRef<HTMLElement>(null);
  function putAway(): void {
    // The row takes the button with it.
    returnFocusToConsentRegion(row.current);
    settleShareRefusal(requestId);
    // One that wasn't put away comes back the next time the page is loaded.
    putAwayShareRefusal(requestId).catch((e: unknown) => logRequestFailure(e, 'skill-share-refusal'));
  }
  return (
    <ListRow
      title={wasChange ? `Your change to “${title}” wasn’t shared.` : `“${title}” wasn’t shared.`}
      titleRef={row}
      description={wasChange ? 'Everyone else keeps the earlier version.' : 'Only your agents know it.'}
      trailing={<Button intent="quiet" size="sm" aria-label={`OK, ${title}`} onClick={putAway}>OK</Button>}
    />
  );
}
