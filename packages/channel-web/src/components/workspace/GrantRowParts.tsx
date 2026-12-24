/**
 * What every grant row shares, whatever it asks for: the box its body sits in,
 * how its yes ends, and the row it leaves behind when the agent did not start
 * again. `GrantRow` (a skill, a site) and `ConnectorGrantRow` (a connector) are
 * the two readers.
 */
import type { ReactElement, ReactNode, Ref } from 'react';
import { Button, CustomSection, Inline, ListRow, Stack, Text } from '@project-ax/ui';
import { GrantScope } from '@/composites/GrantScope';
import {
  GRANT_NOT_RESUMED,
  GRANT_NOT_RESUMED_BUSY,
  GRANT_NOT_RESUMED_DISMISS,
  GRANT_NOT_RESUMED_ELSEWHERE,
} from '@/lib/grant-copy';
import type { WorkspaceGrant } from '@/lib/workspace-grant-store';
import type { GrantResume } from '@/lib/workspace-resume';

/**
 * EVERY ROW'S BODY SITS IN ITS SCOPE: the `grant-<key>` handle tests find a row
 * by, and the node an answer that removes the row hands focus up from.
 */
export function GrantBody({
  grantKey,
  scopeRef,
  children,
}: {
  grantKey: string;
  scopeRef: Ref<HTMLDivElement>;
  children: ReactNode;
}): ReactElement {
  return (
    <CustomSection reason="No package part gives a row's body a test id or a ref: tests find a grant by the id, and an answer that removes the row hands focus up from the ref.">
      <GrantScope testId={`grant-${grantKey}`} scopeRef={scopeRef}>
        {children}
      </GrantScope>
    </CustomSection>
  );
}

/** The grant landed and the agent did not pick up again; which sentence says so depends on why. */
export type GrantStall = 'here' | 'elsewhere' | 'busy';

/**
 * Pick the stopped agent back up. `null` when it did start again: the row can go.
 *
 * `onGranted` must not reject (its own doc says so) and this catches anyway —
 * because the alternative is that a bug in the resume path tells the person
 * their yes failed when it is the one thing that definitely worked.
 */
export async function pickTurnUp(
  grant: WorkspaceGrant,
  onGranted: (grant: WorkspaceGrant) => Promise<GrantResume>,
): Promise<GrantStall | null> {
  let resumed: GrantResume = false;
  try {
    resumed = await onGranted(grant);
  } catch (e) {
    console.warn('[workspace] the resume after a grant threw', e);
  }
  if (resumed === true) return null;
  if (resumed === 'reply-elsewhere') return 'elsewhere';
  return resumed === 'reply-when-done' ? 'busy' : 'here';
}

/**
 * THE GRANT LANDED AND THE AGENT DID NOT (TASK-374).
 *
 * The row STAYS, wearing one sentence and one way out, because the thing it
 * has to report is invisible everywhere else: the capability is attached
 * (nothing on screen would contradict a row that simply vanished) and the
 * agent is stopped (which looks exactly like an agent that is thinking).
 *
 * It keeps the title so it is still legible as the answer to the question that
 * was here a moment ago, and drops everything else. Those are for DECIDING, and
 * the decision is made.
 */
export function StalledGrantRow({
  title,
  stall,
  grantKey,
  scopeRef,
  answerRef,
  onDismiss,
}: {
  title: string;
  stall: GrantStall;
  grantKey: string;
  scopeRef: Ref<HTMLDivElement>;
  /** The sentence is where focus lands: see `useResolutionFocus`. */
  answerRef: (node: HTMLElement | null) => void;
  onDismiss: () => void;
}): ReactElement {
  return (
    <ListRow
      title={title}
      below={
        <GrantBody grantKey={grantKey} scopeRef={scopeRef}>
          <Stack gap="md">
            {/* The landing: focusable by code, never a Tab stop. */}
            <Text role="meta" wrap="words" landing ref={answerRef}>
              {stall === 'elsewhere'
                ? GRANT_NOT_RESUMED_ELSEWHERE
                : stall === 'busy'
                  ? GRANT_NOT_RESUMED_BUSY
                  : GRANT_NOT_RESUMED}
            </Text>
            {/* Its own row, so the button keeps its own width instead of stretching across the column. */}
            <Inline>
              <Button intent="secondary" size="sm" onClick={onDismiss}>
                {GRANT_NOT_RESUMED_DISMISS}
              </Button>
            </Inline>
          </Stack>
        </GrantBody>
      }
    />
  );
}
