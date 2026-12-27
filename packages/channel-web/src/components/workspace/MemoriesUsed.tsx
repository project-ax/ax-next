/**
 * "Memories used" — the icon under a reply that used some, and what it opens (TASK-628, SKILLS-12C).
 *
 * It lists what `memory_recall` handed the model for this one answer, so a person can see what the agent was going on
 * and Fix anything wrong right where they noticed it. It starts closed: the answer is the point, and the memories
 * behind it are a footnote a person opens when they wonder.
 *
 * Fix is the shared `MemoryFixDialog`, with the shared words from `memory-copy.ts`. Once a fix saves, that row stops
 * offering Fix and says what happened instead — the same words the server uses for a row that was closed before this
 * read (`closedSince`), so a reload reads the same.
 *
 * WHAT CLOSES IT. Escape, a press outside or its icon, but not while a memory is being fixed: the dialog is in front, and
 * goes first. A fix that can still be undone doesn't hold it open. What it knows is kept here, outside the popover, so
 * the undo is there, with the seconds left, when it opens again. An undo that fails while it is closed is said on the page.
 *
 * Every statement is untrusted (it came out of a conversation). It is drawn as text nodes only — no markdown, no HTML —
 * and long values wrap.
 */
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ReplyIcon } from '@/composites/ReplyIcon';
import { returnFocusToConsentRegion, takeResolutionFocus } from '@/lib/consent-focus';
import { useKeepsChat } from '@/lib/kept-chat';
import { PageCovered } from '@/lib/page-covered';
import { MemoryFixesContext, useFixLedger } from '@/lib/use-conversation-memory';
import type { MemoryUsed, MemoryUsedStatement } from '@/lib/workspace-types';
import { MemoryFixDialog, MemoryReceipt, useMemoryReceipt, type MemoryReceiptState } from './MemoryCorrection';
import {
  MEMORIES_USED,
  MEMORY_FIX,
  MEMORY_FIX_UNDO_FAILED,
  MEMORY_USED_SINCE,
  memoryFixLabel,
  memoryStatementText,
  memoryUsedDetail,
  type MemoryUsedSinceKind,
} from './memory-copy';
import { Button, formatTimestamp, List, ListRow, Popover, Stack, StatusBadge, Text, toast } from '@project-ax/ui';

// Nothing in memory changes under this list when a fix saves: it is what the answer USED, which a later fix doesn't
// rewrite.
const noop = () => {};

/** The memory a receipt is about, by the id this list has for it. */
function memoryOf(r: MemoryReceiptState): string {
  if ('fix' in r) return r.fix.row.id;
  return 'row' in r ? r.row.id : r.rowId;
}

export function MemoriesUsed({
  used,
  agentId,
  isOpen,
  onOpenChange,
}: {
  used: MemoryUsed;
  agentId: string;
  /** Kept by the reply, which draws the icon for as long as this is open. */
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
}) {
  const [fixTarget, setFixTarget] = useState<MemoryUsedStatement | null>(null);
  useKeepsChat(fixTarget !== null);
  /*
    Which rows have been fixed since this answer is the CONVERSATION's to know, not this list's (TASK-643): a fix saved
    here has to show in the panel's "Learned in this chat" at once, and one saved there has to show here. `AgentView`
    provides that one ledger; a list drawn outside it (a check-in's page, a test) keeps a ledger of its own.
  */
  const shared = useContext(MemoryFixesContext);
  const own = useFixLedger(agentId);
  const { fixes, recordFix, undoFix } = shared ?? own;
  /*
    An undone fix hands the row its Fix button back — everywhere it is drawn. When the receipt goes away with focus in
    it (an Undo, or its time running out), focus lands on the row's words (TASK-651); this list keeps every row, so its
    title is only a backstop.
  */
  const titleRef = useRef<HTMLElement>(null);
  const isInSight = useRef(false);
  const failure = useRef('');
  useEffect(() => {
    isInSight.current = isOpen;
    // The list says it too, with a way to try again.
    if (isOpen) toast.dismiss(failure.current);
    return () => {
      isInSight.current = false;
    };
  }, [isOpen]);
  const sayUndoFailed = useCallback(() => {
    // Whoever closed the list believes that the fix was undone.
    if (!isInSight.current) failure.current = toast.show({ title: MEMORY_FIX_UNDO_FAILED, tone: 'danger' });
  }, []);
  const receipt = useMemoryReceipt(agentId, noop, { onFixUndone: undoFix, onFixUndoFailed: sayUndoFailed, heading: titleRef });
  const now = receipt.receipt;
  const about = now === null ? -1 : used.statements.findIndex((row) => row.id === memoryOf(now));

  const { receipt: box, outcomeLine } = receipt.landings;
  useEffect(() => {
    // A receipt is drawn under its row, which may be the last one in sight, and focus lands on it without scrolling
    // (`takeResolutionFocus`).
    box.current?.scrollIntoView({ block: 'nearest' });
    // When its row goes, or comes back, it is drawn anew in another place. It had the keyboard, if nothing has it now.
    if (document.activeElement === document.body) takeResolutionFocus(outcomeLine.current);
  }, [now?.kind, about, box, outcomeLine]);
  useEffect(() => {
    // Opened again at its receipt (`initialFocus`): a popover is as tall as all its content until focus is in it, so
    // nothing has scrolled yet.
    const frame = requestAnimationFrame(() => {
      if (box.current?.contains(document.activeElement)) box.current.scrollIntoView({ block: 'nearest' });
    });
    return () => cancelAnimationFrame(frame);
  }, [isOpen, box]);

  const iconRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const icon = iconRef.current;
    return () => {
      // The icon goes with its row when the reply goes on, or when a read comes without memories. The keyboard that was
      // here goes to the chat, and not to the top of the page.
      const list = document.getElementById(icon?.getAttribute('aria-controls') ?? '');
      const at = document.activeElement;
      if (icon?.contains(at) === true || list?.contains(at) === true) returnFocusToConsentRegion(icon);
    };
  }, []);

  const isCovered = useContext(PageCovered);
  useEffect(() => {
    if (isCovered) onOpenChange(false);
  }, [isCovered, onOpenChange]);

  const said = now !== null && (
    <MemoryReceipt
      receipt={now}
      now={receipt.now}
      landings={receipt.landings}
      onUndo={(row) => void receipt.undo(row)}
      onUndoFix={(fix) => void receipt.undoFix(fix)}
    />
  );

  return (
    <>
      {receipt.announcer}
      <Popover
        label={MEMORIES_USED}
        open={isOpen}
        onOpenChange={onOpenChange}
        locked={fixTarget !== null}
        // Opened again while a fix can be undone, it starts there, however far down that is: the time is running.
        initialFocus={now?.kind === 'updated' ? outcomeLine : undefined}
        // Not in a `CustomSection`, which wouldn't pass on what the popover gives its trigger.
        trigger={<ReplyIcon icon="memories" label={MEMORIES_USED} ref={iconRef} />}
      >
        <Stack gap="sm">
          <Text role="body-strong" landing ref={titleRef}>
            {MEMORIES_USED}
          </Text>
          <List label={MEMORIES_USED}>
            {used.statements.map((row, i) => {
              const since: MemoryUsedSinceKind | undefined = fixes.get(row.id)?.kind ?? row.closedSince;
              return (
                <ListRow
                  key={`${i}-${row.id}`}
                  title={memoryStatementText(row)}
                  // The landing for focus after an Undo (TASK-651): the row's own words, script-focusable.
                  titleRef={receipt.rowRef(row.id)}
                  meta={memoryUsedDetail(row, formatTimestamp(row.when) ?? '')}
                  trailing={
                    since !== undefined ? (
                      // The receipt under a row says the same, and more.
                      i !== about && <StatusBadge tone="neutral">{MEMORY_USED_SINCE[since]}</StatusBadge>
                    ) : (
                      <Button intent="quiet" size="sm" aria-label={memoryFixLabel(row.value)} onClick={() => setFixTarget(row)}>
                        {MEMORY_FIX}
                      </Button>
                    )
                  }
                  below={i === about ? said : undefined}
                />
              );
            })}
          </List>
          {about === -1 && said}
        </Stack>
      </Popover>
      <MemoryFixDialog
        target={fixTarget}
        agentId={agentId}
        visibility={used.visibility}
        outcomeLine={receipt.landings.outcomeLine}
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
    </>
  );
}
