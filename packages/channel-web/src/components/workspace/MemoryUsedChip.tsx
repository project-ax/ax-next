/**
 * "Used N memories" — the chip under an answer (TASK-628).
 *
 * It lists what `memory_recall` handed the model for this one answer, so a
 * person can see what the agent was going on and Fix anything wrong right
 * where they noticed it. It is shaped like the step panel above it: the same
 * package `Disclosure`, a quiet line that opens. Like the panel, it starts
 * CLOSED: the answer is the point, and the memories behind it are a footnote
 * a person opens when they wonder.
 *
 * Fix is the shared `MemoryFixDialog`, with the shared words from
 * `memory-copy.ts`. Once a fix saves, that row stops offering Fix and says
 * what happened instead — the same words the server uses for a row that was
 * closed before this read (`closedSince`), so a reload reads the same.
 *
 * Every statement is untrusted (it came out of a conversation). It is drawn as
 * text nodes only — no markdown, no HTML — and long values wrap.
 */
import { useContext, useRef, useState } from 'react';
import { BookOpen } from 'lucide-react';
import { MemoryUsedScope } from '@/composites/MemoryUsedScope';
import { MemoryFixesContext, useFixLedger } from '@/lib/use-conversation-memory';
import type { MemoryUsed, MemoryUsedStatement } from '@/lib/workspace-types';
import {
  MemoryFixDialog,
  MemoryReceipt,
  memoryRowLanding,
  useMemoryReceipt,
} from './MemoryCorrection';
import {
  MEMORY_FIX,
  MEMORY_USED_SINCE,
  memoryFixLabel,
  memoryStatementText,
  memoryUsedDetail,
  memoryUsedLabel,
  type MemoryUsedSinceKind,
} from './memory-copy';
import {
  Button,
  CustomSection,
  Disclosure,
  formatTimestamp,
  List,
  ListRow,
  StatusBadge,
  Text,
} from '@project-ax/ui';

// Nothing in memory changes under the chip's own list when a fix saves: the
// list is what the answer USED, which a later fix does not rewrite.
const noop = () => {};

export function MemoryUsedChip({ used, agentId }: { used: MemoryUsed; agentId: string }) {
  const [fixTarget, setFixTarget] = useState<MemoryUsedStatement | null>(null);
  /*
    Which rows have been fixed since this answer is the CONVERSATION's to
    know, not this chip's (TASK-643): a fix saved here has to show in the
    rail's "What I learned in this chat" at once, and one saved there has to
    show here. `AgentView` provides that one ledger; a chip drawn outside it
    (on its own, in a test) keeps a ledger of its own.
  */
  const shared = useContext(MemoryFixesContext);
  const own = useFixLedger(agentId);
  const { fixes, recordFix, undoFix } = shared ?? own;
  // A saved Fix takes the row's Fix button away, so focus lands on the receipt (TASK-644).
  const rootRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLButtonElement>(null);
  /*
    An undone fix hands the row its Fix button back — everywhere it is drawn.
    When the receipt goes away with focus in it (an Undo, or its time running
    out), focus lands on the row's line (TASK-651); the chip keeps every row,
    so the summary — the list's heading, passed by ref — is only a backstop.
  */
  const receipt = useMemoryReceipt(agentId, noop, {
    onFixUndone: undoFix,
    scope: rootRef,
    heading: headingRef,
  });
  const label = memoryUsedLabel(used.statements.length);

  return (
    <CustomSection reason="No package pattern keeps a disclosure's receipt, Undo and dialog outcome landing inside one box.">
      <MemoryUsedScope scopeRef={rootRef}>
        {receipt.announcer}
        <Disclosure
          summaryRef={headingRef}
          summary={
            <>
              <BookOpen size={12} aria-hidden="true" />
              <Text role="meta" inline>
                {label}
              </Text>
            </>
          }
        >
          <List label={label}>
            {used.statements.map((row, i) => {
              const since: MemoryUsedSinceKind | undefined =
                fixes.get(row.id)?.kind ?? row.closedSince;
              return (
                <ListRow
                  key={`${i}-${row.id}`}
                  title={memoryStatementText(row)}
                  meta={
                    // The landing for focus after an Undo (TASK-651): the row's own line, readable and script-focusable.
                    <span
                      role="group"
                      aria-label={memoryStatementText(row)}
                      {...memoryRowLanding(row.id)}
                    >
                      {memoryUsedDetail(row, formatTimestamp(row.when) ?? '')}
                    </span>
                  }
                  trailing={
                    since !== undefined ? (
                      <StatusBadge tone="neutral">{MEMORY_USED_SINCE[since]}</StatusBadge>
                    ) : (
                      <Button
                        intent="quiet"
                        size="sm"
                        aria-label={memoryFixLabel(row.value)}
                        onClick={() => setFixTarget(row)}
                      >
                        {MEMORY_FIX}
                      </Button>
                    )
                  }
                />
              );
            })}
          </List>
          {receipt.receipt !== null && (
            <MemoryReceipt
              receipt={receipt.receipt}
              now={receipt.now}
              onUndo={(row) => void receipt.undo(row)}
              onUndoFix={(fix) => void receipt.undoFix(fix)}
            />
          )}
        </Disclosure>
        <MemoryFixDialog
          target={fixTarget}
          agentId={agentId}
          visibility={used.visibility}
          outcomeScope={rootRef}
          onClose={() => setFixTarget(null)}
          onSaved={(reason, saved) => {
            const target = fixTarget;
            setFixTarget(null);
            if (target !== null) {
              const fix = { row: target, ...saved };
              recordFix(fix, reason);
              receipt.updated(fix);
            }
          }}
        />
      </MemoryUsedScope>
    </CustomSection>
  );
}
