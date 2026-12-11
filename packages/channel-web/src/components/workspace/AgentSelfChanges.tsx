/**
 * "Changes your agents made to themselves" — the FYI under Today's queue
 * (TASK-990).
 *
 * An agent that saves a change to its own identity or soul with
 * `update_identity` is allowed to; this is the host telling its owner it
 * happened, in the host's words (`SELF_CHANGE_WORDS`, picked by section). Not a
 * single word on this surface comes from the agent, there is no count, and it
 * is never described as something that is waiting: the note says there is
 * nothing to do. `Review` is the way to look anyway (Settings > Agents, where
 * every person edits their own agents' identity and soul).
 *
 * Empty means absent. A section that says "no changes" would be a claim the
 * read can fail to back, so with no rows there is no section at all.
 *
 * A package `Section` (its heading takes the page's next level) holding a
 * `Card` and a `List`; `Review` is still the shadcn `Button` (invariant 6).
 */
import { Card, List, ListRow, Section, Timestamp } from '@project-ax/ui';
import { Button } from '@/components/ui/button';
import type { SelfChangeRow } from '@/lib/workspace-self-changes';

export const SELF_CHANGES_HEADING = 'Changes your agents made to themselves';
export const SELF_CHANGES_NOTE =
  'Just so you know — nothing to do here. You can edit any of it in Settings.';

interface Props {
  rows: readonly SelfChangeRow[];
  /** Absent means no Review button: a button that does nothing is worse than none. */
  onReview?: (() => void) | undefined;
}

export function AgentSelfChanges({ rows, onReview }: Props) {
  if (rows.length === 0) return null;

  return (
    <Section title={SELF_CHANGES_HEADING} description={SELF_CHANGES_NOTE}>
      <Card flush>
        <List label={SELF_CHANGES_HEADING}>
          {rows.map((row) => (
            <ListRow
              key={row.key}
              title={row.agentName}
              description={row.words}
              meta={<Timestamp value={row.changedAt} />}
              {...(onReview !== undefined
                ? {
                    trailing: (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-label={`Review: ${row.agentName} ${row.words}`}
                        onClick={onReview}
                        className="shrink-0"
                      >
                        Review
                      </Button>
                    ),
                  }
                : {})}
            />
          ))}
        </List>
      </Card>
    </Section>
  );
}
