/**
 * "Memories used" — the icon under a reply that used some, and what it opens (TASK-628, SKILLS-12C).
 *
 * A reply that changed some because it was asked to has it too, with one word beside it ("Forgotten"). What changed is
 * then under the memories it used (`MemoryChanges`), and only there: a memory isn't listed twice.
 *
 * It lists what `memory_recall` handed the model for this one answer, so a person can see what the agent was going on
 * and Fix anything wrong right where they noticed it. It starts closed: the answer is the point, and the memories
 * behind it are a footnote a person opens when they wonder.
 *
 * Fix is the shared `MemoryFixDialog`, with the shared words from `memory-copy.ts`. Someone the agent is only shared with
 * reads the list without it. Once a fix saves, that row stops offering Fix and says what happened instead — the same
 * words the server uses for a row that was closed before this read (`closedSince`), so a reload reads the same.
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
import { canManageAgent } from '@/lib/agent-sharing';
import { returnFocusToConsentRegion, takeResolutionFocus } from '@/lib/consent-focus';
import { useKeepsChat } from '@/lib/kept-chat';
import { PageCovered } from '@/lib/page-covered';
import { MemoryFixesContext, useFixLedger } from '@/lib/use-conversation-memory';
import type { MemoryChanged, MemoryUsed, MemoryUsedStatement, WorkspaceAgent } from '@/lib/workspace-types';
import { MemoryChanges, useMemoryUndo } from './MemoryChanges';
import { MemoryFixDialog, MemoryReceipt, useMemoryReceipt, type MemoryReceiptState } from './MemoryCorrection';
import {
  MEMORIES_USED,
  MEMORY_FIX,
  MEMORY_FIX_UNDO_FAILED,
  MEMORY_USED_SINCE,
  memoryFixLabel,
  memoryStatementText,
  memoryUsedDetail,
  REPLY_MEMORY_LABEL,
  replyMemoryWord,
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
  changes,
  agent,
  isOpen,
  onOpenChange,
}: {
  used: MemoryUsed | undefined;
  /** What the reply changed because it was asked to. */
  changes: readonly MemoryChanged[];
  agent: Pick<WorkspaceAgent, 'id' | 'name' | 'access'>;
  /** Kept by the reply, which draws the icon for as long as this is open. */
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
}) {
  const agentId = agent.id;
  const word = replyMemoryWord(changes);
  const label = word === undefined ? MEMORIES_USED : REPLY_MEMORY_LABEL[word];
  const changed = new Set(changes.flatMap(({ before, after }) => [...before.map((row) => row.id), after?.id]));
  const statements = used?.statements.filter((row) => !changed.has(row.id)) ?? [];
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
  /** The failures said on the page. */
  const failures = useRef<string[]>([]);
  useEffect(() => {
    isInSight.current = isOpen;
    // The list says it too, with a way to try again.
    if (isOpen) failures.current.splice(0).forEach((id) => toast.dismiss(id));
    return () => {
      isInSight.current = false;
    };
  }, [isOpen]);
  const sayUndoFailed = useCallback((title: string) => {
    // Whoever closed the list believes that it was undone.
    if (!isInSight.current) failures.current.push(toast.show({ title, tone: 'danger' }));
  }, []);
  const sayFixUndoFailed = useCallback(() => sayUndoFailed(MEMORY_FIX_UNDO_FAILED), [sayUndoFailed]);
  const [undo, undoAnnouncer] = useMemoryUndo({ agentId, agentName: agent.name, onFailed: sayUndoFailed });
  const receipt = useMemoryReceipt(agentId, noop, { onFixUndone: undoFix, onFixUndoFailed: sayFixUndoFailed, heading: titleRef });
  const now = receipt.receipt;
  const about = now === null ? -1 : statements.findIndex((row) => row.id === memoryOf(now));

  const { receipt: box, outcomeLine } = receipt.landings;
  useEffect(() => {
    // A receipt is drawn under its row, which may be the last one in sight, and focus lands on it without scrolling
    // (`takeResolutionFocus`).
    box.current?.scrollIntoView({ block: 'nearest' });
    // When its row goes, or comes back, it is drawn anew in another place. It had the keyboard, if nothing has it now.
    if (document.activeElement === document.body) takeResolutionFocus(outcomeLine.current);
  }, [now?.kind, about, box, outcomeLine]);
  const changeRef = useRef<HTMLElement>(null);
  const changeEndRef = useRef<HTMLElement>(null);
  useEffect(() => {
    // Opened at a change, or again at its receipt (`initialFocus`): a popover is as tall as all its content until focus
    // is in it, so nothing has scrolled yet. What the reply used comes first, so a change under it is scrolled to no
    // further than its Undo.
    const frame = requestAnimationFrame(() => {
      const inSight = box.current?.contains(document.activeElement) === true ? box : changeEndRef;
      inSight.current?.scrollIntoView({ block: 'nearest' });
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
      {changes.length > 0 && undoAnnouncer}
      <Popover
        label={label}
        open={isOpen}
        onOpenChange={onOpenChange}
        locked={fixTarget !== null}
        // Opened again while a fix can be undone, the keyboard starts there, however far down that is: the time is
        // running. Else at what the word on its icon is about.
        initialFocus={now?.kind === 'updated' ? outcomeLine : changes.length > 0 ? changeRef : undefined}
        // Not in a `CustomSection`, which wouldn't pass on what the popover gives its trigger.
        trigger={<ReplyIcon icon="memories" label={label} word={word} ref={iconRef} />}
      >
        <Stack gap="lg">
          {(statements.length > 0 || said) && (
            <Stack gap="sm">
              <Text role="body-strong" landing ref={titleRef}>
                {MEMORIES_USED}
              </Text>
              <List label={MEMORIES_USED}>
                {statements.map((row, i) => {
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
                          canManageAgent(agent) && (
                            <Button intent="quiet" size="sm" aria-label={memoryFixLabel(row.value)} onClick={() => setFixTarget(row)}>
                              {MEMORY_FIX}
                            </Button>
                          )
                        )
                      }
                      below={i === about ? said : undefined}
                    />
                  );
                })}
              </List>
              {about === -1 && said}
            </Stack>
          )}
          {changes.length > 0 && <MemoryChanges changes={changes} agentName={agent.name} undo={undo} startRef={changeRef} endRef={changeEndRef} />}
        </Stack>
      </Popover>
      <MemoryFixDialog
        target={fixTarget}
        agentId={agentId}
        visibility={used?.visibility}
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
